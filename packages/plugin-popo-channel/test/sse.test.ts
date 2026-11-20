import { describe, expect, it, vi } from 'vitest'

import { SseSubscription } from '../src/sse.ts'

/**
 * 会话事件 SSE 客户端（`/events`）：帧是 `id: <seq>\ndata: <单行 JSON>\n\n`，心跳是注释行。
 * 判据：① 分片到达也能按帧切；② 心跳/非 JSON 不炸；③ stop 之后不再投递。
 */

function 假流(): { fetchImpl: typeof fetch; push: (text: string) => void; close: () => void; urls: string[] } {
  const urls: string[] = []
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })
  const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
    urls.push(String(input))
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  return {
    fetchImpl,
    push: (text) => controller?.enqueue(encoder.encode(text)),
    close: () => controller?.close(),
    urls,
  }
}

describe('SSE 订阅', () => {
  it('★ 分片到达：data 帧按空行切；心跳（: ping）忽略；非 JSON 忽略', async () => {
    const events: Record<string, unknown>[] = []
    const 流 = 假流()
    const sub = new SseSubscription({ url: 'http://x/events?session=a.jsonl', fetchImpl: 流.fetchImpl, onEvent: (event) => events.push(event), retryMs: 0 })
    sub.start()
    await vi.waitFor(() => expect(流.urls.length).toBeGreaterThan(0))

    流.push('id: 1\ndata: {"seq":1,"type":"message/')
    流.push('user"}\n\n: ping\n\n')
    流.push('data: 不是JSON\n\ndata: {"seq":2,"type":"ask/requested"}\n\n')
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events[0]).toMatchObject({ seq: 1, type: 'message/user' })
    expect(events[1]).toMatchObject({ seq: 2, type: 'ask/requested' })

    sub.stop()
    流.push('data: {"seq":3,"type":"late"}\n\n')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(events).toHaveLength(2)
  })

  it('断线重连带 since=最后 seq（不重复投递）', async () => {
    const events: Record<string, unknown>[] = []
    const urls: string[] = []
    let call = 0
    const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
      urls.push(String(input))
      call += 1
      if (call === 1) {
        const body = 'data: {"seq":7,"type":"a"}\n\n'
        return new Response(body, { status: 200 })
      }
      return new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 })
    }) as typeof fetch
    const sub = new SseSubscription({ url: 'http://x/events?session=a.jsonl', fetchImpl, onEvent: (event) => events.push(event), retryMs: 0 })
    sub.start()
    await vi.waitFor(() => expect(urls.length).toBeGreaterThanOrEqual(2))
    expect(urls[1]).toContain('since=7')
    expect(events).toHaveLength(1)
    sub.stop()
  })
})
