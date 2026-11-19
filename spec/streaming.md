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
- **tool_calls 流式聚合**：stream chunk 里 `delta.tool_calls[]`（OpenAI 流式工具调用）聚合——首块带 `id`+`type`+`function.name`+`arguments`，后续块只带 `function.arguments` 增量，跨 chunk 拼接完整 JSON。流结束聚合出 `LlmResponse.tool_calls`（与非流式 complete 同形，见 spec/tool-loop.md），上层可驱动 tool 循环。若流式无 tool_calls 但 finish_reason='tool_calls'（异常）→ fail loud（防误判）。
- **谁算「同一次调用」**（2026-11-14，GitHub issue #20）：`id` 是调用身份，`index` 只是上游给的槽号。规则三条——①带 `index` 就进该槽；②不带 `index` 但带 `id` ⇒ 见过的 id 回原槽、新 id 开新槽（**兼容不带 index 的上游**，不再一律落 0 号槽）；③都不带 ⇒ 落「当前槽」（纯 arguments 续片）。`index` 与 `id` 互相矛盾、或同一槽出现两个不同 id ⇒ **fail loud**（不替上游挑一个）；收尾若某槽的 arguments 呈「完整 JSON 值 + 余料」（两个调用被拼在一起）⇒ fail loud，**不把坏参数往下传**。截断前缀（`{"path":`）不算拼接——那是模型/`max_tokens` 的事，归因在下游 `LlmToolArgsError`。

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

> 这一节已迁出（2026-11）：正文见 `streaming-history.md`（同名小节）。

## 演进2：思维链（reasoning）也走 `/live`，但**永不落日志**（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `streaming-history.md`（同名小节）。

## 演进3：tool_calls 的身份是 `id` 不是 `index`（2026-11-14，GitHub issue #20）

> 契约文本见上面 §3 的「谁算「同一次调用」」；事故、矛盾判定与 13 条判据正文见 `streaming-history.md`（同名小节）。

## 演进4：网页入口真的开流式 + `/live` 消费（issue #69，2026-11-19）

**问题**（一条链路四处对不上）：`web/src/api.ts` 的 `sendPrompt` **不发 `stream: true`**；服务端只有
`chat.stream === true` 才注册 `onModelDelta` 往 `/live` 投帧；增量**不落日志**（用户拍板过的既决），
所以 `/events` 永远不会有 `assistant/delta`；而前端恰好在 `/events` 上等这个事件——
`liveText` 是死代码，网页只能「长时间无输出 → 整段出现」。

**做法**（选方案 A，不动「增量不落盘」的既决）：
- `sendPrompt` 的 body 带 `stream: true`（`/chat` 的流式仍由入口选择，其他 API 调用方行为不变）。
- `useThread` 开**两条流**：`/events` 跟日志（落定消息、投影重拉），`/live?session=` 跟过程态增量；
  帧折叠收成纯函数 `web/src/liveFrames.ts` 的 `applyLiveFrame`（页面与判据共用一份）。
  正文只收 `delta`；`reasoning` / `命令` 帧不进正文；`message/assistant` 一到就清空过程态（以投影为准）。
- `done` 帧的 `dropped` 累进 `liveDropped`，`Thread` 在流式气泡下提示「有 N 帧增量丢失——以最终消息为准」。

**边界（如实记）**：`/live` 无游标、断线不补、队列满可丢（dropped 计数即为此）；`/events` 断开只影响
「落定消息的刷新」与重连横幅，不影响 `/live` 增量继续显示（两条 SSE 独立）。命令过程帧仍只给命令面板，
不进助手正文。

**测试**：`web/test/liveFrames.test.ts`（delta 追加 / done 带 dropped / 思维链与命令帧不进正文 / 坏帧不抛）；
`web/test/apiStream.test.ts`（`sendPrompt` body 带 `stream: true`）；服务端 `/live` 契约由
`server/test/live.test.ts` 既有判据覆盖。
