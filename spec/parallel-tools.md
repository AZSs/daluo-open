# 并行工具执行（v1）

> 状态：**accepted（已实现，typecheck 0 错 + parallel 2 用例全绿）**。LLM 一次 assistant 消息可带多个 tool_calls（如同时读多个文件），当前 tool-dispatch **串行**逐个执行。改为**执行并行 + append 串行**（事件日志 seq 单调约束）。

## Problem Statement

agent 要读 3 个文件时，LLM 发 3 个 read_file tool_calls。现在 tool-dispatch 一个 for 循环串行执行——第 1 个读完才读第 2 个，慢。工具彼此独立（无共享状态），应可并发。

## Solution

tool-dispatch 改两段：
1. **执行并行**：对每个 call 做决策点派发 + schema 校验 + tool.run，全部 `Promise.all` 并发，收集 `{ toolCallId, result }[]`。
2. **append 串行**：结果按事件序顺序 append tool/result（EventLog.append 校验 seq===lastSeq+1，不能乱序）。

### 领域语言

**执行并行**：多个工具 run 同时进行（Promise.all），互不等待。
**append 串行**：tool/result 事件按 seq 顺序逐个写入日志（事件日志唯一真相要求 seq 单调）。
_Avoid_: 把 append 也并发（会破坏 seq 单调 / EventLog 校验 throw）。

## User Stories

1. 作为 agent，我想一次发多个 tool_calls 时工具被并发执行，以便读多文件/多操作更快。
2. 作为核心，我想 tool/result 事件仍按 seq 顺序写入日志，以便事件日志真相不变、fold 正确。

## Implementation Decisions

### 1. tool-dispatch 执行段改两段

```ts
// 段1：执行并行——每个 call 决策点+校验+run，Promise.all 收集结果
const executions = await Promise.all(calls.map(async (call) => {
  const approved = dispatchToolPoint(decision, { ... })
  // ...isPolicyDenied / 未注册 / schema 校验 / tool.run → result
  return { toolCallId: call.toolCallId, result }
}))

// 段2：append 串行——按事件序逐个 append（seq 单调）
let seq = log.snapshot().length + 1
for (const { toolCallId, result } of executions) {
  await log.append({ ...tool/result, toolCallId, seq, output })
  seq += 1
}
```

- executions 顺序 = calls 顺序（Promise.all 保序），append 串行按此序 seq 连续。
- tool.run 的 error result / policy 拒绝 / schema 校验失败结果在并行段各自确定。
- 实现注：单 call 执行（决策点 + policy + schema 校验 + tool.run → 最终事件 output：success 原样 / error 包 {error}）抽为独立 `executeCall` 函数——可并发、可独立测；tool-dispatch 只做「Promise.all 收集 + 串行 append」编排，append 零转换（executeCall 已产最终形态）。

### 2. 并发语义

- 工具彼此独立（bash/read/write 无共享状态）——并发安全。
- policy 的 before/tool 派发在并行段各自调用（各 call 独立决策）。
- 失败隔离：单工具 error 不影响其他执行（各自返回 error result，LLM 统一看）。

## Testing Decisions

- **测什么**：多 tool_calls 并发执行 + tool/result 顺序 append。
- **好测试的样子**：①mock LLM 一次回 2 个 read_file（不同文件）→ 两个 tool/result 都落、内容正确、seq 连续；②工具并发（一个延迟模拟，测总耗时 < 串行——可选，不易稳定，用调用顺序断言替代）；③单工具失败不影响其他（一个 error result + 一个 success result 并存）；④executions 保序 append seq 连续。
- **在哪测**：`packages/core/test/agent/parallel-tools.test.ts`（沿用 tool-loop mock LLM 模式）。
- **seam 确认**：测 AgentRunner 或 tool-dispatch 公共行为。

## Out of Scope

- 工具间依赖/共享（当前工具独立，无此需）。
- 结果乱序回 LLM（tool role 需按 call 序——append 串行保证）。
- **读写分区（非只读串行）**：claudecode 是「只读并行 / 非只读串行」（`services/tools/toolOrchestration.ts` 的
  `partitionToolCalls`），v1 曾列为「后续加限制」。**2026-09-14 复核后仍不做**，理由是证据不足：
  daluo 的批内并发写**是刻意的既有语义**（`test/agent/tool-dispatch-diag.test.ts` 有一条用例专门断言
  「同批两个 write（不同文件）→ probe 并发各调一次」，且正确性由 file-gate 的 `fileState`/dirty 机制承担）。
  要改成串行，得先有「并发写真的出过事」的证据，否则就是拿掉一条有意设计去换一条未经验证的保险——
  与「不做无证据的补丁」相冲。**留下**：若将来出现「同批同路径并发写 → 后写覆盖」的真实现场，
  再据此（带复现）改判。
- **`isConcurrencySafe` 谓词接线**：同上，暂不接线（字段仍预留）。

## 演进：批并发上限（2026-09-14）

> 这一节已迁出（2026-11）：正文见 `parallel-tools-history.md`（同名小节）。

## Further Notes

- **执行并行 + append 串行**是事件日志真相约束下的自然解：工具执行是过程态可并发，事件写入是真相必须有序。
- 与 to-llm 映射配合：fold 后 toolCalls 按序有 output，回传 LLM 的 tool role 消息顺序不变。

## 演进：批边界落日志（2026-10-14，`G8-33`）

> 这一节已迁出（2026-11）：正文见 `parallel-tools-history.md`（同名小节）。

## 演进：副作用串行 + exec 失败屏障（`P1-a`，2026-11-19）

**问题**（研究结论 + 本仓形态）：批内所有工具**一律并发**。对只读调用没问题，但对副作用调用是隐患：
①并发写**不同文件**时，各自的「读-算-写」中间态互相不可见（`G2-37` 只挡了同一路径，不同路径没挡）；
②两条命令同时改工作区时，「谁基于谁的状态」说不清，事后也没法从日志复现；
③更糟的是**前一条命令失败了，后面的写/命令照样盲跑**——失败的工作区状态被后续动作埋掉。

**做法**（`agent/tool-dispatch.ts`）：
- **只读调用**（`readOnly === true`）照旧**有界并行**（并发上限、只读批次性能都不动）。
- **副作用调用**（`readOnly !== true`：写/编辑/命令）按 `calls` 顺序**一条条串行**；
  同一批的重复写拒（`duplicate-write-in-batch`）在串行路径上依然成立。
- **exec 失败屏障**：本批**任一 `shell` 工具失败** ⇒ 后续副作用**不执行**，结果回
  `{error, code:'skipped-prior-failure'}`（文案点名失败的那条调用 + 为什么不再盲跑）。
  **屏障只由 shell 失败设立**：写/编辑失败通常是「参数或目标不对」的可恢复错误，不连坐后面的
  独立写入（否则模型改一处失败就把整批后续都废掉，反而更难恢复）。
- **`tool/batch` 事件增可选字段 `skipped`**（仅在 >0 时写，旧日志/老形态逐字不变）：批边界如实
  记「有几条因前序失败而没跑」。

**代价（明说）**：混合批（读+写/命令）里写/命令从「并行」变「串行」⇒ 同一批多个慢命令的总耗时
变成**之和**。这是有意的：副作用之间没有安全的重叠语义；要靠并行提速就分批（模型侧本来就该一次
少发几条副作用）。TUI 刀89 的端到端判据随之改写：两个 `bash` 现在**按序串行**（读数始终只报一条、
总耗时 = 两条之和），「多个并行时报个数」的文案仍由状态栏纯函数用例钉住。

**测试**：`test/agent/parallel-tools.test.ts` 的「副作用串行 + exec 失败屏障」三例
（只读并行峰值 >1 / 副作用峰值 = 1 且顺序 = calls 顺序 / `[bash(失败), write_file]` ⇒
`skipped-prior-failure` + 文件未生成 + `tool/batch.skipped === 1` / 写失败不连坐）、
`test/agent/tool-dispatch-limits.test.ts`（并发上限改用只读工具——上限这条轴与串行无关）、
`cli/test/tui-interactive-e2e.test.ts`（真 pty：串行硬证据 ≥ 两条 sleep 之和）。
