# LLM 流式 SSE v1（completeStream）

> 状态：**accepted（已实现，typecheck 0 错 + streaming 7 用例全绿 + 真实流式冒烟通过）**。transport 加流式能力：请求 stream:true，SSE 逐块解析，文字实时出（onDelta 回调），聚合出完整 LlmResponse（含 tool_calls 流式增量）。
> **纯 transport 能力**（用户拍板）——消费方（CLI 逐字渲染 / 未来 TUI）后续接；诚实声明当前无消费方，为将来 UI 铺通道。
> **delta 仅回调不外发**（用户拍板）——不进事件日志（增量是渲染过程态，会话真相仍是非流式最终 assistant 消息，符合增量/事实分离）。
> 手写 SSE 解析（tech-stack：不引 eventsource-parser，自研 fetch + reader）。

## Problem Statement

当前 LlmClient.complete 等完整响应（stream:false，1-2s 延迟后才出文字）。长回复体验差——用户看不到生成过程。需要流式：请求发出后逐 chunk 收，文字边生成边出（onDelta），最终聚合完整内容。

## Solution

`LlmClient.completeStream(messages, options)`：
- 发 stream:true 请求。
- 手写 SSE 解析：fetch body 的 reader 逐块读，按行切，处理 `data:` 行（JSON chunk），忽略 keep-alive/注释。
- 每个 delta（content 增量 / reasoning_content 增量）→ onDelta 回调；同时聚合进最终 content/reasoning。
- 流结束（`data: [DONE]` 或末块 `finish_reason`）→ 返回聚合的完整 LlmResponse。
- **完成标记缺失 ⇒ fail loud**（2026-10-31）：有产出但流干净 EOF、既无 `finish_reason` 也无 `[DONE]` ⇒
  `LlmStreamError`（`stream-error` 族；`spec/llm-transport.md` 的 `G7-33`）。不自动重发、不落 assistant 事件。

### 领域语言

**流式（streaming）**：边生成边传输响应（SSE chunk 序列），区别于一次性完整返回。
**onDelta**：每个内容增量的回调（UI 用它实时渲染）。
_Avoid_: 把 delta 当事件真相（增量是过程态，非会话真相）。

## User Stories

1. 作为核心，我想 completeStream 请求 stream:true 逐块收响应，以便文字实时出。
2. 作为 UI 作者，我想 onDelta 收到每个内容片段，以便逐字渲染。
3. 作为核心，我想流式结束聚合出完整 LlmResponse，以便与 tool 循环/现有逻辑兼容（流式完还要看 tool_calls）。
4. 作为核心，我想 reasoning_content 增量与 content 增量分开回调/聚合，以便 UI 分别处理（思维链 vs 正文）。
5. 作为核心，我想流式后仍能拿到 tool_calls（tool 循环需要），以便流式 assistant 消息也能驱动工具。

## Implementation Decisions

### 1. API

```ts
interface StreamOptions {
  model?: string
  tools?: readonly LlmToolDef[]
  /** 每段 delta 回调：{ kind: 'text'|'reasoning', text }。 */
  onDelta?: (delta: { kind: 'text' | 'reasoning'; text: string }) => void
}

class LlmClient {
  async completeStream(messages: readonly ChatMessage[], options?: StreamOptions): Promise<LlmResponse>
}
```

- 复用现有 complete 的请求构造（URL/header/tools/model）——仅 body 加 `stream: true`。
- onDelta 可选（不给则纯聚合，等完整结果）。
- 返回 LlmResponse（聚合 content/reasoning/tool_calls/finishReason/usage）——与 complete 同形，tool 循环无感切换。

**流式 usage 必须显式要（演进 2026-09-21，G1-26 / D§2.3）**：body 加
`stream_options: { include_usage: true }`。OpenAI 系**只在要了它时**才在末块回 usage；不写这一个字段，
流式路径上 `promptTokens` 就**静默缺失**——而流式是产品主路径（非流式反而正常），于是 token 账、
压缩预算的实测锚点（`spec/compaction.md` 的「来源分级」）与 `tokenEstimator` 自校准全都没有实测源。
**端点不认时可关**：`DALUO_LLM_STREAM_USAGE=0`（有的自建网关对未知字段直接 400）。
**不做「400 就自动不写」的自动降级**——那会让「字段被拒」与「端点坏了」表现为同一种故障；
缺省开（协议内标准字段）、要关就显式关。非流式请求**不带**这个字段（带上有的网关会 400）。

### 2. SSE 解析（手写）

```ts
async function parseSse(response: Response, onChunk: (json: unknown) => void): Promise<void> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    // 按行切，处理完整行
    let idx: number
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line.startsWith('data:')) {
        const data = line.slice(5).trim()
        if (data === '[DONE]') return
        try { onChunk(JSON.parse(data)) } catch { /* 忽略坏行 */ }
      }
      // 其他行（注释/event/id）忽略
    }
  }
}
```

- 逐块 reader 读，按 `\n` 切行，`data:` 前缀的 JSON parse 出 chunk。
- `data: [DONE]` 结束。
- 坏 JSON 行忽略（fail loud 不适用流式——一行坏不应断流）。
- 不引 eventsource-parser。

### 3. chunk → delta 聚合

OpenAI 流式 chunk：
```ts
interface StreamChunk {
  choices?: [{ delta?: { content?: string; reasoning_content?: string }; finish_reason?: string }]
  usage?: {...}
}
```
- `delta.content` → text delta（聚合 content + onDelta {kind:'text'}）
- `delta.reasoning_content` → reasoning delta（聚合 reasoning + onDelta {kind:'reasoning'}）
- finish_reason 记录
- **tool_calls 流式聚合**：stream chunk 里 `delta.tool_calls[]`（OpenAI 流式工具调用）按 `index` 关联聚合——首块带 `id`+`type`+`function.name`+`arguments`，后续块只带 `function.arguments` 增量，按 index 跨 chunk 拼接完整 JSON。流结束聚合出 `LlmResponse.tool_calls`（与非流式 complete 同形，见 spec/tool-loop.md），上层可驱动 tool 循环。若流式无 tool_calls 但 finish_reason='tool_calls'（异常）→ fail loud（防误判）。

### 4. 消费方（诚实声明）

当前无消费方调用 completeStream——CLI 仍是 complete 完整返回。completeStream 为将来 TUI/流式渲染铺通道，独立可测（mock SSE）。**不假装有人用**：spec Out of Scope 明确「CLI 流式渲染待 UI 落地」。

## Testing Decisions

- **测什么**：SSE 解析正确性 + 聚合 + onDelta 回调。
- **好测试的样子**（7 用例）：①mock SSE 多 chunk（content 分片）→ 聚合拼接正确 + onDelta 各片；②reasoning 与 content 分开聚合与回调；③请求体 stream:true；④无 onDelta 纯聚合；⑤坏 JSON 行忽略不崩、正常 chunk 照常聚合；⑥tool_calls 流式聚合（delta.tool_calls 按 index 分片 → arguments 跨块拼成完整 JSON，聚合出 tool_calls）；⑦流式无 tool_calls 但 finish_reason='tool_calls' → fail loud（防误判）。`[DONE]` 结束隐式覆盖于各用例 body。
- **在哪测**：`packages/core/test/llm/streaming.test.ts`（mock fetch 返回 SSE body）。
- **seam 确认**：只测 completeStream 公共接口；fetch 注入 mock SSE。

## Out of Scope

- CLI / TUI 流式渲染（待 UI 落地——当前无消费方，诚实声明）。
- delta 进事件日志（契约 assistant/delta 事件仍不 append——增量是渲染过程态非真相）。

## Further Notes

- **本 spec 是 transport 的纯能力扩展**：completeStream 与 complete 同形返回，tool 循环可无感切换。消费方待 UI。
- 诚实边界：无 onDelta 时 completeStream 等价 complete（聚合返回），可为未来默认流式铺路。

## 演进：Web 端流式（2026-09-16）

**先重申上面那条已决**（本文 §「delta 仅回调不外发」，用户拍板）：**增量不进事件日志**——它是渲染过程态，
会话真相仍是那条 `message/assistant`。本次接入 Web 时，我第一版设计正是「把增量节流后落盘，让页面经
`/events` 收到」，**这与已决冲突，故放弃**。改成另开一条**临时通道**。

### 决策 1：增量走**独立的临时通道** `/live?session=<文件名>`，与 `/events` 分家

- `/events` 是**日志通道**（重放 + 跟随，`id = seq`，断线重连 = 重放）。增量不是日志，不该混进去——
  混进去就破坏了「断线重连 = 重放」这条它赖以成立的性质。
- `/live` 是**进程内广播**：`/chat` 的 `onAssistantDelta` → 按会话广播给订阅者。**可丢**：
  慢消费者队列满就丢帧（丢的只是过程态，最终消息会经 `/events` 到达）——这条是**特性不是妥协**，
  与「增量是过程态」同源。所以这里不需要 `/events` 那套背压/游标机制。
- 订阅需要 cookie（与其它端点同一道信任围栏）；**`session` 走同一道路径门**（用户可控文件名就那几处）。
- 通道结束：run 结束时发一帧 `{"done":true}` 并关闭，页面据此收掉「正在生成」那块。

### 决策 2：页面怎么用（替换语义，不是叠加）

- 打开会话且 `/running` 为真（或自己刚发出一条）时订阅 `/live`；收到的文本**累积在一个「进行中」气泡**里。
- `message/assistant` 一到：**移除**进行中气泡、渲染真实消息（增量是最终文本的前缀，叠加会出现重复）。
- `done` 帧或连接关闭：收掉进行中气泡（若最终消息因故没来，那也只会留下半截前缀——**过程态，可丢**）。

### 决策 3：不清洗、不改判据，只加一条「日志没被弄脏」

本片**不新增事件类型**（`assistant/delta` 仍不 append，维持已决）。判据里专门有一条：
**跑完一轮流式会话后，日志里不得出现 `assistant/delta`**——把「增量不进日志」这条从口头约定变成断言。

### Testing 判据（本片）

1. **两端都能收到**：两个并发订阅者收到同样的增量序列（进程内广播）。
2. **done 帧**：run 结束时收到 `{"done":true}`（页面靠它收尾）。
3. **日志没被弄脏**：跑完一轮后会话日志里**没有** `assistant/delta`（真实断言，不是口头约定）。
4. **门与认证**：越界 session → 400；无 cookie → 401；未知但合法的会话 → 仍可订阅（会话可能还没开跑）。
5. **不阻塞主流程**：没有订阅者时 `/chat` 照常跑完（广播是旁路）。
6. **呈现**：`/ui.js` 真接 `/live`、有进行中气泡、`message/assistant` 到达时**替换**它、`done` 收尾。
7. **变异**：①广播阻塞主流程（无订阅者就不返回）②把增量也 append 进日志（判据 3 必须变红）
   ③页面叠加而不替换（判据 6 变红）④done 帧不发（判据 2 变红）。
8. **活体**：真浏览器里发一条会产出长回答的消息，**在 run 结束前**采样页面，确认正文已在增长；
   run 结束后确认只剩一条最终消息（没有重复气泡）。

## 演进2：思维链（reasoning）也走 `/live`，但**永不落日志**（2026-09-16）

`spec/llm-transport.md` 决策 Q1 早就定了：reasoning 是显示/诊断用的，**不是会话真相**，不为它改
SessionEvent 契约（_Avoid_: 为 reasoning 改契约）。但当时**没有任何呈现面**——判断有了、能力空着，
用户看到的是「模型沉默了 30 秒」。

本片把这条通道打开，同时把那半条决策钉成断言：

- **回调合并成一条**：`RunInput.onAssistantText` → **`onAssistantDelta({kind: 'text'|'reasoning', text})`**
  （载荷自己说是什么；两条并行回调迟早漂移，而传输层本来就是这么分的）。CLI/TUI 只取 `kind: 'text'`——
  思维链混进行输出只会让 stdout 脏掉。
- **帧也分开**：`{delta}` 是正文、`{reasoning}` 是思维链；页面把后者画成弱化的「思考中…」块
  （正文一到就改成「思考过程（已结束）」）。
- **同日二次修订（2026-09-16）**：reasoning **已经落进日志**了（`message/assistant.content` 的
  `{type:'reasoning'}` 分片，见 `spec/llm-transport.md` 演进3）——因为 provider 要求回传，而续跑只能靠日志。
  所以上面这条「刷新就没了/历史里翻不到」**不再成立**：流式那条通道仍在（进行中实时看），
  但历史回合也会画出一个默认收起的「思考过程」块（点开可读）。判据 4 随之翻转：
  现在同时断言「帧到得了订阅者」**和**「日志里**有**思维链」（两个方向都钉住）。

### 判据（补充）

9. **思维链单独成帧且不落日志**（本片判据 4）：`/live` 收到 `{"reasoning":…}`、正文帧照旧；
   会话日志里**没有** reasoning（正文在）。
10. **回调合并**：`runner-stream.test.ts` 断言同一轮的 `kind:'reasoning'` 增量到得了回调、
    落盘 `message/assistant` 里没有它。
11. **页面接线**（判据 15）：进行中气泡建「思考中…」块、正文到达时改状态、气泡收掉时一起清；
    且**历史渲染里不许出现** reasoning 分片（`part.type === 'reasoning'` 不得存在）。
