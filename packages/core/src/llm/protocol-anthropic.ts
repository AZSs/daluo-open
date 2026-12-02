/**
 * **Anthropic Messages 协议适配**（`X-02`，spec/llm-protocols.md）。
 *
 * **为什么现在做**（重估，推翻 2026-10-14 的「不做」）：当时的理由是「要接的模型大多能从一个
 * OpenAI 兼容面够到，多协议等于给同一件事养两条真相路径」。重估的触发条件写在
 * `spec/llm-transport-history.md` 里：**真出现只能用原生协议才够得到的模型**。现在出现了
 * （只开 `/v1/messages` 的部署），于是按那条触发条件给出的两步走：先量兼容面丢了什么
 * （`spec/llm-protocols.md` 的「量」一节），再决定「加一层协议适配」还是「只补一个字段」——
 * 结论是**加适配，但只加翻译层**（见下）。
 *
 * **本模块的边界（这是「不养两条真相」的落点）**：
 * - 只做**翻译**：请求体形状、响应体形状、流式事件的形状。`LlmResponse` 的唯一真相仍是
 *   `llm/client.ts` 里那个 —— 两条协议**必须**产出同一个形状，否则上层就该看到两边打架。
 * - **不做**：重试、fallback、超时、错误分类、idle watchdog、usage 解析口径 —— 那些留在 `client.ts`，
 *   两条协议**共用一份**（这是上一版「不做」里最成立的那半条，照办）。
 * - 不引 SDK：请求/响应都是普通 JSON，引 SDK 会把「协议」变成「依赖」。
 *
 * 判据：`packages/core/test/llm/protocol-anthropic.test.ts`（纯函数，喂真形状）。
 */
import type { ChatMessage, LlmResponse, LlmToolCall, LlmToolDef, LlmUsage } from './client.ts'
import { createToolCallAcc, finishToolCalls, pushToolCallDeltas } from './stream-tool-calls.ts'

/** Anthropic Messages 的 API 版本头（改它 = 改契约，故写成常量而不是散在字符串里）。 */
export const ANTHROPIC_VERSION = '2023-06-01'

/**
 * `max_tokens` 在 Anthropic 是**必填**（OpenAI 侧是可选的）。
 *
 * 缺省 **4096**，且**夹在已知窗口内**（见 `anthropicMaxTokens`）：小于它容易把长回复截断
 * （截断是「静默变短」，最坏的一类失败），大于模型能产出的量则会**开箱 400**——
 * 而那个 400 既不命中溢出分类也不会触发压缩，直接打穿「指过去就能跑」。
 */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 4096

/**
 * 算出这次请求的 `max_tokens`（**纯函数**）：调用级 / 配置面显式值优先，否则取缺省，
 * 但**一律夹进已知窗口**（`contextWindowTokens`，知道才夹）。
 *
 * 为什么要夹（第二轮审查 P1）：缺省写死 8192 时，对「最大输出 < 8192」或小上下文模型是**开箱 400**，
 * 而那一步在打穿用户故事的同时**不产生任何可诊断信号**（不命中溢出 ⇒ 不压缩、不重试）。
 * 夹紧之后最坏是「回复短了些」，那是可接受的一档。
 */
export function anthropicMaxTokens(input: {
  /** 调用级 / 配置面的显式值。 */
  wanted?: number
  /** 已知的窗口（`DALUO_LLM_CONTEXT_WINDOW_TOKENS`）。不知道就不夹。 */
  contextWindowTokens?: number
}): number {
  const 目标 = input.wanted ?? ANTHROPIC_DEFAULT_MAX_TOKENS
  // 留一成给提示词：窗口是**输入+输出**的总量，`max_tokens` 只占输出那一半。
  const 上限 = input.contextWindowTokens === undefined
    ? undefined
    : Math.max(1, Math.floor(input.contextWindowTokens * 0.1))
  return 上限 === undefined ? 目标 : Math.min(目标, 上限)
}

/** Anthropic 的内容块（请求侧我们只用到 text / image / tool_use / tool_result）。 */
type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } | { type: 'url'; url: string } }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string }

interface AnthropicMessage {
  role: 'user' | 'assistant'
  content: AnthropicBlock[] | string
}

export interface AnthropicRequest {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

/**
 * 把 `data:` URI 拆成 Anthropic 的 `image` 源；不是 data URI 就按 `url` 源给（Anthropic 也收 url 源）。
 *
 * 为什么不用「一律转 base64」：那要把图片整个读进内存再编码，而 url 源是**上游去取**——
 * 我们能少搬一次字节。代价是 url 源要上游能访问到（本仓的图多来自本地 artifact，见下）。
 */
function imageBlock(url: string): AnthropicBlock {
  const m = /^data:([^;,]+);base64,(.*)$/su.exec(url)
  if (m === null) return { type: 'image', source: { type: 'url', url } }
  return { type: 'image', source: { type: 'base64', media_type: m[1]!, data: m[2]! } }
}

/**
 * OpenAI 形状的消息 → Anthropic 的两份（顶层 `system` + 轮次数组）。
 *
 * 三处**形状差异**必须在这里抹平（否则上游 400）：
 * 1. `system` 不在 `messages` 里，而是顶层 `system` 字段（多条 system 用空行拼成一条）；
 * 2. 工具的调用与结果都是**内容块**（`tool_use` / `tool_result`），不是 `tool_calls` / `tool` 角色；
 * 3. `tool_result` 块必须挂在 **user** 轮上（Anthropic 没有 tool 角色）。
 *
 * **连续同角色的轮次要合并**：Anthropic 要求 user/assistant 交替；本仓的 tool 结果会连着出现好几条
 * （一批工具调用）、历史里也可能出现连续 user —— 合并成一轮的多个块，语义不变。
 */
export function toAnthropicMessages(messages: readonly ChatMessage[]): {
  system: string | undefined
  messages: AnthropicMessage[]
} {
  const 系统: string[] = []
  const 出: AnthropicMessage[] = []
  const 追加 = (role: 'user' | 'assistant', block: AnthropicBlock): void => {
    const 末 = 出[出.length - 1]
    if (末 !== undefined && 末.role === role) {
      if (Array.isArray(末.content)) 末.content.push(block)
      else 末.content = [{ type: 'text', text: 末.content }, block]
      return
    }
    出.push({ role, content: [block] })
  }
  for (const m of messages) {
    if (m.role === 'system') {
      系统.push(m.content)
      continue
    }
    if (m.role === 'user') {
      if (typeof m.content === 'string') {
        追加('user', { type: 'text', text: m.content })
      } else {
        for (const p of m.content) {
          /**
           * **空 text 块要丢掉**（第二轮审查 P1，与下面 assistant 侧对称）：用户只发图、或 prompt 为空时，
           * `to-llm` 仍会产出 `{type:'text', text:''}` 再跟图 —— OpenAI 面容忍它，Anthropic 不一定。
           * 丢空块不改变语义（空字符串没有任何信息），但能避开一次上游 400。
           */
          if (p.type === 'text' && p.text === '') continue
          追加('user', p.type === 'text' ? { type: 'text', text: p.text } : imageBlock(p.image_url.url))
        }
      }
      continue
    }
    if (m.role === 'assistant') {
      if (m.content !== null && m.content !== '') 追加('assistant', { type: 'text', text: m.content })
      for (const tc of m.tool_calls ?? []) {
        let input: unknown = {}
        try {
          input = tc.function.arguments === '' ? {} : JSON.parse(tc.function.arguments)
        } catch {
          // 参数不是 JSON（历史上真出现过：模型给了半截 JSON）⇒ 原样塞进一个字符串字段，
          // 让上游看到「这是模型给的原文」而不是我们伪造的结构。
          input = { __raw: tc.function.arguments }
        }
        追加('assistant', { type: 'tool_use', id: tc.id, name: tc.function.name, input })
      }
      continue
    }
    // tool 结果：**必须**是 user 轮上的 tool_result 块
    追加('user', { type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content })
  }
  /**
   * **首条必须是 user**（Anthropic 的硬要求，不是我们挑的）：本仓的压缩投影**以助手摘要开头**
   * （`session/fold.ts` 的 `summaryMessage` 是 `role:'assistant'`）——直接发会被 400，
   * 而压缩是核心路径，不能让它一开就挂。
   *
   * 处置：在**最前面补一个极小的 user 轮**（`(继续)`）当「对话的开口」。为什么不 fail loud：
   * 那会让 anthropic 协议在**任何压缩过的会话**里不可用（比多一句中性开场白坏得多）；
   * 为什么不把摘要改成 user 轮：那会改掉压缩投影的语义（摘要是**助手说的话**，别处也在用）。
   */
  if (出.length > 0 && 出[0]!.role === 'assistant') {
    出.unshift({ role: 'user', content: [{ type: 'text', text: '(继续)' }] })
  }
  return { system: 系统.length === 0 ? undefined : 系统.join('\n\n'), messages: 出 }
}

/** 工具的声明形状：`input_schema`（Anthropic）vs `parameters`（OpenAI）。 */
export function toAnthropicTools(tools: readonly LlmToolDef[] | undefined): Record<string, unknown>[] | undefined {
  if (tools === undefined || tools.length === 0) return undefined
  return tools.map((t) => ({
    name: t.function.name,
    ...(t.function.description === undefined ? {} : { description: t.function.description }),
    input_schema: t.function.parameters,
  }))
}

/**
 * 组装一次 Anthropic 请求（**纯函数**：判据直接喂它看形状）。
 *
 * 只写**设过的键**（与 OpenAI 侧同一条纪律）：`temperature: 0` 有意义，不能被真值判断吞掉。
 */
export function anthropicRequest(input: {
  baseUrl: string
  apiKey: string
  model: string
  messages: readonly ChatMessage[]
  tools?: readonly LlmToolDef[]
  stream: boolean
  /** 显式的 `max_tokens`；不给就取缺省，并夹进 `contextWindowTokens`（见 `anthropicMaxTokens`）。 */
  maxTokens?: number
  /** 已知窗口：用来夹 `max_tokens`（不知道就不夹）。 */
  contextWindowTokens?: number
  temperature?: number
  /** 工具选择（`spec/tool-registry.md` 的「结构性禁工具」用它）。 */
  toolChoice?: 'none' | 'auto' | 'required'
  extraHeaders?: Readonly<Record<string, string>>
}): AnthropicRequest {
  const { system, messages } = toAnthropicMessages(input.messages)
  const tools = toAnthropicTools(input.tools)
  return {
    url: `${input.baseUrl.replace(/\/+$/u, '')}/messages`,
    headers: {
      ...input.extraHeaders,
      'Content-Type': 'application/json',
      // Anthropic 用自己的头，不是 `Bearer`（写错就是 401，且报错文案不会告诉你「用错了头」）。
      // 无密钥（本机回环端点）⇒ 键不出现，不发空的 x-api-key（`V-03`；翻译逻辑不变）。
      ...(input.apiKey !== '' ? { 'x-api-key': input.apiKey } : {}),
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: {
      model: input.model,
      // **必填**：不传就 400（这是与 OpenAI 面最容易被忽略的一处形状差异）
      max_tokens: anthropicMaxTokens({
        ...(input.maxTokens === undefined ? {} : { wanted: input.maxTokens }),
        ...(input.contextWindowTokens === undefined ? {} : { contextWindowTokens: input.contextWindowTokens }),
      }),
      ...(system === undefined ? {} : { system }),
      messages,
      ...(tools === undefined ? {} : { tools }),
      /**
       * **`tool_choice` 的翻译**（第一轮审查 P1）：本仓有一处**结构性禁工具**（压缩摘要那次调用，
       * `toolChoice:'none'`）。不翻译它 ⇒ anthropic 下那次调用仍能调工具 ⇒ 「禁」变成「许」，
       * 而这是**语义反转**，比不生效更坏。
       * `required → {type:'any'}`：Anthropic 的「必须调一个」叫 `any`（不是 `required`）。
       */
      ...(input.toolChoice === 'none' ? { tool_choice: { type: 'none' } }
        : input.toolChoice === 'auto' ? { tool_choice: { type: 'auto' } }
          : input.toolChoice === 'required' ? { tool_choice: { type: 'any' } }
            : {}),
      stream: input.stream,
      ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
    },
  }
}

/** Anthropic 的 usage → 本仓命名。**缺省项不写**（不伪造 0，与 `parseUsage` 同纪律）。 */
export function parseAnthropicUsage(raw: unknown): LlmUsage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const u = raw as { input_tokens?: unknown; output_tokens?: unknown; cache_read_input_tokens?: unknown; output_tokens_details?: { thinking_tokens?: unknown } }
  const 数 = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const 入 = 数(u.input_tokens)
  const 出 = 数(u.output_tokens)
  if (入 === undefined && 出 === undefined) return undefined
  const 缓存 = 数(u.cache_read_input_tokens)
  const 思考 = 数(u.output_tokens_details?.thinking_tokens)
  return {
    promptTokens: 入 ?? 0,
    completionTokens: 出 ?? 0,
    ...(缓存 === undefined ? {} : { cachedTokens: 缓存 }),
    ...(思考 === undefined ? {} : { reasoningTokens: 思考 }),
  }
}

/** Anthropic 的 `stop_reason` → 本仓 `finishReason`（两个名字必须分开：上层按 OpenAI 的值判 `tool_calls`）。 */
export function finishReasonOf(stopReason: unknown): string {
  if (stopReason === 'tool_use') return 'tool_calls'
  if (stopReason === 'end_turn') return 'stop'
  if (stopReason === 'max_tokens') return 'length'
  return typeof stopReason === 'string' ? stopReason : ''
}

interface AnthropicContentBlock {
  type?: string
  text?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
}

/** 解析一次非流式响应（**纯函数**）。形状不对 ⇒ 抛（与 OpenAI 侧「缺 choices 就抛」同纪律）。 */
export function parseAnthropicResponse(raw: unknown): LlmResponse {
  if (typeof raw !== 'object' || raw === null) throw new Error('Anthropic 响应不是对象')
  const r = raw as { content?: unknown; stop_reason?: unknown; usage?: unknown; type?: string; error?: { message?: string } }
  // 200 里塞错误（与 OpenAI 面同一种事故形态，处置也一致：fail loud，不静默空回复）
  if (r.error !== undefined) throw new Error(`Anthropic 响应里带错误：${r.error.message ?? JSON.stringify(r.error)}`)
  if (!Array.isArray(r.content)) {
    throw new Error(`Anthropic 响应缺 content 数组（type=${String(r.type)}）`)
  }
  let content = ''
  const toolCalls: LlmToolCall[] = []
  for (const b of r.content as AnthropicContentBlock[]) {
    if (b.type === 'text' && typeof b.text === 'string') {
      content += b.text
      continue
    }
    if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
      toolCalls.push({ id: b.id, type: 'function', name: b.name, arguments: JSON.stringify(b.input ?? {}) })
    }
    // 其它块（thinking 等）：本版不收——本仓的思维链只有 `reasoning_content` 一个来源，
    // 收进来就得决定「进不进日志」，那是另一条判断（见 spec/llm-protocols.md 的「不做」）。
  }
  const usage = parseAnthropicUsage(r.usage)
  return {
    content,
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    finishReason: finishReasonOf(r.stop_reason),
    ...(usage === undefined ? {} : { usage }),
  }
}

/** 流式累加器的一次产出（`client.ts` 只按它更新自己那份聚合）。 */
export interface AnthropicStreamEvent {
  text?: string
  toolCallDelta?: { index: number; id?: string; name?: string; argumentsDelta?: string }
  finishReason?: string
  usage?: LlmUsage
  /** `message_stop`：Anthropic 的完成标记（对应 OpenAI 的 `[DONE]`）。 */
  done?: boolean
  /** 流内错误（`type: 'error'`）：必须抛，不能静默空回复。 */
  error?: { message: string; code?: string }
}

/**
 * **流式事件翻译**（`X-02`）：Anthropic 的 SSE 事件 → 本仓的增量形状。
 *
 * 与 OpenAI 侧的差异（都在这里吸收，`client.ts` 不用知道）：
 * - tool_use 的入参是 **`input_json_delta` 的字符串片段**（OpenAI 是 `function.arguments` 片段）
 *   ⇒ 拼起来仍是一段 JSON 字符串，`arguments` 的对外形状不变；
 * - `message_delta` 才带 `stop_reason` 与**输出** token（`message_start` 带输入 token）⇒ usage 要**两处合**；
 * - 完成标记是 `message_stop`（不是 `[DONE]`）。
 */
export function createAnthropicStreamReader(): {
  吃: (raw: unknown) => AnthropicStreamEvent
  /** 收尾：把累加结果拼成与 `complete()` 同形的响应。 */
  结果: () => LlmResponse
  见到完成标记: () => boolean
} {
  let content = ''
  let 入token: number | undefined
  let 出token: number | undefined
  let 缓存token: number | undefined
  let 思考token: number | undefined
  let finishReason = ''
  let done = false
  const acc = createToolCallAcc()

  const 吃 = (raw: unknown): AnthropicStreamEvent => {
    if (typeof raw !== 'object' || raw === null) return {}
    const e = raw as {
      type?: string
      index?: number
      message?: { usage?: unknown }
      usage?: unknown
      delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: unknown }
      content_block?: AnthropicContentBlock
      error?: { message?: string; type?: string }
    }
    if (e.type === 'error') {
      return { error: { message: e.error?.message ?? '未知流内错误', ...(e.error?.type === undefined ? {} : { code: e.error.type }) } }
    }
    if (e.type === 'message_start') {
      const u = parseAnthropicUsage(e.message?.usage)
      if (u !== undefined) {
        入token = u.promptTokens
        if (u.cachedTokens !== undefined) 缓存token = u.cachedTokens
      }
      return {}
    }
    if (e.type === 'content_block_start' && typeof e.index === 'number' && e.content_block?.type === 'tool_use') {
      const id = typeof e.content_block.id === 'string' ? e.content_block.id : ''
      const name = typeof e.content_block.name === 'string' ? e.content_block.name : ''
      // 首块就要把 id/name 交给聚合器（否则后面的参数片段没处挂）。
      // **读头自己的累加器也要喂**：`结果()` 与 `client.ts` 那份聚合是两条独立路径，
      // 只喂外部会让本模块的 `结果()` 永远没有 tool_calls（判据当场照出来）。
      const d = { index: e.index, id, name }
      pushAnthropicToolCallDelta(acc, d)
      return { toolCallDelta: d }
    }
    if (e.type === 'content_block_delta' && e.delta !== undefined) {
      if (e.delta.type === 'text_delta' && typeof e.delta.text === 'string') {
        content += e.delta.text
        return { text: e.delta.text }
      }
      if (e.delta.type === 'input_json_delta' && typeof e.delta.partial_json === 'string' && typeof e.index === 'number') {
        const d = { index: e.index, argumentsDelta: e.delta.partial_json }
        pushAnthropicToolCallDelta(acc, d)
        return { toolCallDelta: d }
      }
      return {}
    }
    if (e.type === 'message_delta') {
      if (e.delta?.stop_reason !== undefined) {
        finishReason = finishReasonOf(e.delta.stop_reason)
        done = true
      }
      const u = parseAnthropicUsage(e.usage)
      if (u !== undefined) {
        出token = u.completionTokens
        if (u.reasoningTokens !== undefined) 思考token = u.reasoningTokens
      }
      return {
        ...(finishReason === '' ? {} : { finishReason }),
        ...(u === undefined ? {} : { usage: 合计usage() }),
      }
    }
    if (e.type === 'message_stop') {
      done = true
      return { done: true }
    }
    return {}
  }

  const 合计usage = (): LlmUsage | undefined => {
    if (入token === undefined && 出token === undefined) return undefined
    return {
      promptTokens: 入token ?? 0,
      completionTokens: 出token ?? 0,
      ...(缓存token === undefined ? {} : { cachedTokens: 缓存token }),
      ...(思考token === undefined ? {} : { reasoningTokens: 思考token }),
    }
  }

  return {
    吃,
    结果: () => {
      // 聚合器给的是扁平形态（`{id,name,arguments}`），对外契约要 `type:'function'`（与 OpenAI 侧同形）
      const toolCalls: LlmToolCall[] = finishToolCalls(acc).map((c) => ({ ...c, type: 'function' as const }))
      const usage = 合计usage()
      return {
        content,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        finishReason,
        ...(usage === undefined ? {} : { usage }),
      }
    },
    见到完成标记: () => done,
  }
}

/** 把一个 `toolCallDelta` 喂进聚合器（`client.ts` 流式那边一行调它，与 OpenAI 侧同一个聚合器）。 */
export function pushAnthropicToolCallDelta(
  acc: ReturnType<typeof createToolCallAcc>,
  d: AnthropicStreamEvent['toolCallDelta'],
): void {
  if (d === undefined) return
  pushToolCallDeltas(acc, [
    {
      index: d.index,
      ...(d.id === undefined ? {} : { id: d.id }),
      ...(d.name === undefined ? {} : { function: { name: d.name } }),
      ...(d.argumentsDelta === undefined ? {} : { function: { arguments: d.argumentsDelta } }),
    },
  ])
}
