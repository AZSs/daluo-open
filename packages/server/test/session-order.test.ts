import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { EventLog, sessionsDirOf } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话列表的手工顺序（`spec/web-ui.md` 决策 23）：`GET/POST /sessions/order`。
 *
 * 两条要钉住的性质：①排过的按用户给的次序、**没排过的按 mtime 跟在后面**（不能把没排过的挤没）；
 * ②顺序**落在设置里**（跨浏览器同一份，重启也在）——它是偏好，不是浏览器本地状态。
 */

const dirs: string[] = []
const savedEnv = new Map<string, string | undefined>()
afterEach(async () => {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  savedEnv.clear()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-order-'))
  dirs.push(dir)
  return dir
}

/** HOME 隔离：顺序存在 `<HOME>/.config/daluo/settings.json`，绝不能碰用户真实的那个。 */
async function isolateHome(): Promise<string> {
  const home = await tempDir()
  savedEnv.set('HOME', process.env.HOME)
  savedEnv.set('USERPROFILE', process.env.USERPROFILE)
  process.env.HOME = home
  process.env.USERPROFILE = home
  await assertIsolatedHome(home)
  return home
}

/**
 * 断言隔离**真的生效**（不是「我以为隔离了」）。两条讲究：
 * ① 比的是产品真正读的那个 API——`os.homedir()`（Windows 上它读 **USERPROFILE** 而不是 HOME）。
 *    拿 `process.env.HOME` 比只是把刚赋的值再读一遍 ⇒ 恒为真，什么也抓不到（2026-09-20 之前就是这样）；
 * ② 两侧都过 `realpath()`：macOS 上 `/var` 被解成 `/private/var`，只解一边会得到**恒假的假红**
 *    （同日另一处守卫正是这么在 macOS 上卡死了 12 条判据）。
 */
async function assertIsolatedHome(期望: string): Promise<void> {
  const 实到 = await realpath(homedir()).catch(() => homedir())
  const 应到 = await realpath(期望).catch(() => 期望)
  if (实到 !== 应到) throw new Error(`HOME 未隔离：homedir()=${实到}，期望 ${应到}（否则会写到真实配置）`)
}

async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

async function seed(cwd: string, name: string, delayMs: number): Promise<void> {
  const log = await EventLog.create(join(sessionsDirOf(cwd), name))
  await log.append({ sessionId: name, seq: 1, ts: new Date().toISOString(), type: 'session/created' } as never)
  await log.append({ sessionId: name, seq: 2, ts: new Date().toISOString(), type: 'message/user', content: `来自 ${name}` } as never)
  // mtime 就是"最近活动"的排序依据：睡一小会儿让它可区分
  await new Promise((r) => setTimeout(r, delayMs))
}

const getOrder = async (h: { base: string; cookie: string }): Promise<string[]> =>
  ((await (await fetch(`${h.base}/sessions/order`, { headers: { cookie: h.cookie } })).json()) as { order: string[] }).order

const names = async (h: { base: string; cookie: string }): Promise<string[]> =>
  ((await (await fetch(`${h.base}/sessions`, { headers: { cookie: h.cookie } })).json()) as { sessions: Array<{ name: string }> }).sessions.map((s) => s.name)

describe('会话列表的手工顺序', () => {
  it('★ 排过的按用户次序；**没排过的按 mtime 跟在后面**（不能把没排过的挤没）', async () => {
    await isolateHome()
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    await seed(root, 'a.jsonl', 12)
    await seed(root, 'b.jsonl', 12)
    await seed(root, 'c.jsonl', 0)
    const h = await startServer(root)
    try {
      // 初始（没排过）：最近活动在前 ⇒ c, b, a
      expect(await names(h)).toEqual(['c.jsonl', 'b.jsonl', 'a.jsonl'])
      expect(await getOrder(h)).toEqual([])

      const put = (list: string[]) =>
        fetch(`${h.base}/sessions/order`, { method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ names: list }) })
      expect((await put(['a.jsonl', 'b.jsonl'])).status).toBe(200)
      // 排过的两个按给的次序在前，c 没排过 ⇒ 按 mtime 跟在后面
      expect(await names(h), '排过在前、没排过在后').toEqual(['a.jsonl', 'b.jsonl', 'c.jsonl'])
      expect(await getOrder(h)).toEqual(['a.jsonl', 'b.jsonl'])

      // 表里有会话被删了 ⇒ 排序时命不中即忽略，**不报错也不清表**
      await put(['a.jsonl', 'ghost.jsonl', 'b.jsonl'])
      expect(await names(h)).toEqual(['a.jsonl', 'b.jsonl', 'c.jsonl'])
      expect(await getOrder(h)).toEqual(['a.jsonl', 'ghost.jsonl', 'b.jsonl'])

      // 形状不对 → 400（不静默清空用户排好的顺序）
      expect((await fetch(`${h.base}/sessions/order`, { method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ names: 'nope' }) })).status).toBe(400)
      expect((await fetch(`${h.base}/sessions/order`, { method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ names: [''] }) })).status).toBe(400)
      expect((await fetch(`${h.base}/sessions/order`, { method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: 'x' })).status).toBe(400)
      expect((await fetch(`${h.base}/sessions/order`)).status).toBe(401)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 缺省排序键 = **创建时间**（活跃不让列表跳）—— `G3-23`：列表不再随会话上下跳动', async () => {
    await isolateHome()
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    // 创建序：a → b → c（`seed` 里的 sleep 保证 mtime 也可区分）
    await seed(root, 'a.jsonl', 12)
    await seed(root, 'b.jsonl', 12)
    await seed(root, 'c.jsonl', 0)
    // ★ 把**最早创建**的 a 再写一笔：它的活跃时间成为最新——按「最近活动」排它会跳最前，
    // 按「创建时间」排它该**留在最后**（这正是上游那条「列表不再随会话活跃上下跳动」）。
    const log = await EventLog.restore(join(sessionsDirOf(root), 'a.jsonl'))
    await log.append({ sessionId: 'a.jsonl', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'message/user', content: '再看一眼' } as never)

    const h = await startServer(root)
    try {
      expect(await names(h), '按创建时间倒序：c 最新建、a 最老 ⇒ c,b,a（a 刚活跃过也不上去）')
        .toEqual(['c.jsonl', 'b.jsonl', 'a.jsonl'])
      const rows = ((await (await fetch(`${h.base}/sessions`, { headers: { cookie: h.cookie } })).json()) as {
        sessions: Array<{ name: string; createdAtMs: number; lastActiveMs: number }>
      }).sessions
      const 一 = (n: string) => rows.find((r) => r.name === n)!
      expect(一('a.jsonl').createdAtMs, '创建时间进得了行（且 a 的活跃时间确实最新）').toBeLessThan(一('c.jsonl').createdAtMs)
      expect(一('a.jsonl').lastActiveMs, '活跃时间仍如实给（只是不再当排序键）').toBeGreaterThan(一('c.jsonl').lastActiveMs)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 顺序落在**设置文件**里（跨浏览器同一份、重启也在）', async () => {
    const home = await isolateHome()
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    await seed(root, 'x.jsonl', 0)
    const h = await startServer(root)
    try {
      await fetch(`${h.base}/sessions/order`, { method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ names: ['x.jsonl'] }) })
    } finally {
      await h.close()
    }
    const settings = JSON.parse(await readFile(join(home, '.config', 'daluo', 'settings.json'), 'utf8')) as { values: Record<string, unknown> }
    expect(settings.values['ui.sessionOrder'], '顺序是**偏好**，写进设置（不是浏览器本地状态）').toEqual({ [root]: ['x.jsonl'] })
  }, 60_000)
})
