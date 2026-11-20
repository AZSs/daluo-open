import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `/chat` 的请求级计划模式（`spec/plan-mode.md` 演进·网页入口）：网页空态那个 chip 此前点了没效果
 * （Composer 在 EmptyView 里没接 `onTogglePlan`）。服务端这里钉三态：
 * true = 启动即进（日志里真有 `plan/mode active:true`，`/thread` 投影也认）；false = 显式关；
 * 不给 = 宿主默认（既有行为不动）；非布尔 = 400 且一次 LLM 都没调。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true })
    } catch {
      /* 尽力而为 */
    }
  }))
  dirs.length = 0
})

async function 起服务(): Promise<{
  base: string
  cookie: string
  close: () => Promise<void>
  调用数: () => number
}> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-plan-'))
  dirs.push(dir)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-plan-cfg-'))
  dirs.push(cfg)
  let 次数 = 0
  const fetchMock = async (): Promise<Response> => {
    次数 += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const h = createDaluoServer({
    llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch),
    cwd: dir,
    configHome: cfg,
  })
  await new Promise<void>((resolve) => h.listen(0, '127.0.0.1', resolve))
  const port = (h.address() as AddressInfo).port
  const auth = await fetch(`http://127.0.0.1:${port}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: h.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base: `http://127.0.0.1:${port}`,
    cookie,
    close: async () => { await new Promise<void>((r) => h.close(() => r())) },
    调用数: () => 次数,
  }
}

async function post(h: { base: string; cookie: string }, path: string, body: unknown): Promise<Response> {
  return fetch(`${h.base}${path}`, {
    method: 'POST',
    headers: { cookie: h.cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /chat 的计划模式三态（网页空态 chip 的落点）', () => {
  it('★ planMode:true ⇒ 启动即进计划模式（/thread 投影为 true）；false ⇒ 显式关（false）', async () => {
    const h = await 起服务()
    try {
      const 开 = await post(h, '/chat', { prompt: '解释一下闭包', planMode: true })
      expect(开.status).toBe(200)
      const 开结果 = (await 开.json()) as { logFile: string }
      const 开线 = (await (await fetch(`${h.base}/thread?session=${encodeURIComponent(开结果.logFile)}`, { headers: { cookie: h.cookie } })).json()) as { planMode: boolean }
      expect(开线.planMode).toBe(true)

      const 关 = await post(h, '/chat', { prompt: '解释一下闭包', planMode: false })
      expect(关.status).toBe(200)
      const 关结果 = (await 关.json()) as { logFile: string }
      const 关线 = (await (await fetch(`${h.base}/thread?session=${encodeURIComponent(关结果.logFile)}`, { headers: { cookie: h.cookie } })).json()) as { planMode: boolean }
      expect(关线.planMode).toBe(false)
    } finally {
      await h.close()
    }
  })

  it('非布尔 planMode ⇒ 400，且一次 LLM 都不调（拒在装配前）', async () => {
    const h = await 起服务()
    try {
      const 坏 = await post(h, '/chat', { prompt: 'x', planMode: 'yes' })
      expect(坏.status).toBe(400)
      expect(((await 坏.json()) as { error: string }).error).toContain('planMode')
      expect(h.调用数()).toBe(0)
    } finally {
      await h.close()
    }
  })
})
