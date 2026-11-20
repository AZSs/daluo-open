/**
 * 会话事件 SSE 客户端（`GET /events?session=<文件>`）——切片 3 的审批转发靠它。
 *
 * 为什么需要它：大罗的 `/chat` 是**阻塞到回合结束**的；回合中途的 `ask/requested` 只能从事件流里看到。
 * 桥在等 `/chat` 返回的同时订阅事件流，把审批推到 POPO、把答案经 `/answer` 送回去，回合才会继续。
 *
 * 协议细节（`packages/server/src/events-routes.ts` + `events.ts`）：
 * - 帧：`id: <seq>\ndata: <单行 JSON>\n\n`；心跳是注释行 `: ping\n\n`（忽略）；
 * - 断线重连续发：浏览器带 `Last-Event-ID`；本客户端用 `since=<最后 seq>`（两者同义）。
 *
 * 实现边界：只解析 `data:`（id 只用来续订），非 JSON 的 data 忽略并记一行日志，不抛。
 */
import { 安全日志, type PopoLogger } from './logger.ts'

export interface SseOptions {
  url: string
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
  onEvent: (event: Record<string, unknown>) => void
  onError?: (error: Error) => void
  logger?: PopoLogger
  /** 断线后的重试间隔（毫秒；判据注入 0）。 */
  retryMs?: number
}

/** 一次订阅（`start()` 后后台跑；`stop()` 幂等）。 */
export class SseSubscription {
  private readonly options: SseOptions
  private readonly fetchImpl: typeof fetch
  private controller: AbortController | null = null
  private stopped = false
  private lastSeq = 0

  constructor(options: SseOptions) {
    this.options = options
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  start(): void {
    if (this.controller !== null) return
    void this.loop()
  }

  stop(): void {
    this.stopped = true
    this.controller?.abort()
    this.controller = null
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const controller = new AbortController()
      this.controller = controller
      try {
        await this.connectOnce(controller.signal)
      } catch (error) {
        if (this.stopped) return
        this.options.onError?.(error instanceof Error ? error : new Error(String(error)))
      } finally {
        if (this.controller === controller) this.controller = null
      }
      if (this.stopped) return
      const delay = this.options.retryMs ?? 1_000
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay))
    }
  }

  private async connectOnce(signal: AbortSignal): Promise<void> {
    const url = this.lastSeq > 0 ? `${this.options.url}${this.options.url.includes('?') ? '&' : '?'}since=${String(this.lastSeq)}` : this.options.url
    const response = await this.fetchImpl(url, {
      headers: { accept: 'text/event-stream', ...(this.options.headers ?? {}) },
      signal,
    })
    if (!response.ok || response.body === null) {
      throw new Error(`事件流打不开（HTTP ${String(response.status)}）`)
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let data: string[] = []
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        for (;;) {
          const newline = buffer.indexOf('\n')
          if (newline < 0) break
          const line = buffer.slice(0, newline).replace(/\r$/, '')
          buffer = buffer.slice(newline + 1)
          if (line === '') {
            this.dispatch(data.join('\n'))
            data = []
            continue
          }
          if (line.startsWith(':')) continue // 心跳/注释
          if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
          // id:/event:/retry: 不需要：续订用 since=最后 seq，frame 里的 seq 我们自己扣
        }
      }
    } finally {
      try {
        await reader.cancel()
      } catch {
        // 已经关了
      }
    }
  }

  private dispatch(text: string): void {
    if (this.stopped || text === '') return // stop 之后不再投递（在途分片也一样）
    let event: unknown
    try {
      event = JSON.parse(text)
    } catch {
      安全日志(this.options.logger, 'debug', '事件流里出现非 JSON 的 data 帧，已忽略')
      return
    }
    if (typeof event !== 'object' || event === null) return
    const record = event as Record<string, unknown>
    if (typeof record.seq === 'number' && record.seq > this.lastSeq) this.lastSeq = record.seq
    this.options.onEvent(record)
  }
}
