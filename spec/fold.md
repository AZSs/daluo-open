# 会话真相投影 fold（v1）

> 状态：**accepted（已实现，typecheck 0 错 + fold 单测 8 用例全绿）**。三原则①「会话真相 = 事件日志」的**重放侧**：一切状态从 append-only 事件日志 fold 得到，禁止日志之外另存「真相快照」。
> 契约见 `spec/session-event.md`（SessionEvent v1，accepted）。本 spec 与实现同 commit 同步；实现落 `packages/core/src/session/fold.ts`。

## Problem Statement

事件日志是一堆 append 的 SessionEvent，不是会话状态本身。核心每次需要「当前会话长什么样」都要从日志重放。fold 是这个重放：把事件序列投影成确定性的会话状态。它是三原则的数学保证——**fold 必须是纯函数：同一事件序列任意次 fold，结果深比较相等**。

## Solution

确定性纯函数 `foldSession(events): FoldedSession`。纯重放，不碰 IO（JSONL 存储层另 spec）。fold 是 reduce：空态起步，逐个事件 `foldEvent` 折叠进投影。

### 领域语言（续 session-event 词汇）

**FoldedSession**：一次会话从事件日志 fold 出的「当前状态」。
_Avoid_: 会话快照、数据库行。

**确定性**：同输入序列任意次 fold 结果深比较相等。
_Avoid_: 随机/时间/IO 依赖（fold 里禁止）。

**toolCalls**：按 toolCallId 索引的工具调用事实（含 input，被后续 result 补 output）。
_Avoid_: 嵌回消息内容。

## User Stories

1. 作为核心，我想从空事件数组 fold 得到空会话态，以便日志为空时有个合法起点。
2. 作为核心，我想同一事件序列 fold 任意次得到深比较相等的结果，以便三原则的确定性有测试保证。
3. 作为核心，我想 fold 后拿到有序 messages 与 toolCalls map，以便渲染与工具结果查询从投影读。
4. 作为核心，我想遇到不认识的事件 type 时显式报错，以便契约演进越界立刻红、不静默吞。
5. 作为核心，我想增量事件（assistant/delta）不改变投影事实，以便投影只反映已完成事实。

## Implementation Decisions

### 1. 形状

```ts
interface FoldedSession {
  sessionId?: string
  messages: SessionMessage[]            // UserMessage | AssistantMessage（见下）
  toolCalls: Map<string, ToolCallState> // key = toolCallId
}
```

- 不 copy session/event 的 turn/step/goal/subagent/task——v1 契约没有这些事件，fold 只投影 v1 契约能表达的事实（后续契约加事件，fold 加 case）。
- `assistant/delta`、坏路径：delta 不改变投影（不 push）；不属 v1 的字段不在形状里。

### 2. messages 的形状

- `message/user` → push `{ role: 'user', content: string, seq: number }`。
- `message/assistant` → push `{ role: 'assistant', content: ContentPart[], seq: number }`（content 里含 text/tool-call 块，**不含 result**——与契约一致）。
- 投影的 message 就是事件载荷的投影形态，不发明新包装。
- `seq` = **这条消息来自哪条日志事件**（`message/user` / `message/assistant` / `context/injected` / `session/branch-summary`
  的 `event.seq`；压缩摘要消息取 `compaction/summary` 的 seq）。字段**可选**（SDK 侧手搓投影消息时可缺），
  用途见 `spec/compaction.md` 演进「折叠边界给 seq 区间」：压缩时从被折消息的来源 seq 算区间，
  因此区间是事件的纯函数、老日志重放零迁移。

### 3. toolCalls：从 assistant 消息扫描 + result 补 output

sirius-base 用 `tool/call` 事件建 entry——**daluo 契约没有 tool/call 事件**，tool-call 是 assistant 消息里的块。所以：
- `message/assistant` fold 时，扫描其 content 的 `tool-call` 块 → 为每个 `toolCallId` 建 toolCalls entry `{ toolCallId, toolName, input }`。
- `tool/result` fold 时，`toolCalls.get(e.toolCallId)`，存在则补 `output`（缺失的 toolCallId：报错 or 忽略？见决策 4）。
- 工具执行顺序：assistant 先于 tool/result 到达（契约设计保证）。

### 4. 未知事件 / 异常输入 → fail loud

- `foldEvent` 的 `switch` 在 default 前收窄 `const _exhaustive: never = event`——契约加新事件而 fold 未跟进时，**typecheck 即红**（编译期穷尽检查，零容忍闸门提前拦）；default 分支的 `throw` 是运行时兜底（对类型断言/脏输入仍 fail loud）。区别于 sirius-base 的 default-break 忽略。
- `tool/result` 找不到对应 toolCallId：**throw**（result 先于其 call 到达 = 契约顺序违反，fail loud）。sirius-base 用 `if (t)` 静默跳过，daluo 从严。
- **配对身份与结果唯一同样 fail loud**（2026-11-14，issue #17 / #18）：同一条 assistant 消息里 `toolCallId` 重复 ⇒ throw（`Map.set` 会静默用后一条覆盖前一条，两份 `input` 只剩一份）；某次调用已有 `output` 又来一条 `tool/result` ⇒ throw（无条件覆盖会让第一条结果永久消失，第一条常是失败原因）。写侧（schema / `EventLog.append`）已经拒了这两类，fold 这一层是给**绕开 parse 直接调 `foldSession`/`foldEvent` 的 SDK 调用方**兜底——「静默覆盖」这个后果不该取决于谁喂的事件。
- seq 顺序/连续性**不校验**——由 append 层保证，fold 不重复该职责（compacted 日志有 seq 缺口时不应误报）。

### 5. 增量事件语义

`assistant/delta` 不改变投影（不 push、不改任何状态）。其存在价值在渲染层消费，fold 是「已完成事实」的重放，天然忽略。

### 6. 公共 API

- `foldSession(events: readonly SessionEvent[]): FoldedSession` —— 主入口，全量 reduce。
- `foldEvent(state: FoldedSession, event: SessionEvent): FoldedSession` —— 单事件原地折叠（导出供增量续跑与测试），**但文档标注：调用方负责空态起步**。
- `emptySession(): FoldedSession` —— 空态工厂。
- 测试走 `foldSession` 主入口为主 + 各事件分支。

## Testing Decisions

- **测什么**：fold 的重放行为（确定性、各事件投影、tool 关联、fail-loud），不测内部实现细节。
- **好测试的样子**：①确定性——同一事件数组 fold 两次深比较相等；②从空态开始，空数组 → emptySession；③完整会话序列 fold 得到期望 messages 顺序 + toolCalls；④tool-call 块 + 后续 tool/result → toolCalls entry 带 output；⑤未知 type → throw；⑥result 先于 call → throw；⑦delta 不改变投影（加 delta 前后深比较相等）。
- **在哪测**：`packages/core/test/session/fold.test.ts`。
- **seam 确认**：只测 `foldSession` 主入口 + `emptySession` 的返回；`foldEvent` 经主入口覆盖。

## Out of Scope

- JSONL 存储层 append/load/读文件（另 spec）。
- compaction / snapshot / seq 缺口容忍（后续 spec；fold 已不校验 seq）。
- turn/step/goal/task 等事件与投影字段（契约未含）；subagent/compaction/todo 已随各自模块演进加入投影（见 spec/a3-subagent.md / compaction.md / todo.md）。
- delta 的渲染消费。

## Further Notes

- **模块化节奏（用户原则）**：daluo 的建/改一律一个模块一个模块来，不一次铺整片。本 spec 只投影 v1 5 事件能表达的事实——turn/step/goal/task 等一概不进；compaction/subagent/todo 已随契约演进（spec/compaction.md / a3-subagent.md / todo.md）逐模块长入 fold。后续模块 spec 遵循同样节奏。
- fold 是确定性纯函数——测试里严禁 mock 时间/IO，保证「同输入同输出」由用例直接证明。
- tool 关联的「扫描 assistant 消息建 entry」是本设计与 sirius-base（独立 tool/call 事件）的最大差异点，源自 daluo 契约没有 tool/call 事件。

## 投影期「拒绝应用 + 记录」的第三处：`toolFailures`（issue #67，2026-11-19）

`fold` 对**已落盘事件**永不 throw（`current === foldSession(events)` 是不变式）。发现语义违规时按域
「拒应用 + 记进该域的 failures」——已有 `team.failures` / `asks.failures` / `inbox.failures`；
2026-11-19 补上工具域的 `toolFailures`，首个消费者是孤儿 `tool/intent`
（写侧 `EventLog.append` 已对称拒收，这里兜手工/第三方写进来的坏日志；详见 `spec/event-log.md` 同名演进节）。
