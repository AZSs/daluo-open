import { describe, expect, it, vi } from 'vitest'

import type { ChannelAdapter } from '@daluo/channel'
import { PopoApi } from '../src/popo-api.ts'
import { PopoChannelAdapter } from '../src/channel-adapter.ts'

/** POPO 发送面适配到渠道契约（spec/channel.md，V-05）。 */

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('[AC-4] POPO 发送面适配到渠道契约', () => {
  it('send → PopoApi.sendText：receiver = 会话 id，content = 文本；name = popo', async () => {
    const sendText = vi.fn(async (_input: { receiver: string; content: string }) => undefined)
    const adapter: ChannelAdapter = new PopoChannelAdapter({ sendText })
    expect(adapter.name).toBe('popo')
    await adapter.send({ conversationId: 'user@example.com', text: '你好' })
    expect(sendText).toHaveBeenCalledTimes(1)
    expect(sendText).toHaveBeenCalledWith({ receiver: 'user@example.com', content: '你好' })
  })

  it('真 PopoApi 集成：契约 send 落到 send-msg 请求体的 receiver + message.content', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      calls.push({ url, init })
      if (url.endsWith('/open-apis/robots/v1/token')) return json({ errcode: 0, data: { accessToken: 'tok-1', expiresIn: 7200 } })
      if (url.endsWith('/open-apis/robots/v1/im/send-msg')) return json({ errcode: 0 })
      throw new Error(`未预期的请求：${url}`)
    }) as typeof fetch
    const api = new PopoApi({ appKey: 'ak', appSecret: 'as', apiBaseUrl: 'https://popo.test' }, { fetchImpl, now: () => 1_000 })
    const adapter: ChannelAdapter = new PopoChannelAdapter(api)

    await adapter.send({ conversationId: 'group-42', text: '契约发出的文本' })

    const 发送 = calls.find((c) => c.url.endsWith('/send-msg'))
    expect(发送, '必须真的打 send-msg').toBeDefined()
    const body = JSON.parse(String(发送!.init?.body)) as { receiver: string; message: { content: string } }
    expect(body.receiver, '会话 id 映射到 receiver').toBe('group-42')
    expect(body.message.content, '文本映射到 message.content').toBe('契约发出的文本')
  })
})
