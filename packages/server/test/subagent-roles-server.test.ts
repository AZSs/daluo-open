import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * R9 的服务端接缝（spec/subagent-roles.md）：`DaluoServerOptions.subagentRoles` 必须**真的到得了 runner**。
 *
 * 为什么用「坏声明应 500」当正面证据：角色的解析发生在 runner 的装配期（fail loud），
 * 所以"这条选项有没有被消费"有一个**外部可观测**的判据——坏白名单经 HTTP 打进来会当场报错，
 * 好白名单则跑得通。这比"断言我们传了参数"硬（钉的是被消费的那份数据，不是顺手能拿到的那份）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 起服务(extra: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-roles-srv-'))
  dirs.push(dir)
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false, ...extra })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    聊天: (body: unknown) => fetch(`${base}/chat`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }),
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

describe('R9：`subagentRoles` 经 HTTP 真的到了 runner（服务端接缝）', () => {
  it('★ 好声明跑得通（缺省不声明也不变）', async () => {
    const h = await 起服务({ subagentRoles: [{ name: 'reader', persona: '只读', tools: ['read_file'] }] })
    try {
      const res = await h.聊天({ prompt: 'Reply with exactly: OK' })
      expect(res.status).toBe(200)
      expect(((await res.json()) as { reply: string }).reply).toBe('OK')
    } finally {
      await h.close()
    }
  })

  it('★ 坏声明（白名单里有工具集里没有的名字）⇒ 该轮装配就炸（fail loud 经 HTTP 可见）', async () => {
    const h = await 起服务({ subagentRoles: [{ name: 'reader', persona: '只读', tools: ['read_file', '这个工具不存在'] }] })
    try {
      const res = await h.聊天({ prompt: 'Reply with exactly: OK' })
      expect(res.status, '装配期抛 ⇒ 派发层收成 500（不是静默放过）').toBe(500)
      expect(((await res.json()) as { error: string }).error).toContain('这个工具不存在')
    } finally {
      await h.close()
    }
  })
})
