# mods 执行隔离与异步化（P2-2）

> 状态：**phase-1 已落地（2026-12-01）**。`createIsolatedModManager`（`packages/core/src/mods/isolated/`）
> 已实现「子进程宿主 + 父进程异步客户端 + 渲染态镜像」，AC-1..5 有测试；**surface 尚未切换**（CLI/server 仍用进程内 manager）。

## 用户故事

- 作为**在长任务里使用 mod 命令**的用户，我要**命令执行不阻塞整个界面/服务**，以便**一个 5s 的 mod 命令不会卡住所有会话**。
- 作为**宿主维护者**，我要**跑飞的 mod 不能杀掉宿主进程**，以便**插件故障只坏它自己**。

## 现状与问题

- 命令/交互/钩子都在**主进程** `node:vm` 里同步执行；单次预算 5s（`MOD_HOOK_TIMEOUT_MS`），期间 TUI 输入与 server 请求全部阻塞。
- `vm` 是**进程内隔离**：恶意或失控 mod 仍能耗尽内存/污染继承，不是安全边界；spec/mods.md 边界已如实记。
- 钩子（`tool.call` 等）由同步执行链调用，异步化会牵动 runner 的决策点时序。

## 决策 1：**每 manager 一个常驻子进程**，JSON Lines RPC

- 主进程 `ModManager` 仍是唯一门面，内部改为 `ModHostClient`：`spawn` 一个 `mods-host` 子进程（Node `--experimental-strip-types` 或编译产物），把插件目录/工作区/权限档传进去。
- 子进程内跑**现有的 loader + sandbox**（代码复用，vm 仍在子进程里）；它的 stdout 只用于 RPC 帧（诊断走 stderr）。
- 帧：`{id, op, payload}` / `{id, ok, result|error}`；`op` = load / event / command / hook / timer / dispose。
- 超时与崩溃：每次请求有墙钟预算；子进程退出 ⇒ 所有 pending 请求 rejected、manager 标记「隔离宿主已崩」，按策略重启一次（重启后 store 从磁盘恢复，内存态丢弃——与「进程死即灭」一致）。

## 决策 2：**API 改为异步**（这是破坏性改动，按阶段迁移）

- `ModManager.事件/运行命令/钩子` 返回 `Promise<…>`；`ModsService.钩子` 同步签名保留一个**薄兼容层**（内部排队），但 `tool.call` 的 deny 决策必须等异步结果——决策点从同步变 async。
- 迁移顺序：
  1. **命令面**：`运行命令` 先异步（TUI `/mods`、桌面 `/mods/event`、chat `/mods` 都已是异步 handler，风险最小）。
  2. **交互面**：TUI Button/Input/Select 回传改 async（React 事件里 `void` 调用，结果靠 store 重绘）。
  3. **钩子面**：`decision` 的 `tool.call` 预执行改为 await（runner 的 tool-dispatch 已是 async）。
  4. **定时器**：宿主定时器搬进子进程；主进程只收帧。
- 过渡期用 `DALUO_MODS_ISOLATE=1` 开关；两种实现共用同一套测试（同一份 AC）。
  **阶段 1 尚未引入该开关**（surface 未切换，仍只有进程内 manager；`createIsolatedModManager` 只能被显式调用）。

## 决策 3：**安全边界如实升级**

- 子进程隔离后，「mod 不能杀宿主 / 不能读宿主内存」成立；但**不是**沙箱逃逸的绝对保证（同用户权限、可读写工作区与 plugins）。
- 子进程默认无网络？**不设**（与现状一致；网络由 `$.fs`/命令面之外的现有策略决定，不在本文扩权）。
- **阶段 1 已实现的资源/通道约束**：`--max-old-space-size=256`；子进程只继承 PATH/HOME/TMPDIR/TMP/TEMP/LANG/LC_ALL
  （不继承 token）；协议走子进程 stdout（与不可信运行时共用——vm 逃逸后可伪造帧，属阶段 2 要改成独立 fd 的点）。
- 资源上限：子进程 `--max-old-space-size`、单请求墙钟、并发 1（同 manager 串行）。

## 验收场景

- AC-1：假设一个命令 `while(true){}`，当 TUI 执行它，则**主线程仍能刷新/接收按键**（渲染心跳不断），5s 后该命令报超时，宿主进程不退出。
- AC-2：假设子进程被外部 `SIGKILL`，当 manager 收到退出，则 pending 请求全部 rejected、状态行/命令面标记「隔离宿主已崩」，下次请求按策略重启一次（内存态丢弃、store 从磁盘恢复）。
- AC-3：假设同一 manager 并发两次命令，则串行执行、结果按请求 id 对应；主线程不被阻塞。
- AC-4：假设 `DALUO_MODS_ISOLATE` 未开，则行为与当前逐字一致（同一套 mods 用例全绿）。
- AC-5：假设子进程请求超时，则子进程内 vm 的 `timeout` 仍生效（双保险），无半截帧应用（沿用整帧快照/回滚）。
- AC-6：假设隔离子进程里执行提示词命令 / 设 toast，则 `prompt请求s` 与 toast 详情镜像到父进程（保留 seq/剩余 TTL），
  `取走prompt请求(seq)` 回传子进程后两侧都清空。

- AC-7：假设 server（桌面端）设 `DALUO_MODS_ISOLATE=1`，当 `createLazyModsService` 首次访问并执行命令，
  则 manager 是常驻子进程（有 pid）、`就绪` 后加载/命令/钩子镜像可见、dispose 后子进程退出；
  不设开关 = 进程内（无 pid，行为逐字不变）。

- AC-8：假设 readline `chat` 设 `DALUO_MODS_ISOLATE=1`，当启动，则使用隔离子进程（等 `就绪` 后再派发 session.start /
  打印状态行、退出时关闭子进程）；不设 = 进程内（行为不变）。

- AC-9：假设 TUI 设 `DALUO_MODS_ISOLATE=1`，当启动，则使用隔离子进程（等 `就绪`、press/run 走异步回执、
  session.start 异步派发）；不设 = 进程内（行为不变）。

- AC-10：假设隔离子进程里 mod 发 `$.noun.event`，则子进程内跨 mod 广播照旧生效，且事件（发件/名/payload）
  镜像到父进程的环形缓冲（≤64 条），`取走名词事件s()` 可取走并清空。


## 不做（本设计明确）

- 不做**每 mod 一个进程**（进程数按插件线性膨胀）；一个 manager 一个子进程，mod 间仍共享该进程（信任层级不变）。
- 不做跨进程的 `$.noun` 广播之外的分布式能力。
- 不做权限/网络沙箱升级（那是另一份 spec）。

## 边界（如实记）

- 子进程隔离**降低**故障半径，不承诺对抗恶意 mod 的完全安全。
- 异步 API 是破坏性改动：过渡期允许同步兼容层，但**不得**在兼容层里假装异步完成（必须 await）。

## 实施进度（2026-12-01，阶段 1）

- `isolated/protocol.ts`：stdin/stdout 各一行 JSON；`ready/frame/响应/fatal` 四类。
- `packages/core/scripts/mods-host.ts`：子进程内用**现有 loader/sandbox**（不重写）；每次请求回全量渲染帧；定时器/交互的版本变化异步推 `frame`。
- `isolated/client.ts`：`createIsolatedModManager` —— 异步 `事件/运行命令/钩子`、父进程 store 镜像、崩溃感知与 pending 拒绝、关闭幂等。
- 测试：`packages/core/test/mods-isolated.test.ts` AC-1..5（死循环不阻塞父进程需 ≥10 次事件循环 tick 且 5s 超时；崩溃拒绝；超时不留半帧；非隔离模式行为不变）。
- **已完成**：toast/open/prompt 请求的镜像与 `取走prompt请求` 回传（AC-6）；提示词命令在隔离模式恢复可用。
- **服务层已改造（阶段 2 前置）**：`ModsActionManager`（读同步、动作允许异步）已进 `ModsService`；
  `applyMods({ manager })` 可注入隔离宿主；`tool.call` 钩子已 `await`（deny 不会因 Promise 失效）。
- **真机验证（2026-12-01）**：`npm run desktop:smoke:mods:isolate` 在真 Electron 窗口通过 24 条断言
  （此前只跑单测）。真机暴露并修复四处：Electron `execPath` 需 `ELECTRON_RUN_AS_NODE=1`；CJS 里
  `import.meta.url` 为空 ⇒ host 路径改由 `DALUO_MODS_HOST` 注入 + 桌面单独打包 `mods-host.mjs`；
  `GET /mods?prompt=1` 未 await 异步 `取走prompt请求`（Promise 序列化成 `{}` 导致白屏）；
  GET 首帧需等 `就绪`（否则空树/空命令）。
- **server 已切换（AC-7）**：`DALUO_MODS_ISOLATE=1` 时桌面端走隔离宿主；不设 = 进程内。
  热重载/重启策略在隔离模式**暂未接**（子进程常驻、崩溃即失败）。
- **chat 已切换（AC-8）**；**TUI 已切换（AC-9）**；**仍不做（阶段 2 剩余）**：noun 事件的跨进程镜像。
- **阶段 1 的语义边界**：`钩子` 尚不传 `收当前轮`（隔离模式下 `$.turn.abort` 为 no-op）；提示词命令显式返回
  「不支持」并消费掉请求（不静默成功）；父侧 30s 超时视为**宿主失联**（SIGKILL 子进程），不是「请求失败继续跑」。
