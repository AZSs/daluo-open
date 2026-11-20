import { afterEach, describe, expect, it, vi } from 'vitest'

import { sendPrompt } from '../src/chatSendApi.ts'

/**
 * issue #69：`sendPrompt` 此前**不带 `stream: true`** —— 服务端只有 `chat.stream === true` 才注册
 * `onModelDelta` 并往 `/live` 投帧，于是网页永远拿不到增量（流式在 web 面是死链路）。
 */
const 原始fetch = globalThis.fetch
afterEach(() => {
  vi.stubGlobal('fetch', 原始fetch)
})

describe('sendPrompt 要流式（issue #69）', () => {
  it('★ body 带 stream: true', async () => {
    const 请求体: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      请求体.push(JSON.parse(String(init?.body ?? '{}')))
      return new Response(JSON.stringify({ logFile: 's.jsonl' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    await sendPrompt('你好')
    expect(请求体[0]).toMatchObject({ prompt: '你好', stream: true })
  })
})
