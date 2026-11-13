import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `/chat` 的厂商自定义请求头（`spec/llm-transport.md` 演进「自定义请求头」）。
 *
 * 真正要钉的不是「字段被接受」，而是**它到了 LLM 请求上、且每轮各带各的**——
 * 网关按调用方归因（phase / 记录 id）只认请求头，头没到 = 所有调用的成本归因塌成一处。
 * 另外两条安全面：保留头（身份/传输层）回 400，且**根本不发请求**（不是发出去再拒）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Handle {
  readonly base: string
  readonly cookie: string
  /** 每次被 LLM 调用时的请求头（按调用顺序）。 */
  readonly 请求头: (RequestInit['headers'] | undefined)[]
  readonly close: () => Promise<void>
}

async function 起服务(): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-llm-headers-'))
  dirs.push(dir)
  const 请求头: (RequestInit['headers'] | undefined)[] = []
  const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    请求头.push(init?.headers)
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://gw.test/v1', apiKey: 'sk-host', model: 'm' }, fetchImpl)
  const server = createDaluoServer({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    请求头,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

async function chat(h: Handle, body: unknown): Promise<Response> {
  return fetch(`${h.base}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify(body),
  })
}

const 头 = (i: number, h: Handle): Record<string, string> => h.请求头[i] as Record<string, string>

describe('/chat 的 llmHeaders', () => {
  it('★ 请求头真的到了 LLM 请求上（不只是被接受），凭证仍是宿主那把', async () => {
    const h = await 起服务()
    try {
      const res = await chat(h, {
        prompt: '只回一个字：好',
        llmHeaders: { 'feature-phase-name': 'bugFix', 'x-record-id': 'rec-42' },
      })
      expect(res.status).toBeLessThan(300)
      await res.text()
      const 实发 = 头(h.请求头.length - 1, h)
      expect(实发['feature-phase-name'], '按 agent 类型的 phase').toBe('bugFix')
      expect(实发['x-record-id'], '按记录的归因 id').toBe('rec-42')
      expect(实发.Authorization, '凭证取自宿主配置，不是请求体').toBe('Bearer sk-host')
    } finally {
      await h.close()
    }
  })

  it('★ 每轮各带各的：两次 /chat 给不同 recordId ⇒ 两轮所有 LLM 请求各自正确（请求级而非进程级）', async () => {
    const h = await 起服务()
    try {
      const 起点 = h.请求头.length
      await (await chat(h, { prompt: 'a', llmHeaders: { 'x-record-id': 'r-1' } })).text()
      const 第一轮 = h.请求头.slice(起点)
      await (await chat(h, { prompt: 'b', llmHeaders: { 'x-record-id': 'r-2' } })).text()
      const 第二轮 = h.请求头.slice(起点 + 第一轮.length)
      // 一轮里可能有不止一次 LLM 调用（自动标题等），**每一跳都必须带本轮的头**——
      // 否则成本归因会在那一跳上塌回「无来源」
      expect(第一轮.length).toBeGreaterThan(0)
      expect(第二轮.length).toBeGreaterThan(0)
      for (const 实发 of 第一轮) expect((实发 as Record<string, string>)['x-record-id']).toBe('r-1')
      for (const 实发 of 第二轮) expect((实发 as Record<string, string>)['x-record-id']).toBe('r-2')
    } finally {
      await h.close()
    }
  })

  it('不给 llmHeaders ⇒ 请求头里没有这些东西（阴性；缺省行为逐字不变）', async () => {
    const h = await 起服务()
    try {
      await (await chat(h, { prompt: 'a' })).text()
      const 实发 = 头(h.请求头.length - 1, h)
      expect(实发['x-record-id']).toBeUndefined()
      expect(Object.keys(实发).map((k) => k.toLowerCase()).sort()).toEqual(['authorization', 'content-type'])
    } finally {
      await h.close()
    }
  })

  it('★ 想覆盖 authorization ⇒ 400，且**一次 LLM 调用都没发生**（拒在入口，不是发出去再说）', async () => {
    const h = await 起服务()
    try {
      const res = await chat(h, { prompt: 'a', llmHeaders: { authorization: 'Bearer attacker' } })
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('authorization')
      expect(h.请求头.length, '没发请求').toBe(0)
    } finally {
      await h.close()
    }
  })

  it('值含换行（header 注入的最小形态）⇒ 400', async () => {
    const h = await 起服务()
    try {
      const res = await chat(h, { prompt: 'a', llmHeaders: { 'x-a': 'v\r\nX-Evil: 1' } })
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('换行')
      expect(h.请求头.length).toBe(0)
    } finally {
      await h.close()
    }
  })

  it('形状不对（数组 / 值非字符串）⇒ 400', async () => {
    const h = await 起服务()
    try {
      expect((await chat(h, { prompt: 'a', llmHeaders: ['x'] })).status).toBe(400)
      expect((await chat(h, { prompt: 'a', llmHeaders: { 'x-a': 1 } })).status).toBe(400)
      expect(h.请求头.length).toBe(0)
    } finally {
      await h.close()
    }
  })
})
