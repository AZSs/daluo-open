/**
 * LlmClient 非流式 chat.completions（spec/llm-transport.md 决策 2）。
 * 纯网络层：只发请求收响应，不碰 EventLog/step/session。fetch 注入便于测试。
 */
import type { LlmConfig } from './env.ts'

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

export interface LlmResponse {
  /** 最终正文。 */
  content: string
  /** 思维链（deepseek reasoning_content）——transport 返回但不进事件日志（非会话真相）。 */
  reasoning?: string
  finishReason: string
  usage?: { promptTokens: number; completionTokens: number }
}

interface RawChatCompletion {
  choices?: {
    finish_reason?: string
    message?: { content?: string | null; reasoning_content?: string | null }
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

  /** options.model 可覆盖构造时的 model（决策点 before/request 改 model 用，如 A/B、降级）。 */
  async complete(
    messages: readonly ChatMessage[],
    options: { model?: string } = {},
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
        body: JSON.stringify({ model: options.model ?? this.config.model, messages, stream: false }),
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
      return {
        content: message.content ?? '',
        ...(message.reasoning_content ? { reasoning: message.reasoning_content } : {}),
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
