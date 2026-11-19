# 0011 — run 收尾后被后台任务吊住：三个 libuv 句柄替进程决定了寿命

> 状态：已归档（2026-11-19）。触发条件：`CLAUDE.md` 提交前清单第 5 条 —— **真跑才暴露的缺陷**
> （用户/平台侧踩到：容器墙钟 ≫ 产品自报 `duration_ms`），且 issue 正文给了可复现的最小形态。

## Executive summary

`daluo run` 已经收尾（结果已打、日志已落、结构化输出已写）**但进程不退出** —— 它会等本轮起的后台 bash
子进程（`run_in_background` / 超时转后台）跑完。机制不是「收尾顺序」或「退出码」，而是
`spawn(..., { detached: true })`（stdio 缺省即 pipe）在父进程里留下的**三个 libuv 句柄**（进程 handle +
两条 stdio 管道）：只要有一个还 ref 着，Node 的事件循环就不空，`main()` 返回了也不退出；`detached` 只管
进程组，**不**代表父进程不再等它。修前后台任务的生命周期事实上由那条命令自己的 timeout 决定 —— 与本仓
`spec/bash-background.md` 决策 1（后台任务 = 进程内运行态、进程死即灭、不跨进程续跑）直接矛盾。

## Impact

- **面**：所有非交互入口里「本轮起过后台任务」的 run；`daluo chat`、`daluo tui "<prompt>"` 的正常退出、
  `daluo mcp` 的收尾、`daluo serve` 的关服务同理（同一机制，本次一并接线）。
- **表现**：平台/容器墙钟远大于产品自报时长；issue 记录的一次真跑是 **200.9s 会话 / 356s 容器墙钟（+155s）**。
  若外部硬超时按 `spec/budget.md` 决策 8 的「预算 + 20–30%」设，仍可能在这个尾巴里被 SIGKILL ——
  而 SIGKILL 跳过收尾（补丁导出 / 会话日志），把「停得下来」的收益作废。
- **阶段**：issue #46/#47 落地之后（那两笔的目标正是「停得下来 **且** 补丁完整」，本条让后者打了折）。
- **代价**：本机最小复现一次 60s；先红一轮（两条主判据，各 ~60s）+ 变异两轮。

## Timeline

- issue #48 真机读数：产品会话跨度 200.9s（`duration_ms` 200,883ms），**容器墙钟 356s**，尾段是 `timeout 120 python …` 被转后台那条 [证据缺失: 容器侧墙钟是平台读数，原始日志未随仓入库（issue 正文只有汇总值）]
- 本机最小复现（探针：mock LLM 让模型 `bash run_in_background` 一条 `sleep 60`）：**`duration_ms=118ms`、进程墙钟 60388ms、尾巴 60270ms** —— 尾巴等于后台命令的剩余寿命 [证据: file postmortem/logs/0011-issue48-probe-before.json:4]
- 按 TDD 先写判据（真起 `daluo run`，断言「墙钟 < `duration_ms` + 10s」——issue 建议 4 的口径），在**未接线**的树上实测红：主路径 `墙钟 60432ms 超过 duration_ms(127) + 10s` [证据: file postmortem/logs/0011-issue48-e2e-red.txt:6]
- 同一次先红里，**前台超时自动转后台**（`G2-18`，issue 真机走的正是这条）也红：`墙钟 60747ms 超过 duration_ms(790) + 10s` [证据: file postmortem/logs/0011-issue48-e2e-red.txt:8]
- 根因定位：子进程以 `detached: true` 起（进程组纪律，`G2-46` 需要），父进程因此持有**三个** libuv 句柄；`ChildProcess.unref()` 只管进程 handle，两条管道各算一个 ref —— 修前该模块既无 `unref`、也没有收尾终止路径 [证据: file packages/core/src/agent/background.ts:221]
- 落法①：`BackgroundRegistry.shutdown()` —— 对运行中任务 `stop()`（SIGTERM 收进程组，与 `task_stop` 同一段代码）→ 宽限期后补 SIGKILL → `unref()` 子进程与两条 stdio 管道；返回 `{ pending, stopped }`、幂等 [证据: file packages/core/src/agent/background.ts:237]
- 落法②：`background-teardown.ts` 的 `收尾后台任务()` 作**唯一**接线点（`stopped > 0` 才出声），接进 `run` 的 `finally`、`chatLoop` 的 `finally` + 两处 Ctrl-C `exit`、`tuiOnce` 的 `finally`、`mcp` 的 `finally`、`server` 的 `close()` [证据: file packages/cli/src/background-teardown.ts:17]
- 落法③：结构化输出新增 `background_tasks_pending`（**写出 `result` 那一刻**仍在跑的数量，`>0` 才出现） [证据: file spec/cli-structured-output.md:74]
- 修后同一探针：**`duration_ms=122ms`、进程墙钟 383ms、尾巴 261ms**、`background_tasks_pending: 1`、后台子进程已终止（pid 探测为假） [证据: file postmortem/logs/0011-issue48-probe-after.json:4]
- 判据转绿：e2e 三条全过，主路径 **465ms**、转后台路径 **997ms**、负控 468ms [证据: file postmortem/logs/0011-issue48-e2e-green.txt:5]

## Root cause

**不是收尾逻辑漏了某一步，而是「进程内运行态」的句柄从未被当回事。**

- 后台任务的子进程以 `detached: true` 起（`G2-46`：为了 `stop` 能杀整组，含孙进程）。这个参数只改变
  **进程组归属**；父进程对它的等待关系由 libuv 句柄决定：process handle（等退出）+ stdout/stderr 两条
  socket。三个句柄**各算一个 ref**，只有全部 unref/关闭，事件循环才会空。
- `ChildProcess.unref()` 只放掉 process handle；管道是独立句柄，Node **不会**连带放掉 —— 「只调
  `child.unref()`」是一条常见的半修（被吊住的表现不变；独立探针实测过）。
- 修前 `background.ts` 没有任何收尾路径碰过 registry：`stop()` 只在模型显式调 `task_stop` 时才发生；
  而 `spec` 已经写明后台任务不跨进程续跑 —— **既然不续跑，收尾后继续等它就没有任何收益**。规范与实现的
  分叉藏在这里：前者说「进程死即灭」，后者让「进程死」由一条任意后台命令决定。
- 为什么之前没被发现：判据都在**进程内**测 registry（spawn/stop/缓冲/退出码语义），没有一条量过
  **产品进程自身的寿命**；`duration_ms` 在收尾时就固定了，之后尾巴发生在产品账本之外（宿主才看得见）。

## Guardrails added

1. `BackgroundRegistry.shutdown()` + `runningCount()`（`packages/core/src/agent/background.ts`）：终止 +
   `unref` + 幂等读数。`释放句柄()` 的注释写清「三个句柄各算一个 ref」——防后人再改回「只 unref」或
   「只 kill」的半修。
2. **接线只有一处**（`background-teardown.ts` 的 `收尾后台任务()`），覆盖 `run` / `chat` / `tuiOnce` / `mcp` 的收尾、
   `serve` 的 `close()`、以及 `run` / `chat` 的 Ctrl-C 强退（`process.exit` 会跳过 `finally`）。
3. 判据（真进程/真子进程，不是纯函数）：
   - `packages/core/test/agent/background.test.ts` 3 条：空 registry 读数 / 运行中任务被终止且**进程真的
     没了**（命令自己 `echo $$ > pidfile`，判据拿 pid 验，不看状态字段）/ 已结束的任务不被改写。
   - `packages/cli/test/background-exit-e2e.test.ts` 3 条：真起 `daluo run`，**墙钟 < `duration_ms` + 10s**
     而后台命令 `sleep 60`、后台进程真被终止、`background_tasks_pending === 1` —— 覆盖 `run_in_background`
     与**前台超时自动转后台**（`adopt()` 接管的 child）两条真机路径；负控「没有后台任务 ⇒ 字段整块不出现」。
   - 接线判据各 1 条：`chatLoop`（`chat.test.ts`）、`tuiOnce`（`tui-once.test.ts`）、`serve` 的 `close()`
     （`server.test.ts`）；载荷层 `output.test.ts`（有 / **0 与缺省都不写**）。
4. **红过记录**（`CLAUDE.md` 提交前清单第 4 条）：不接线 ⇒ 两条主判据红（`expected 60432 to be less than
   10127` / `expected 60747 to be less than 10790`，原文 `postmortem/logs/0011-issue48-e2e-red.txt`）；
   恒传字段 + 去掉 `> 0` 门槛 ⇒ 负控 `expected true to be false`；`shutdown` 只 unref 不 stop ⇒
   `expected { pending: 1, stopped: +0 } to deeply equal { pending: 1, stopped: 1 }`。原文与「没有对应变异的
   实现细节」（单独删 `unref` 不会变红，它是防御纵深）记在 `spec/bash-background-history.md` 同名演进节。
5. 契约同步：`spec/bash-background.md` 决策 8（收尾即终止、接线入口表、不设逃生门、日志无终止事件）+
   `spec/cli-structured-output.md` §2 与边界 2（`background_tasks_pending` 的时点与「0 不写」口径）。

## Lessons

- **「进程内运行态」不等于「进程退出时自动没了它」**：句柄是 OS/libuv 的事实，不是语义的推论。凡是
  `spawn` 出来的东西，收尾时都要回答「谁 unref、谁 kill、要不要等」；`detached` 尤其容易被误读成
  「父进程不再管它」。
- **判据要量产品自己的可观测面**：这一条缺陷在 registry 的每条单测里都绿（状态、输出、退出码全对），
  唯一红的是「进程多久退出」——而它恰恰是宿主唯一能量到的量。凡是「产品自报时长」与「外部墙钟」可能
  分叉的地方，都要有一条量墙钟（或等价的宿主视角）的判据。
- **规范与实现的矛盾要当成缺陷查**：`spec` 写「不跨进程续跑」，实现却让进程寿命由后台命令决定 ——
  这种分叉不会自己冒出来，只能靠「按 spec 回读实现」。本次把它写进 spec 决策 8，是为了下一个人
  不必再读一遍代码才知道「收尾会不会杀后台任务」。
- **「退出快」可以被假达成**：只 `unref` 不 kill，进程确实秒退 —— 但后台命令成了孤儿继续撞端口/文件锁；
  只 kill 不 unref，正常子进程会退，但挂空 SIGTERM 的仍会把进程钉住。判据必须同时钉「墙钟」与
  「那个进程真的没了」，否则两种半修都能绿。
- **接线要一处**：本次把「收、出声」收进 `background-teardown.ts` 的一个函数，六个入口共用 —— 否则「哪个入口忘了接」
  只能靠记性（`tuiOnce` / `serve` / `mcp` 就是自审才翻出来的三个漏点）。
