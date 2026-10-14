import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `/watch`：工作区变更订阅（spec/file-watch.md；`G2-40`）。
 *
 * 判据钉四句：①**认证面**同 `/events`（没 cookie = 401）；②**键的路径门**（`session` 越界/非
 * `.jsonl` = 400，别让一个 `../x` 变成永远没人认领的订阅）；③**真写盘 ⇒ 真收到**（`change` 帧带
 * `taskId`/`path`/`kind`，且 `ready` 帧先到、说出监听模式）；④**忽略清单在服务端这一层也生效**
 * （`node_modules` 里翻天，页面上一条都不该出现）。
 *
 * 边界如实记：`/watch` 的「断连即收掉盘面监听」不在这里断言 —— 那是订阅集自己的判据
 * （`core/test/workspace/watch.test.ts` 的「最后一个走了 ⇒ 收监听」），这里再测一遍是同一件事测两处。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(() => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

interface Handle { base: string; cookie: string; root: string; close: () => Promise<void> }
async function startServer(): Promise<Handle> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'daluo-watch-srv-')))
  dirs.push(dir)
  process.env.HOME = join(dir, 'home')
  process.env.USERPROFILE = join(dir, 'home')
  mkdirSync(process.env.HOME, { recursive: true })
  const server = createDaluoServer({ llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }), cwd: dir, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, root: dir, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

/** 读 SSE 到条件满足为止（带时限，避免挂死；**pending 跨轮复用**——超时只代表「这轮不再等」）。 */
async function readFrames(res: Response, until: (all: string) => boolean, timeoutMs = 8000): Promise<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let all = ''
  const deadline = Date.now() + timeoutMs
  let pending: Promise<{ done: boolean; value?: Uint8Array }> | null = null
  while (Date.now() < deadline) {
    if (pending === null) pending = reader.read()
    const got = await Promise.race([pending, new Promise<null>((r) => setTimeout(() => r(null), 200))])
    if (got === null) { if (until(all)) break; continue }
    pending = null
    if (got.done) break
    all += decoder.decode(got.value!, { stream: true })
    if (until(all)) break
  }
  reader.cancel().catch(() => undefined)
  return all
}

describe('/watch（G2-40）', () => {
  it('★ 认证面同 /events：没有 cookie ⇒ 401（这条通道会吐出**工作区里有哪些文件变了**）', async () => {
    const h = await startServer()
    try {
      const res = await fetch(`${h.base}/watch?session=s-1.jsonl`)
      expect(res.status).toBe(401)
    } finally { await h.close() }
  })

  it('★ 键过同一道路径门：越界 / 非 .jsonl / 缺参 ⇒ 400', async () => {
    const h = await startServer()
    try {
      for (const 键 of ['../x.jsonl', 'x.txt', '']) {
        const res = await fetch(`${h.base}/watch?session=${encodeURIComponent(键)}`, { headers: { cookie: h.cookie } })
        expect([键, res.status]).toEqual([键, 400])
      }
    } finally { await h.close() }
  })

  it('★ 真写盘 ⇒ 真收到：ready 帧说出监听模式，change 帧带 taskId/path/kind；忽略清单在服务端同样生效', async () => {
    const h = await startServer()
    try {
      mkdirSync(join(h.root, 'node_modules/pkg'), { recursive: true })
      const res = await fetch(`${h.base}/watch?session=s-1.jsonl`, { headers: { cookie: h.cookie } })
      // 盘面要「武装」需要一点时间（FSEvents 后端），所以**反复写**直到收到 —— 不是放宽判据，
      // 是别跟武装窗口赛跑（同 core 那几条真监听判据的理由）。
      // 间隔取 800ms **大于**去抖窗口（缺省 300ms）：隔不到一个静默窗口的写，会把投递一直推迟
      // ——那是去抖的定义（要「安定后的样子」），不是漏事件；这里要测的是收到，不是去抖本身。
      const 写 = setInterval(() => {
        writeFileSync(join(h.root, 'node_modules/pkg/x.js'), String(Date.now()))
        writeFileSync(join(h.root, '真.txt'), String(Date.now()))
      }, 800)
      let all = ''
      try {
        all = await readFrames(res, (t) => t.includes('"path":"真.txt"'))
      } finally { clearInterval(写) }
      expect(all, 'ready 帧先到，并说出监听模式').toContain('"kind":"ready"')
      expect(all).toContain('"mode":"递归"')
      expect(all).toContain('"taskId":"s-1.jsonl"')
      expect(all).toContain('"kind":"change"')
      // 只看 `path`：ready 帧的 `ignores` 清单里**理应**出现 "node_modules"（那是清单内容），
      // 「不许出现」的是**变更帧**（`"path":"node_modules/…`）——分开断，别把清单本身当违规。
      expect(all, 'node_modules 的抖动一条都不许出现').not.toMatch(/"path":"node_modules/)
    } finally { await h.close() }
  })

  it('★ 重连带 `Last-Event-ID`：跨订阅的旧游标 ⇒ 老实报 `gap`（页面据此整块重取，不假装只差几条）', async () => {
    const h = await startServer()
    try {
      const res = await fetch(`${h.base}/watch?session=s-1.jsonl`, { headers: { cookie: h.cookie, 'last-event-id': '7' } })
      const all = await readFrames(res, (t) => t.includes('"kind":"ready"'))
      expect(all).toContain('"kind":"gap"')
      expect(all).toContain('"kind":"ready"')
    } finally { await h.close() }
  })
})
