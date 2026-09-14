# guard 横向实读：五家 agent 内核的「失控保护措施」

> 状态：**实读记档（2026-09-14）**。用途：给 daluo 的失控保护面定「该补什么 / 不该抄什么」提供逐条取源，
> 避免凭印象加闸（本仓硬要求：断言先取源）。
>
> **方法**：5 个只读子代理分仓审计（`claudecode` / `codex` / `deepseek-harness`(dsh) / `sirius` + `sirius-base` / `Tianshu-harness`），
> 产出「机制 → `文件:行号` + 常量原文 + 默认开关状态」清单；**标 ✓ 的条目由本人再逐条实读复核**（复核命令见每节末）。
> 未标 ✓ 的是子代理实读结论，未逐条复核——引用时按此校正可信度。
>
> 范围：只审「agent 主循环的失控保护」这一竖切面（打转检测 / 轮次与预算 / 拒绝熔断 / 重试超时 / 取消 /
> 工具执行侧限制 / 递归深度 / 预算耗尽与溢出行为）。不审 UI、插件、遥测。

## 0. 一句话结论

daluo 在「打转熔断 + 轮次缺省 + 流式看门狗」上**已不落后甚至更严**；
真差距是**检测面窄**（只认字节完全相同的重复）与**两条死字段**（per-tool 超时、批并发上限）。

## 1. 逐家要点（只列保护措施，不含功能面）

### claudecode ✓

- **重复工具调用检测：无**。全仓无按 (toolName+input) 计数；只有 prompt 软话
  （`constants/prompts.ts:189` "do not re-attempt the exact same tool call"）。
- **轮次预算：主循环无默认**——`QueryEngine.ts:146` `maxTurns?: number`（可选、无缺省）；✓ 复核 `query.ts:1705`
  `if (maxTurns && nextTurnCount > maxTurns)` → 发 `max_turns_reached` attachment 后 return（**优雅停**）。
  唯一有缺省的是 **fork 子代理 `maxTurns: 200`**（✓ `tools/AgentTool/forkSubagent.ts:65`）。
- **成本预算**：`QueryEngine.ts:147` `maxBudgetUsd?` 无缺省；`:972` 超限 yield `error_max_budget_usd` 优雅停。
- **时长**：主循环无 wall-clock 上限（只有 server `--idle-timeout 600000`）。
- **拒绝熔断** ✓：`utils/permissions/denialTracking.ts:12-15` `{ maxConsecutive: 3, maxTotal: 20 }`；
  headless 无人类可问时改为 `AbortError` 硬停（`utils/permissions/permissions.ts:1024`）；
  **门控**：整条在 `feature('TRANSCRIPT_CLASSIFIER')` 的 auto-mode 分支内——非默认通用。
- **重试/退避**：`services/api/withRetry.ts:51,55` `DEFAULT_MAX_RETRIES = 10` / `BASE_DELAY_MS = 500`，
  `MAX_529_RETRIES = 3`；退避 `min(500×2^(n-1), 32000)` + 0–25% jitter。
- **流式 idle 看门狗** ✓ **默认关**：`services/api/claude.ts:1874` 受 `CLAUDE_ENABLE_STREAM_WATCHDOG` 门控，
  阈值 90s（`:1877-1879`）。请求总超时 `API_TIMEOUT_MS` 默认 600s（`services/api/client.ts:144`）。
- **取消** ✓：`abortController` 随 context 传入工具（`Tool.ts:180`），Bash 把 signal 交给子进程
  （`tools/BashTool/BashTool.tsx:881`）；并发工具用 sibling controller 联动杀兄弟（`StreamingToolExecutor.ts:59,362`）。
- **工具执行侧**：并发上限 ✓ `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY` 默认 **10**（`services/tools/toolOrchestration.ts:8-11`），
  **只读并行 / 非只读串行**（`partitionToolCalls`）；结果上限 `DEFAULT_MAX_RESULT_SIZE_CHARS = 50_000`、
  每消息聚合 `MAX_TOOL_RESULTS_PER_MESSAGE_CHARS = 200_000`（`constants/toolLimits.ts:10,49`）；
  Bash 工具自带 `DEFAULT_TIMEOUT_MS = 120_000` / `MAX = 600_000`（`utils/timeouts.ts:2-3`）——
  **通用 per-tool 超时不存在**。
- **递归**：只有 `isInForkChild()` 防 fork 递归（`tools/AgentTool/forkSubagent.ts:78`，门控 `FORK_SUBAGENT`）；
  通用子代理深度上限未找到。
- **压缩失败熔断** ✓ **默认开**：`services/compact/autoCompact.ts:70` `MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3`，
  命中即停止重试并继续（`:261`）。源码注释给了真实数据：*BQ 2026-03-10: 1,279 sessions had 50+ consecutive
  failures (up to 3,272) in a single session, wasting ~250K API calls/day globally.*
- **真正默认开的通用保护只有两条**：`max_output_tokens` 恢复上限 3（`query.ts:164`）与上面的 autocompact 熔断。

### codex ✓

- **重复调用/文本检测：无**。主循环 `codex-rs/core/src/session/turn.rs:334` 的 `loop` 只由 `needs_follow_up` 退出；
  ✓ 该文件 `:520` 注释直言 *"as long as compaction works well … we shouldn't worry about being in an infinite loop."*
- **轮次/时长/成本上限：全无**。有 `RolloutBudget`（加权 token 硬熔断，超限 `SessionBudgetExceeded`
  → `turn.rs:2670` `break Err` = **报错结束**），但 ✓ **门控 `Feature::RolloutBudget`, `default_enabled: false`**
  （`codex-rs/features/src/lib.rs:1607-1611`），且 `limit_tokens` 必填无缺省。
- **ThreadGoal 软收尾**（`protocol/src/protocol.rs:4022-4033`，`token_budget` 无缺省）：
  超限注入收尾提示（`ext/goal/src/steering.rs:96`），**不是硬中断**。
- **拒绝熔断** ✓（自动审批通道）：`core/src/guardian/mod.rs:65-69`
  `MAX_CONSECUTIVE_GUARDIAN_DENIALS_PER_TURN = 3` / `MAX_RECENT_AUTO_REVIEW_DENIALS_PER_TURN = 10`（窗口 50），
  命中**中断整个 turn**（`guardian/review.rs:292-329` `abort_turn_if_active`）；审阅超时 90s（`guardian/mod.rs:63`）。
- **重试**：`model-provider-info/src/lib.rs:27-35` `DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000`、
  `DEFAULT_STREAM_MAX_RETRIES = 5`、`DEFAULT_REQUEST_MAX_RETRIES = 4`；退避 `INITIAL_DELAY_MS = 200` ×2 + jitter。
- **取消**：`Op::Interrupt` → `abort_all_tasks`（`session/handlers.rs:541`）；先等
  `GRACEFULL_INTERRUPTION_TIMEOUT_MS = 100` 再 `handle.abort()`（`core/src/tasks/mod.rs:70,930-938`）；
  exec 取消走 `kill_child_process_group`（`core/src/exec.rs:59`）。
- **工具执行侧**：`DEFAULT_EXEC_COMMAND_TIMEOUT_MS = 10_000`（`core/src/exec.rs:61`）；
  输出 `DEFAULT_OUTPUT_BYTES_CAP = 1024*1024` ✓（`utils/pty/src/lib.rs:14`）、模型可见截断 10_000 bytes；
  并发**无上限常量**；每轮工具调用数上限未找到。
- **递归/并发** ✓：`core/src/config/mod.rs:244` `DEFAULT_AGENT_MAX_DEPTH: i32 = 1`（超限拒绝 spawn）、
  `:234-235` `DEFAULT_AGENT_MAX_THREADS = Some(6)` / 每会话并发 4。

### deepseek-harness (dsh) ✓

- **重复工具调用** ✓：`packages/guard/repeat-tool-reminder/src/index.ts:213` 自述 *"Observe-and-enrich, never veto"*——
  **纯 advisory，无熔断**；阈值 `thresholds = [3,5,8]`（`:46`），链键 = 深键排序后的 `[name, canonicalArgs]`（`:89-105`），
  被拒调用也计数（`:181-188`）。
- **重复文本 / 无进展检测：未找到**。
- **主循环轮次/预算：未找到**（`packages/core/agent-loop/src/agent.ts:269-350` 为无计数 `while(true)`）；
  有 Goal 轮次预算 `defaultMaxGoalRounds = 256`（`packages/goal/goal/src/index.ts:244`，耗尽**优雅停**）、
  Ralph `maxRounds` 默认 256 / base 覆盖 64。
- **拒绝熔断：未找到**（只有审批结果类型，无计数）。
- **重试**：`packages/llm/llm/src/retry-policy.ts:14-24` `DEFAULT_MAX_RETRIES = 5`、`INITIAL 500ms`、`MAX 10s`、
  jitter 0.1，空响应也算可重试；无界 `mode:'always'` 需 provider 显式 opt-in（`:94-97`）。
  流式 idle `DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000`（`llm/llm-deepseek/src/adapter.ts:145`）。
- **取消**：**协作式，明说不硬杀**——`packages/core/tools/src/index.ts:1517-1520` *"Cancellation never abandons the body:
  a started promise reaches quiescence before its outcome becomes `ABORTED`."*；未启动的调用合成
  `ABORTED_BEFORE_DISPATCH`（`agent-loop/src/tool-calls.ts:250-260`）。
- **工具执行侧**：`timeout-policy` 只包**声明了 `timeoutMs`** 的工具（`packages/guard/timeout-policy/src/index.ts:56-79`），
  web 工具默认 30s（`packages/web/tool-web/src/index.ts:27`），**bash/read/write/edit 未设**；
  并发 `DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10`（`core/agent-loop/src/constants.ts:6`）；
  每轮工具数上限未找到；结果靠 spill `maxInlineBytes: 50000` + pruner `8192/4096/1024`。
- **递归**：`packages/subagent/tool-subagent/src/index.ts:129` `maxDepth` 默认 **3**，深度持久化进 session meta
  （重启保留）；子代理并发上限未找到。
- **溢出**：`compaction-basic` `thresholdRatio 0.8` / `compactionRetries 1` / `maxOverflowRetries 1`，有界后放行。

### sirius（主仓）/ sirius-base（前两代，重点看踩过的坑）

- **重复文本（text-loop）** ✓ sirius：`packages/sdk/src/engine/agent.ts:36-37`
  `TEXT_LOOP_TRIGGER_COUNT = 3` / `TEXT_LOOP_MAX_RECOVERY = 2`，超限 `stopReason="text-loop-recovery"` **优雅 break**。
- **重复工具调用**：sirius `packages/sirius/src/session/processor.ts:36` `DOOM_LOOP_THRESHOLD = 3`
  连续同名同参 → `permission.ask({permission:"doom_loop"})`（`:452-477`）——**问人不自动熔断**；
  sirius-base `packages/sdk/src/guard/repeat-tool-reminder.ts:17` 阈值 `[3,5,8]`、**纯 advisory**
  （文件头自述 never veto），且只对 `call.agent !== undefined` 的调用计数（绕开 loop 直调即失效）。
- **轮次上限** ✓：sirius `packages/sdk/src/engine/agent.ts:135` `turn >= maxTurns` → `stopReason="max-turns"` 优雅停；
  但 `steps` 全链 optional 无缺省（`config/agent.ts:59`）→ **主交互路径默认无限轮**；
  SDK 子代理缺省 10。
- **收益递减早停** ✓：sirius `packages/sirius/src/agent/token-budget.ts:17-19`
  `USAGE_THRESHOLD = 0.9` / `DIMINISHING_CONTINUATIONS = 3` / `DIMINISHING_INCREMENT = 500`
  （连续 3 次续跑且相邻增量 < 500 token → 判原地打转）；配置 `onlyUnattended` 默认 true → **最需要保护的交互路径反而没开**。
- **其它熔断** ✓：`packages/sirius/src/agent/stop-hook.ts:11` `MAX_STOP_HOOK_BLOCKS = 3`（Stop hook 连续 block 上限，
  到顶转 pass）；`packages/sirius/src/session/compaction-breaker.ts:14` `MAX_COMPACTION_FAILURES = 3`。
- **重试**：sirius `packages/sirius/src/session/retry.ts:8-11` `RETRY_INITIAL_DELAY = 2000` ×2、cap 30s；
  sirius-base `llm/retry-policy.ts:30-34` `maxRetries` 默认 **2**。
- **工具执行侧**：sirius-base 并发 `deps.maxParallelToolCalls ?? 4`（`loop/agent.ts:321`）。
- **踩过的坑（反面教材，本表最重要的一节）**：
  1. **保护「看起来有」**：sirius-base `SubagentRequest.maxTurns`（`agent/subagent.ts:9`）**声明后全仓无人读取**——死字段；
     其主循环 `loop/agent.ts:600` 的 `for (;;)` **只认 signal.aborted**，无步数上限。
  2. **安全上限做成「用户不配就没有」**：sirius `steps` 无缺省、`tokenBudget` 只对 unattended 开、
     结果预算常量 `DEFAULT_TOOL_RESULT_BUDGET_CHARS = 30_000` 存在但**默认关闭**（`config/config.ts:271-274`）。
  3. **深度限制只在部分路径生效**：sirius-base 的 depthLimit 仅 in-process/fork 路径支持，
     spawn/external provider 会 `UNSUPPORTED_CAPABILITY`（`agent/subagent-runtime.ts:812-823`）。
  4. **超时是协作式的**：sirius-base `guard/timeout.ts:6-8` 明说「只通知不硬杀」，不响应 signal 的工具永远不会被停。

### Tianshu-harness ✓（检测面最全的一家）

- **doom-loop（重复调用）** ✓ 双指纹双档：`src/agent/trace-store.ts:358-365`
  `NORMAL_DOOM_THRESHOLDS = { exact: { window: 8, blockConsec: 5, blockFreq: 7, warnConsec: 3, warnFreq: 5 },
  class: { window: 12, blockConsec: 9, blockFreq: 10, warnConsec: 6 } }`；
  goal 模式放宽（`:367-372`）；源码注释（`:355-357`）给了「class 更粗故阈值更高」的理由
  （`all grep/rg/find patterns share grep·error`）。
- **polling-storm** ✓：`trace-store.ts:237-238` `POLLING_STORM_WARN_TURNS = 3` / `ABORT_TURNS = 6`（同类轮询且无文件推进）。
- **exploration-stall** ✓：`src/agent/exploration-stall.ts:36-37` `ADVISORY_THRESHOLD = 12` / `DEFAULT_HARD_THRESHOLD = 15`
  （连续只读工具）。
- **wedged-loop** ✓：`src/agent/turn-orchestrator.ts:341` `MAX_WEDGE_REPEATS = 3`——注释说明它专治
  「requires user approval 的拒绝死循环 + 同参同错重试」*"spinning to maxTurns and ballooning context → OOM"*。
- **convergence**：`src/agent/convergence-detector.ts`（相似度 + 无工具轮综合分，分档 200K/1M）——
  熔断前**首次直落 L3 会降级为 kick**（`src/agent/loop.ts:3039`）。
- **轮次** ✓：`src/config/schema.ts:370` `maxTurns` 默认 **200**（`config/default.ts:109` 同值）；
  YOLO 模式写 0（无限）但有 `AUTONOMOUS_HARD_CAP_TURNS = 1000`（`turn-orchestrator.ts:38`）兜底。
- **工具执行侧** ✓：`DEFAULT_TOOL_TIMEOUT_MS = 120_000`（`src/agent/tool-pipeline.ts:143`）；
  结果 `PER_MESSAGE_TOOL_RESULT_BUDGET_CHARS = 120_000`（`constants.ts:327`）、bash 原始 spool 8MB、
  模型侧 `MODEL_MAX_LINES = 200`；**并发无上限常量**；每轮工具数上限未找到。
- **递归/并发** ✓：`MAX_DELEGATION_DEPTH = 2`（`src/agent/coordinator.ts:782`，超限记 blocked）；
  全局 worker 并发默认 3（`bootstrap.ts:1907-1912`）。
- **其它**：worker 熔断器 `failureThreshold: 3` + cooldown 30s/120s（`worker-circuit-breaker.ts:37-41`）；
  worker 静默判定 90s/120s（`worker-liveness.ts:20-27`）；watchdog 自动续跑配额 3/12/4
  （`watchdog-recovery-policy.ts:34-36`）；自我保全禁止 kill 自身进程树（`self-preservation.ts:85`）。
- **审批拒绝无独立计数器**：靠 wedged-loop + doom-loop 覆盖（其注释自述 wedged-loop 就是为拒绝环设计的）。

**复核命令（本人实读的 20 条）**：`sed -n` 逐处打印上表 ✓ 条目的 `文件:行号`（claudecode 6 处 / codex 4 处 /
dsh 3 处 / sirius+sirius-base 6 处 / Tianshu 6 处）；FIFO 阻塞探针见 §3。

## 2. daluo 现状（同一竖切面，逐条 `文件:行号`）

| 轴 | daluo | 判断 |
|---|---|---|
| 重复调用（exact） | `repeat-reminder.ts:26` 熔断档 12 + `[3,5,8]` 提醒 + `repeat-guard` | 胜过 claudecode/codex（无）、dsh/sirius-base（纯 advisory）、sirius（问人） |
| 重复调用（class） | 本文件决策 9 后具备 | 追平 Tianshu 的核心洞见（少「错误类」一维） |
| 文本重复 | `detect-text-loop` + `recover-text-loop`（有界 2） | 与 sirius 同级；claudecode/codex/dsh 无 |
| 轮次预算 | 产品缺省 **200**（`budget.ts` `DEFAULT_SESSION_BUDGET`），库不设 | 与 Tianshu 同级；胜过 claudecode（主循环无缺省）/codex/dsh/sirius（opt-in） |
| token/时长预算 | `RunBudget` 三维度齐备，但 token/时长无缺省 | 与业界同（都没缺省） |
| 成本预算 | 无（spec/budget.md Out of Scope，缺定价表） | 落后 claudecode |
| 拒绝熔断 | 3/20（`denial.ts` + `denial-guard.ts`，循环内） | 对齐 claudecode；胜过 dsh（无）/sirius（无） |
| 压缩/溢出熔断 | `steps/overflow.ts:61-62` `maxCompactions = 2` 后 **throw** | **语义落后**：claudecode/codex/sirius 都是「停止重试 + 优雅继续」 |
| 流式 idle 看门狗 | `llm/client.ts:92,146` **默认开** 90s | 胜过 claudecode（env 门控默认关） |
| LLM 重试 | `llm/client.ts:94` `DEFAULT_MAX_RETRIES = 2`；`retry.ts` 退避 cap 32s + jitter | 次数偏保守（claudecode 10 / dsh 5 / codex 4-5 / Tianshu 5） |
| 取消 | `AbortSignal` 贯穿；工具 run 收 signal | 与各家同（都是协作式） |
| per-tool 超时 | **死字段**：`tool.ts:37` 声明、生产零消费（`grep/glob`、`bash`、`web_fetch`、MCP、LSP 各自内部有超时；**fs 工具无**） | **真缺口**（探针见 §3） |
| 批并发上限 | **无**：`tool-dispatch.ts:221` 无上限 `Promise.all`；`isConcurrencySafe` 死字段（`tool.ts:35`） | **真缺口**（claudecode 10 / dsh 10 / sirius-base 4） |
| 每轮工具数上限 | 无 | 与各家同（五家都没有） |
| 子代理深度 | 结构性 **1**（子 run 不 `enableSubagent`，`runner.ts:312`） | ≈ codex 1；比 dsh 3 / Tianshu 2 / sirius-base 3 更严 |
| 子代理并发上限 | 未找到上限常量（团队侧另有 `maxMembers: 8`） | 未核实是否需补 |

## 3. fs 工具的「无超时」探针（本表唯一本人新跑的复现）

```bash
mkfifo /tmp/fifo-probe/pipe1 && node -e "await readFile('/tmp/fifo-probe/pipe1','utf8')"
# 4s 后仍未返回 → RESULT: STILL BLOCKED 4000ms 后仍未返回
```

`read_file` 走 `fs/promises.readFile`，**不接受 AbortSignal、链上无任何超时** → 读到 FIFO / `/dev/stdin`
这类特殊文件即**永久挂住整个 run**。这就是「per-tool 超时必须接线」的真实依据
（**修正**：本表初稿曾把理由写成「MCP/LSP 可能挂死」，实读后不成立——它们各自都有 15s 内部超时）。

## 4. 结论：该吸收什么 / 不该抄什么

**吸收（按性价比）**

1. **class 类指纹 + goal 放宽**（Tianshu）→ 已落 `spec/repeat-reminder.md` 决策 9。
2. **dispatch 级 per-tool 超时接线**（dsh `timeout-policy` 形态 + Tianshu 的统一 120s）→ 见 `spec/tool-registry.md`。
3. **批并发上限**（claudecode 10 / dsh 10 / sirius-base 4）→ 见 `spec/parallel-tools.md` 演进节。
4. **压缩熔断改优雅停**（claudecode/codex/sirius 共识）→ 待办（见 TODO）。
5. **收益递减早停**（claudecode `query/tokenBudget.ts` + sirius `token-budget.ts` 同源）→ 待办。

**明确不抄**

- **「上限可选、无安全默认」的打包方式**（sirius `steps` 无缺省 / `tokenBudget` 只对 unattended 开 /
  结果预算常量默认关；sirius-base `maxTurns` 死字段 + `for(;;)` 只认 abort）——这正是 daluo 已用
  「产品缺省 200」纠正的那类坑，不许退回去。
- **把门控当默认**：claudecode 真正默认开的通用保护只有 2 条，其余（`UNATTENDED_RETRY`/`TOKEN_BUDGET`/
  `FORK_SUBAGENT`/`TRANSCRIPT_CLASSIFIER`）都是实验/ant-only；codex `RolloutBudget` 是 `default_enabled: false`。
  抄之前先看开关状态。
- **「窗口峰值连续」与 27 种 hook 事件**：前者是为「只在门口看」打的补丁（本仓 `spec/policy.md` 已论证不取），
  后者是产品级 hook 面、不是 agent 内核。
