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

**动机**：v1「全并发」没有上限——模型一次吐 30 个 `bash`/`edit` 调用，`tool-dispatch.ts:221` 的
`Promise.all` 就真的同时起 30 个进程/写操作。跨项目实读：claudecode 上限 **10**
（`CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY`，`services/tools/toolOrchestration.ts:8-11`）、
dsh `DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10`（`core/agent-loop/src/constants.ts:6`）、
sirius-base `maxParallelToolCalls ?? 4`（`loop/agent.ts:321`）——三家都设了上限。

**决策**：

- `tool-dispatch` 的执行段改为**有界并发**：`DEFAULT_MAX_PARALLEL_TOOLS = 10`（对齐 claudecode/dsh），
  经 `createToolDispatchStep({ maxConcurrency })` 可调；非法值（<1/非整数）构造时 fail loud。
- **仍然保序**：用带下标的并发池（`mapWithConcurrency`）而非「切片 + Promise.all」——结果数组按 **calls 顺序**
  回填，append 仍按序 seq 连续（事件日志真相约束不变）。
- **语义不变**：仍是「批内所有 call 都可能并发」（不做读写分区，见 Out of Scope）；
  上限只约束**同时在跑的数量**，不改变「谁跟谁能并行」。
- 上限只挂在 step（agent 循环路径）；MCP server 的 `tools/call` 是单发，不经此步，不受影响。

**Testing 判据**：`mapWithConcurrency` 纯逻辑（保序、上限生效、limit>len 不炸、空集）；
`tool-dispatch` 集成（一批 N 个工具实测并发峰值 ≤ limit 且结果顺序 = calls 顺序）；
**变异验证**：把上限去掉（limit=∞）→ 并发峰值用例转红。

## Further Notes

- **执行并行 + append 串行**是事件日志真相约束下的自然解：工具执行是过程态可并发，事件写入是真相必须有序。
- 与 to-llm 映射配合：fold 后 toolCalls 按序有 output，回传 LLM 的 tool role 消息顺序不变。

## 演进：批边界落日志（2026-10-14，`G8-33`）

**缺口**：本片实现的是「**执行并行 + append 串行**」——而这恰好带来一个事后无法回答的问题：
`mapWithConcurrency` 的**分组只活在内存里**，`tool/result` 是执行完**串行** append 的 ⇒
「**哪些调用是一起跑的**」谁也答不上来（`daluo log` 里只有一串结果，看不出并发结构）。

**落法**：一批并发调用跑完，append **一条** `tool/batch`（`spec/session-event.md` 的事件）：

```
{ type: 'tool/batch', ignorable: true, toolCallIds: [...], startedAt: '...', ok: N, failed: M }
```

三条口径：

1. **一条就够**（低基数）：它记的是「调度事实」，不是进度流 —— 进度回调（`onToolCall`）
   **有意不入日志**（那是高频直播类，上游 ZCode 也把它分到「只进 live 投影、不落盘」那一档）。
2. **能力无关**：与模型/路由无关，只描述「这批是什么、什么时候开跑、成了几个」。
   与各 `tool/result` 的 `ts` 一起看，就能分辨**真并发**（结果 ts 挨着 `startedAt`）与**排着跑**。
3. **不进投影**（`fold` no-op，`ignorable: true`）：模型看不见它，也不该看见 —— 它是**给事后的人**看的
   （`daluo log` 逐条列；Web 流的渲染器**显式申明不画**，理由：逐批一条会把对话挤满）。

**判据**（`core/test/agent/parallel-tools.test.ts` +1）：一次两调用的批次 ⇒ **恰好一条** `tool/batch`、
`toolCallIds` 与调用序一致、`ok=2` / `failed=0`、`ignorable` 为真、`startedAt` 可解析、
**投影里不含它**。**变异 1/1 真红**（去掉 append ⇒ 判据红）。
