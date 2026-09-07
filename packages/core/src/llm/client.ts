/**
 * LlmClient 非流式 chat.completions（spec/llm-transport.md 决策 2）。
 * 纯网络层：只发请求收响应，不碰 EventLog/step/session。fetch 注入便于测试。
 */
import type { LlmConfig } from './env.ts'

/** LLM 消息（含 tool role——tool 循环用，spec/tool-loop.md）。 */
export type ChatMessage =
  | { role: 'user' | 'system'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: LlmToolCallWire[] }
  | { role: 'tool'; tool_call_id: string; content: string }

/**
 * 请求发送的 tool_calls 协议形态（OpenAI）：function 是嵌套对象。
 * 区别于 LlmToolCall（响应解析的扁平形态，见下）。
 */
export interface LlmToolCallWire {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/** LLM 要求的工具调用（响应解析扁平形态；name/arguments 直接取）。 */
export interface LlmToolCall {
  id: string
  type: 'function'
  name: string
  arguments: string
}

/** tools 请求参数声明（喂 LLM 知它能调什么）。 */
export interface LlmToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface LlmResponse {
  /** 最终正文（无 tool_calls 时）。 */
  content: string
  /** 思维链（deepseek reasoning_content）——transport 返回但不进事件日志（非会话真相）。 */
  reasoning?: string
  /** 非空 = LLM 要求调工具（content 通常为空/结束）。 */
  tool_calls?: LlmToolCall[]
  finishReason: string
  usage?: { promptTokens: number; completionTokens: number }
}

interface RawChatCompletion {
  choices?: {
    finish_reason?: string
    message?: {
      content?: string | null
      reasoning_content?: string | null
      tool_calls?: {
        id?: string
        type?: string
        function?: { name?: string; arguments?: string }
      }[]
    }
  }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

/** 默认请求超时。 */
const DEFAULT_TIMEOUT_MS = 120_000

export class LlmClient {
  /** 构造时的 model（决策点默认用它；可经 complete options 覆盖）。 */
  get model(): string {
    return this.config.model
  }

  constructor(
    private readonly config: LlmConfig,
    private readonly doFetch: typeof fetch = fetch,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  /**
   * options.model 覆盖构造 model；options.tools 传工具声明（tool 循环，spec/tool-loop.md）。
   */
  async complete(
    messages: readonly ChatMessage[],
    options: { model?: string; tools?: readonly LlmToolDef[] } = {},
  ): Promise<LlmResponse> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const url = `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`
      const response = await this.doFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: options.model ?? this.config.model,
          messages,
          stream: false,
          ...(options.tools && options.tools.length > 0 ? { tools: [...options.tools] } : {}),
        }),
        signal: controller.signal,
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`LLM request failed: HTTP ${response.status} ${text.slice(0, 200)}`)
      }
      const raw = (await response.json()) as RawChatCompletion
      const message = raw.choices?.[0]?.message
      // choices 缺失/空 = 上游异常（非正常完成），fail loud——不静默返回空成功（否则上层误当完成）。
      if (!message) {
        throw new Error('LLM response missing choices[0].message')
      }
      const toolCalls = (message.tool_calls ?? [])
        .filter((tc) => tc.id !== undefined && tc.function?.name !== undefined)
        .map((tc) => ({
          id: tc.id!,
          type: 'function' as const,
          name: tc.function!.name!,
          arguments: tc.function?.arguments ?? '',
        }))
      return {
        content: message.content ?? '',
        ...(message.reasoning_content ? { reasoning: message.reasoning_content } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        finishReason: raw.choices?.[0]?.finish_reason ?? '',
        ...(raw.usage
          ? { usage: { promptTokens: raw.usage.prompt_tokens ?? 0, completionTokens: raw.usage.completion_tokens ?? 0 } }
          : {}),
      }
    } finally {
      clearTimeout(timer)
    }
  }
}
