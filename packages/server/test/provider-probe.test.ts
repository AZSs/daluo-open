import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `POST /provider/test`（接入前探测的**接线**；spec/provider-probe.md，`G7-10`）。
 *
 * `probeProvider` 本身在 core 有单测（`core/test/llm/probe.test.ts`），但那是**拿纯函数喂输入**。
 * 端点这一层另有四件事会错、而纯函数测不到：
 *   ① 探的是**表单里那份** baseUrl/apiKey（不是存着的那条，也不是进程启动时那条）；
 *   ② 探哪个型号的**优先级**（点名 > 提供方声明的 > 清单里第一个启用的）；
 *   ③ 失败要**如实转出**（HTTP 200 + `ok:false` + 人话），不是 500；
 *   ④ 明显不合法的 baseUrl 在打网络之前就 400。
 *
 * 本文件是在**搬 `server.ts` 之前补的**：路由要整块搬进 `provider-routes.ts`，搬之前必须已经有
 * 判据钉住它的可观测行为——否则就是「改了没证据」。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Seen { url: string; authorization: string; body: { model?: string } | undefined }

/**
 * 假上游：按 **host** 分辨「通」与「不通」。
 * `dead.test` 一律 500（用来验失败路径）；别的 host 正常列模型 + 正常出话，并把每次补全**看见什么**记下来。
 */
function fakeUpstream(seen: Seen[]): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input)
    if (url.includes('dead.test')) return new Response('接通失败', { status: 500 })
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'm-one' }, { id: 'm-two' }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }
    const headers = (init?.headers ?? {}) as Record<string, string>
    seen.push({
      url,
      authorization: headers['authorization'] ?? headers['Authorization'] ?? '',
      body: init?.body ? (JSON.parse(String(init.body)) as { model?: string }) : undefined,
    })
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
}

interface Handle { base: string; cookie: string; seen: Seen[]; close: () => Promise<void> }

async function startServer(): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-probe-'))
  dirs.push(dir)
  const seen: Seen[] = []
  // 进程里那条连接故意指向**另一个** host：这样「探的到底是不是表单里那份」才有分辨力
  const llm = new LlmClient({ baseUrl: 'http://proc.test/v1', apiKey: 'k-proc', model: 'm-proc' }, fakeUpstream(seen))
  const server = createDaluoServer({ llm, cwd: dir, guardian: false, configHome: join(dir, 'cfg') })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base, cookie, seen,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

async function probe(h: Handle, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}/provider/test`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('POST /provider/test：接入前探测的接线', () => {
  it('★ 探的是**表单里那份** baseUrl/apiKey/型号，不是存着的也不是进程启动时那条', async () => {
    const h = await startServer()
    try {
      const r = await probe(h, { baseUrl: 'http://probe.test/v1', apiKey: 'k-form', model: 'm-two' })
      expect(r.status).toBe(200)
      expect(r.body['ok'], '两件事都成了才算通（列得出模型 ≠ key 能出话）').toBe(true)
      expect(r.body['modelsOk']).toBe(true)
      expect(r.body['completionOk'], '「这把 key 真能出话」的答案').toBe(true)
      expect(r.body['baseUrl'], '回显探的那条，页面要能核对').toBe('http://probe.test/v1')
      expect(r.body['models'], '列模型走的是表单那份 baseUrl').toEqual(['m-one', 'm-two'])

      // 分辨率：这几条只有「真的把表单的值送出去」才成立
      expect(h.seen, '补全真打了一次且只打一次').toHaveLength(1)
      expect(h.seen[0]!.url, '不是进程启动时那条 `proc.test`').toContain('probe.test')
      expect(h.seen[0]!.url).not.toContain('proc.test')
      expect(h.seen[0]!.authorization, '表单里的 key 真被用上（不是存着的 k-proc）').toBe('Bearer k-form')
      expect(h.seen[0]!.body?.['model'], '点名的型号优先于提供方声明的/清单第一个').toBe('m-two')
    } finally {
      await h.close()
    }
  })

  it('★ 不通要**如实转出**（200 + ok:false + 上游原话），不是 500', async () => {
    const h = await startServer()
    try {
      const r = await probe(h, { baseUrl: 'http://dead.test/v1', apiKey: 'k' })
      expect(r.status, '探测失败是**答案**，不是服务端故障').toBe(200)
      expect(r.body['ok']).toBe(false)
      expect(r.body['modelsOk']).toBe(false)
      const errors = r.body['errors'] as string[]
      expect(Array.isArray(errors) && errors.length > 0, '要有人话，不能只回 ok:false').toBe(true)
      expect(errors.join('\n'), '把上游原话带出来').toContain('接通失败')
    } finally {
      await h.close()
    }
  })

  it('★ 打网络之前先校验：baseUrl 不是 http(s) ⇒ 400 bad-request', async () => {
    const h = await startServer()
    try {
      const r = await probe(h, { baseUrl: 'ftp://probe.test/v1' })
      expect(r.status).toBe(400)
      expect(r.body['code']).toBe('bad-request')
      expect(h.seen, '压根没发出去').toHaveLength(0)
    } finally {
      await h.close()
    }
  })
})
