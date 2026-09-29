# 完整 agent 缺口（v1 路线图）

> 状态：**closed（全部缺口已闭合，2026-09-11）**。本文档由「实读源码审计」产出，逐条经二次验证；8 项缺口（G1–G8）全部完成。
>
> 目标：**先把 daluo 做成一个「完整的 agent」**——agent 能力闭环完整、能真正日常使用。产品壳（TUI 完整面板/Desktop/Web GUI）**排低优先级，非不做**（见 `spec/compat-sirius.md` 三态口径）。
>
> 判据（CLAUDE.md）：源码残留「TODO / 留口 / 后继接 / 精简版 / stub」= 未完成。
>
> **审计结论**：本仓完成度高于预期——绝大多数 grep 命中是**注释写明理由的有意取舍**，无 `NotImplemented` 型假桩。真缺口集中在**运行时交互闭环**（可中断、进度可见）与**几处接缝未接线**。

## 完成记录（8/8）

| | 缺口 | commit |
|---|---|---|
| G1 | 主会话不可中断 | `959897d` |
| G2 | 工具执行进度不可见 | `fcf90f9` |
| G3 | 崩溃后整个会话不可恢复 | `82559ba` |
| G4 | escalate 漏接线 + run.ts 无测试 | `2cfe2cb` |
| G5 | run 无 `--resume` / ls 不打印路径 | `7efe5cd` |
| G6 | chat 默认非流式 | `7efe5cd` |
| G7 | server 缺 toolResultsDir | 本次 |
| G8 | server 降级 agent | 本次 |

**实现中发现的三个非预期问题**（审计未预见，实作时暴露）：
1. **G3 的修复本身会挖坑**：残行无结尾换行 → 直接 append 会与之拼成一行写坏新事件；且残行留中间会使会话第二次启动不可读。双重修复（补换行隔离 + 物理截断）。
2. **G4 缺口比审计报的大**：run/tui 不只缺 escalate，连基本确认通道都没有 → 所有 ask 类动作 fail-safe deny。根因是三入口各自内联装配漂移 → 抽 `setupSession()` 收口。
3. **G5 参数解析有隐藏假设**：`args[1]` 假设位置参数必在第二位，加选项即失效 → 抽 `parseCliArgs()`。

## 阻塞日常使用

### G1 主会话不可中断（最硬的门槛）✅ 已完成（2026-09-11）

**证据**：`run.ts:64-72`、`chat.ts:88-109` 调 `runner.run()` **均不传 `signal`**；全 CLI 只有 `tui.ts:108-109` 注册 SIGINT/SIGTERM。`request-step.ts:190-193` 的 abort 分支存在，但主会话永远拿不到 signal（`signal` 目前只服务子代理 `subagent_stop`）。

**后果**：长 turn 无法中断。Ctrl-C 直接打死进程——日志虽在、可 `--resume`，但当前 turn 输出与**正在执行的工具**全丢（可能留下半执行的写操作）。

**落地**：核心侧 signal 早已贯通（`runner.ts:89,256` → `scheduler.ts:62` → `request-step.ts:171,190` 的 LLM 调用 + `tool-dispatch.ts:181` 的工具执行），**缺的只是 CLI 接线**。新增 `cli/src/interrupt.ts` `InterruptController`：

- **语义**：一次 Ctrl-C 中断当前 turn（abort signal → agent 优雅收尾落 `end` 事件 → 回提示符），连按两次（或空闲态）退出。对齐 claudecode 手感。
- **关键契约**：`signal` **每 turn 换新**（`beginTurn()`）。AbortSignal 一旦 aborted 永不复位，跨 turn 复用会让第一次中断后所有 turn 一开始就空跑。
- **接线**：`chat.ts`（每 turn beginTurn/finally endTurn + 中断提示）、`run.ts`（单发——中断即优雅收尾后退出）、`tui.ts`（`run` 回调内 beginTurn；空闲态 Ctrl-C 才 dispose 退出；SIGTERM 保持始终终止）。
- **测试**：`interrupt.test.ts` 10 例（含「新 turn 不粘旧 signal」「空闲退出不触发 onInterrupt」）；`chat.test.ts` +3 例 E2E——**断言 abort 真贯穿到 fetch**（`sawAbort`）与「中断后下一轮仍正常完成」。

### G2 工具执行过程完全不可见 ✅ 已完成（2026-09-11）

**证据**：`runner.ts:87` 只有 `onAssistantText`；全仓 `grep onTool/onToolResult` **无结果**；`cli/src/tui/screen.ts:69` `pushTool()` **零调用**（连测试都没有），而 `tui/app.ts:56` 已在渲染 `role:'tool'` 的 ⚙ 行——**没人往里推，工具行永远空**。

**后果**：一次 tool 循环里屏幕静止数十秒，用户不知道 agent 在 grep 还是在跑测试，也无法判断是否卡死。

**落地**：

- **核心**：`StepContext` 增 `onToolCall`/`onToolResult`（`scheduler.ts`）；`tool-dispatch.ts` 在 `executeCall` 内触发——**含早退分支**（deny/ask 拒/dedupe/未注册），用统一 `finish()` 收口保证 call/result 配对不丢。`toolCallSummary()` 抽参数摘要（优先 path/command/pattern/query 等可辨识字段，截断 120 字符防刷屏）。
- **成败判定**：`ok = !('error' in output)` —— 失败也外发（**不静默**），用户能看到哪一步出错。
- **runner** 透传（与 `onAssistantText` 同层，均可选）。
- **CLI 消费**：chat 打印 `⚙ tool summary`（失败打 `⚠`）；**TUI 接上 `pushTool`**——那个此前零调用的死 API 现在真的被喂数据了（`app.ts` 的 `run` 回调增第三参 `onTool`）。
- **测试**：`tool-progress.test.ts` 5 例（含「失败 ok=false」「并行多工具不丢事件」「未传回调不炸」）；chat +1（断言输出含工具名与参数摘要）；tui +2（`pushTool` 渲染 ⚙ 行 + 与流式共存）。

### G3 崩溃后整个会话不可恢复（torn tail）✅ 已完成（2026-09-11）

**证据**：`jsonl.ts:93-97` 任何损坏行 → `loadEvents` **throw**；`errors.ts:103-110` 的提示是「删除对应 .jsonl 重建」。

**后果**：崩溃/断电写一半的最后一行 → `ls` 标 corrupt、`--resume` 直接失败，**整个会话弃档**。这是「日常使用」最容易踩的坑，且后果最重。

**现状说明**：`spec/jsonl-store.md` 的 Out of Scope 明确把「torn tail 物理截断修复」列为后续模块——**是有意取舍**。但按「完整 agent」判据，该提上来。

**落地**（`jsonl.ts` + `event-log.ts`，spec/jsonl-store.md 同步演进）：

- **容忍边界严格**：仅**末行** + **JSON 解析失败**（=物理写一半）+ **前面已有成功解析的事件**（崩溃锚点）三者同时满足才截断容忍；`onTruncated` 信号告知（**不静默**）。
- **仍 fail loud 的情形**：中间行损坏；末行 JSON 合法但 schema 非法（=逻辑脏数据）；**整体非 JSON**（如 `not-json`）；只有头行无锚点。→ 不把真损坏误判为崩溃残行而静默吞。
- **`repairTornTail()`**：`EventLog.restore` 容忍后**物理截掉残行**。

> **实现中发现的真陷阱**（不修则本次容忍反成陷阱）：残行**无结尾换行**，直接 `append` 会与之**拼成一行**——新事件被静默写坏（既非合法残行也非合法事件）。且残行留在文件中间，下次 restore 会因「中间损坏」throw，会话第二次启动彻底不可读。
> 双重修复：`appendEvent` 检查末字节非 `\n` 则先补换行隔离；`restore` 物理截掉残行。端到端测试锁死「残行 → restore 修复 → 续写 → 再次 restore 成功」。
- **测试**：`torn-tail.test.ts` 12 例（含容忍边界四条反例 + 完整链路两条）。

## 影响体验

### G4 escalate 漏接线——run/tui 在低档 profile 下是残废的 ✅ 已完成（2026-09-11）

**证据**：`createEscalationTool` **只在 `chat.ts:205` 装配**。`run.ts:48` 与 `tui.ts:37` 都 `setupEscalation` 并把 `getProfile` 喂了 policy，**却从未注册 escalate 工具**。佐证：`cli-shared.ts:8` 导入了 `createEscalationTool` 却全文未用（死导入）。

**后果**：`DALUO_PROFILE=read-only/workspace` 下用 `daluo run` / `daluo tui`，ask 类动作**永远无法升级、直接拒**——而 policy 已按可变 profile 配置，等于只装了一半。

**判定**：**这是 bug，不是设计取舍**（无任何 spec/注释说明 run/tui 应排除 escalate）。

**深挖发现更完整的缺口**：run/tui 不只缺 escalate，它们**连基本权限确认通道都没有**（`confirm`/`askUser` 全空）。即 `DALUO_PROFILE=workspace` 下 run/tui 的**所有 ask 类动作都 fail-safe deny**，escalate 只是其中一项。

**根因**：三个入口（chat/run/tui）**各自内联装配** policy+guardian+escalation+工具，逐次演进后漂移。只补 escalate 是治标。

**落地**：抽 `setupSession()`（`cli-shared.ts`）作**唯一装配入口**，三入口共用：

- 一处完成 policy（含 `getProfile` 可变档）+ guardian + 后置诊断 + 记忆 + 工具 + 确认通道。
- **escalate 注册条件**：低档 profile **且有确认通道**——无通道等于无人可审批，暴露给模型只会空转（对齐 ask_user_question「无通道=模型不可见」先例）。
- **新增 `createConfirmChannel({ isTTY })`**：有 tty 才返回通道，无 tty（CI/管道）→ `undefined`，**保持 fail-safe deny 语义不变**（不因新增能力而放宽无交互环境的安全边界）。y/yes 放行、空/n 拒、无法识别重问、EOF→拒（同 chat 语义）。
- **收口范围**：run ✅、tui ✅、chat ✅（chat 保留 `--resume` 与共用 readline 的 `ask.confirm`，装配部分改为调用 `setupSession`）。
- **测试**：`session-setup.test.ts` 10 例——含「低档+通道 → escalate 可见」「低档无通道 → 不注册」「danger-full → 无 escalation」「getProfile 反映升级后档位」「抽取后不丢工具」。
- **端到端**：真调 escalate 工具 → `{kind:'success'}` 且 `getProfile()` 变 `danger-full`（policy 真会读到新档）。

**顺带补上审计指出的测试盲区**：`cli/src/run.ts` 此前**无任何测试**，而 G4 漏接线正是这块无网所致——`session-setup.test.ts` 即为该装配面的回归网。

### G5 run 无 `--resume`，ls 不打印可用路径 ✅ 已完成（2026-09-11）

**证据**：`run.ts:37-40` 无 `--resume`/`--continue`；`ls.ts:78` 只打 basename（`${m.file}`），而 `chat --resume` 只吃**路径** → 用户必须自己拼 `.daluo/sessions/`。`tui.ts:43` 每次新建 logFile，无 resume 入口（chat 有、tui 没有）。

**落地**：

- **`ls` 打印续跑指引**：末尾输出 `续跑：daluo chat --resume <file>`（取最近的非损坏会话），可直接复制。
- **`--resume` 接受裸文件名**：新增 `resolveResumeTarget()`——含分隔符/绝对路径原样，裸文件名补 `.daluo/sessions/` 前缀。于是 `ls` 输出的 basename 可直接喂 `--resume`，两侧闭环。
- **`run` / `tui` 均支持 `--resume`**（此前只有 chat 有）；文件不存在 → fail loud **且给出解析后的完整路径**（便于用户看出前缀补在哪）。

### G6 chat 默认非流式 ✅ 已完成（2026-09-11）

**证据**：`chat.ts:175` `const streaming = argv.includes('--stream')` —— 默认非流式；`run.ts:74` 更是只打最后 reply。

**落地**：chat **默认流式**（`--no-stream` 关闭）；`run` 增 `--stream`（默认仍只打最终 reply，便于脚本消费）；`run` 同时接上 G2 的工具进度行（`⚙`/`⚠`，走 stderr 不污染 stdout 结果）。

### 附带修复：参数解析的位置假设

`run.ts` 原为 `const prompt = args[1]`——**假设位置参数必在第二位**，加选项后失效（`daluo run --stream "问"` 会把 `--stream` 当 prompt）。抽 `parseCliArgs()`（`args.ts`）显式区分命令/位置参数/带值选项/布尔 flag，三入口共用，根治该假设。

### G7 server 缺 `toolResultsDir` → 大输出不落盘 ✅ 已完成（2026-09-11）

**证据**：`server.ts` 无 `toolResultsDir`（`run.ts:68`/`chat.ts:216` 都传了）；`runner.ts:66-69` 注释「缺省无根 = 预算内联省略 fallback」。

**后果**：server 场景大输出被内联省略且**不落盘 → agent 无法 read 续读**，能力退化。

**落地**：`toolResultsDir: join(daluoDirOf(cwd), 'tool-results')`。测试真造假大文件（300KB）验证产物目录生成。

### G8 server 是降级 agent ✅ 已完成（2026-09-11）

**证据**：`server.ts:98` 只挂 policy——无 guardian / askUser / compactBudget / memory / session_search（`run.ts`/`chat.ts` 都有）。

**判定**：有注入接缝但未记 Out of Scope，属**未接线**。

**落地**（`createDaluoServer` 装配对齐 CLI）：

| 能力 | 落法 |
|---|---|
| 记忆 | 记忆工具 + `autoRecall`/`autoExtract`；路径 `cwd/.daluo/memory.jsonl` **与 CLI 同约定** → **HTTP 与 CLI 共享同一份项目记忆** |
| session_search | 目录注入 + 复用 `SessionIndex`（进程级复用，跨请求不重建连接） |
| guardian | **缺省开启**（对齐 CLI）；`guardian: false` 关，或传自定义审查 llm |
| compact | 缺省同 chat（64k / keep 8），可经 `opts.compact` 覆盖 |
| askUser | 注入接缝；**缺省无通道 = fail-safe deny**（HTTP 场景拒绝优于静默放行） |
| policyAsk | 新增 `opts.policyAsk`——HTTP 场景常需把 `.env` 等敏感路径配为 ask（缺省 policy 无 ask 规则） |

**保留宿主覆盖权**：`opts.tools` 显式注入时不覆盖（宿主自组 tools/probe 的既有用法不受影响）。

**测试**：`server-assembly.test.ts` 7 例（落盘产物生成 / 记忆跨请求持久 / session_search 可用 / guardian deny 真拦 / compact 不炸 / askUser 被调且拒后不写 / 无通道 fail-safe deny）。

## 边缘 / 记账

| 项 | 证据 | 说明 |
|---|---|---|
| ~~textLoop 两个 step 未接线~~ | **2026-09-14 已接线**（`runner.ts` steps 数组装配 detect/recover；文本出口 → detect → completion-guard） | 原「有意不接」的理由被 completion-guard 的纠正循环证伪（`spec/scheduler.md` §3.1）。现有测试：纯函数 + 两 step 直测 + 真实 E2E（`text-loop-recovery.test.ts`） |
| `Tool.timeoutMs` | **2026-09-14 已接线**（`executeCall` 的 dispatch 级截止；fs 类工具已声明≥30s）——见 `spec/tool-registry.md` 演进节 | 缺口已闭合 |
| `Tool.isConcurrencySafe` | `tool.ts:35` 自述「预留…本基不接线」 | 仍有意为之（死字段；批并发**上限**已另接线，见 `spec/parallel-tools.md` 演进节） |
| `ToolRegistry.child()`/`restrict()`/`disposeAll()` | `tool-registry.ts:84,90,99` 实现+测试，**生产零调用** | 有意为之（`runner.ts:174` 自述预留） |
| `cli/src/tui/keys.ts` `KeyParser` | 生产零调用，仅测试引用（TUI 实际用 ink TextInput） | 死代码，可删 |
| `agent-message.ts:4` 注释过时 | 注释说「运行中发消息留后续」，但**消息邮箱已实现**（inbox 在 `request-step.ts:44-53`） | 文档漂移，非缺口 |
| `chat.ts:213` compact 预算硬编码 | `{ contextWindowTokens: 64_000, keepMessages: 8 }`，无 env 覆盖 | 边缘 |
| `chat.ts:129` readline 单行 | 无多行输入/粘贴合并；无 `/` 命令、无 model 切换、无 token/成本显示 | 边缘 |
| `async-agent.ts:12` 子代理会话落 tmpdir | 不在 `.daluo/sessions`，`daluo ls` 看不到 | 有意为之（原则①豁免已声明） |
| `cli/package.json` bin 用 bun shebang | `run.ts:1` `#!/usr/bin/env bun` | 分发问题，非 agent 能力 |

## 测试盲区

| 模块 | 状态 | 严重度 |
|---|---|---|
| `cli/src/run.ts`（装配：policy+guardian+assembleTools+参数） | ✅ **已补**（G4：`session-setup.test.ts` 10 例覆盖装配面——G4 漏接线正是这块无网所致） | 已闭合 |
| `memory/scrub.ts` | 无独立测试（仅经 remember 间接 1 例；正则分支多：AWS/JWT/私钥/Bearer/环境变量式） | 影响体验 |
| `detect-text-loop.ts` / `recover-text-loop.ts` | 两个 step 文件无直测（`steps.test.ts` 用的是自建模拟 step） | 边缘 |
| `llm/abort.ts` / `agent/context-block.ts` / `tui/app.ts` | 仅间接覆盖 | 边缘 |
| 6 个 smoke（llm/streaming/subagent/workflow/memory/context） | `describe.skipIf(!DALUO_LLM_API_KEY)` → **CI/pre-commit 恒跳过** | 真 key 验收是一次性人工结论，非回归防线 |

## 建议顺序

1. ~~**G1 可中断**（最硬门槛）~~ ✅ **完成**（2026-09-11）
2. ~~**G2 进度可见**~~ ✅ **完成**（2026-09-11）
3. ~~**G4 escalate 漏接线 + 补 run.ts 装配测试**~~ ✅ **完成**（2026-09-11）
4. ~~**G6 chat 默认流式 + G5 run --resume / ls 打印路径**~~ ✅ **完成**（2026-09-11）
5. ~~**G3 torn-tail 容忍**~~ ✅ **完成**（2026-09-11）
6. ~~**G7 server toolResultsDir**~~ ✅ **完成**（2026-09-11）
7. ~~**G8 server 补 guardian/askUser/memory 等**~~ ✅ **完成**（2026-09-11）

> **全部缺口已闭合**（2026-09-11）：阻塞级 G1/G2/G3、体验级 G4/G5/G6/G7/G8 均已完成。「完整 agent」判据下无剩余待办——后续为产品壳与排低项（见 `spec/compat-sirius.md` 三态口径）。

## 明确不必补（有意为之，各有理由）

fork/分支会话（未规划）、`Tool.isConcurrencySafe` 谓词预留、`child/restrict/disposeAll`、`ask_user_question` 在 run/tui/server 缺席、ls 的删除/分页、web_search（需 provider）、MCP notifications、子代理会话在 tmpdir。
