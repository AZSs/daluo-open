import { describe, expect, it } from 'vitest'

import { LlmClient } from '../../src/index.ts'
import { SessionEvent } from '../../src/session/event/schema.ts'
import { foldSession } from '../../src/session/fold.ts'

/**
 * 会话模型事件的契约面（spec/session-model.md 决策 1）：schema 拒空模型、fold 投影最新值、
 * **不进 messages**（它不是对话内容）；以及客户端两个能力（`withModel` 保住注入的 fetch、`listModels` 口径）。
 */

const base = { sessionId: 's-1', ts: '2026-09-16T00:00:00.000Z' }
const created = { ...base, seq: 1, type: 'session/created' as const }
const user = { ...base, seq: 2, type: 'message/user' as const, content: '干点活' }

describe('session/model-changed（spec/session-model.md 决策 1）', () => {
  it('★ schema：合法可解析；**空模型名拒**（改名为空的同款 fail loud）', () => {
    expect(SessionEvent.safeParse({ ...base, seq: 3, type: 'session/model-changed', model: 'm-1' }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...base, seq: 3, type: 'session/model-changed', model: '' }).success).toBe(false)
  })

  it('★ fold：投影为**最新值**，且不进 messages（元数据事件的既有约定）', () => {
    const events = SessionEvent.array().parse([
      created,
      user,
      { ...base, seq: 3, type: 'session/model-changed', model: 'm-1' },
      { ...base, seq: 4, type: 'session/model-changed', model: 'm-2' },
    ])
    const state = foldSession(events)
    expect(state.model).toBe('m-2') // 最新值覆盖
    expect(state.messages).toHaveLength(1) // 只有那条用户消息：切换**不是**消息
    expect(state.messages[0]!.content).toBe('干点活') // user 消息的 content 是字符串（assistant 才是分片数组）
  })

  it('★ 没切过就不该有 model 字段（缺省 = 用配置默认，不是空串）', () => {
    const state = foldSession(SessionEvent.array().parse([created, user]))
    expect(state.model).toBeUndefined()
  })
})

describe('客户端的模型能力（spec/session-model.md 决策 2/4）', () => {
  it('★ withModel 换模型但**保住注入的 fetch**（换模型不能让 mock/宿主载体失效）', async () => {
    const seen: { url: string; model?: string }[] = []
    const impl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as { model?: string }) : undefined
      seen.push({ url: String(input), ...(body?.model === undefined ? {} : { model: body.model }) })
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const client = new LlmClient({ baseUrl: 'https://p.test/v1', apiKey: 'k', model: 'm-1' }, impl)
    expect(client.model).toBe('m-1')
    await client.withModel('m-2').complete([{ role: 'user', content: 'hi' }])
    expect(seen.at(-1)?.model, '换模型后真发出去的请求').toBe('m-2')
    expect(client.model, '原客户端不受影响').toBe('m-1')
  })

  it('★ listModels：解析 OpenAI 形状、排序去重；非 2xx / 坏 JSON **抛**（由端点转成 failure）', async () => {
    const respond = (status: number, body: string) => (async () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
    const client = (impl: typeof fetch) => new LlmClient({ baseUrl: 'https://p.test/v1', apiKey: 'k', model: 'm' }, impl)
    expect(await client(respond(200, JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }, { nope: 1 }] }))).listModels())
      .toEqual(['a', 'b'])
    await expect(client(respond(500, 'bad')).listModels()).rejects.toThrow(/HTTP 500/)
    await expect(client(respond(200, JSON.stringify({ nothing: true }))).listModels()).rejects.toThrow(/data/)
    await expect(client(respond(200, JSON.stringify({ data: [] }))).listModels()).rejects.toThrow(/没有可用/)
  })
})
