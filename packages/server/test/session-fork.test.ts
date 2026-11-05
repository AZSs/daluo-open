import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { EventLog, sessionsDirOf } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话分支（`spec/web-ui.md` 决策 20）：`POST /sessions/fork`。
 *
 * 语义单一来源是 core 的 `forkSession`（复制前缀 + **重写 sessionId** + 落出生记录），
 * 这里验的是**端点接线**与两条边界：源正在跑时拒绝、源**逐字节不被改动**（分支是读，不是改）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-fork-'))
  dirs.push(dir)
  return dir
}

async function startServer(cwd: string, llm?: LlmClient): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const client = llm ?? new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm: client, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

const fork = (h: { base: string; cookie: string }, body: unknown) =>
  fetch(`${h.base}/sessions/fork`, { method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })

/**
 * 造一个有两轮的会话（user + assistant 各两条）。
 *
 * **首事件必须是 `session/created`**（真会话都这样）：`forkSession` 的复制区间是源 `[2..atSeq]`
 * ——它跳过源的 created（那是源的身份声明），用出生记录占新的 seq 1。我第一版夹具省了 created、
 * 把 user 消息放在 seq 1，于是那条消息被"跳过首条"的规则吃掉，看起来像 fork 丢内容（其实是夹具不真实）。
 */
async function seedTwoTurns(cwd: string, name: string): Promise<void> {
  const log = await EventLog.create(join(sessionsDirOf(cwd), name))
  let seq = 0
  const append = (ev: Record<string, unknown>) => {
    seq += 1
    return log.append({ sessionId: 'src', seq, ts: new Date().toISOString(), ...ev } as never)
  }
  await append({ type: 'session/created' })
  await append({ type: 'message/user', content: '第一问' })
  await append({ type: 'message/assistant', content: [{ type: 'text', text: '第一答' }] })
  await append({ type: 'message/user', content: '第二问' })
  await append({ type: 'message/assistant', content: [{ type: 'text', text: '第二答' }] })
}

describe('POST /sessions/fork', () => {
  it('★ 建成新会话：事件逐条等值、**sessionId 是新的**、带出生记录，且**源逐字节未变**', async () => {
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    await seedTwoTurns(root, 'src.jsonl')
    const srcFile = join(sessionsDirOf(root), 'src.jsonl')
    const before = await readFile(srcFile)

    const h = await startServer(root)
    try {
      const res = await fork(h, { session: 'src.jsonl' })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { session: string; forkedFrom: string }
      expect(body.forkedFrom).toBe('src.jsonl')
      expect(body.session).not.toBe('src.jsonl')

      const src = await EventLog.restore(srcFile)
      const dst = await EventLog.restore(join(sessionsDirOf(root), body.session))
      expect(dst.snapshot().length).toBe(src.snapshot().length) // 前缀全在（fork 整个会话）
      expect(dst.state.sessionId, '**身份必须是新的**（两份活跃日志不能共享 sessionId）').not.toBe(src.state.sessionId)
      expect(dst.state.sessionId).toBe(body.session.replace(/\.jsonl$/, '')) // 文件名即身份（core 的约定）
      expect(dst.state.forkedFrom, '要留出生记录（它就是这条会话的来源）').toBeTruthy()
      expect(dst.state.forkedFrom!.file).toBe('src.jsonl')
      expect(dst.state.messages.filter((m) => m.role === 'user').length, '两轮都复制过来了').toBe(2)
      expect(dst.state.messages.filter((m) => m.role === 'assistant').length).toBe(2)
      // **逐条对拍**（除 sessionId 外逐字段一致，且 seq 对齐）：这是"忠实复制"这条承诺的判据。
      // 为什么能逐条对：实现刻意让"跳过源的 created"与"出生记录占 seq 1"互相抵消。
      const strip = (e: Record<string, unknown>) => {
        const { sessionId, ...rest } = e
        return rest
      }
      const srcTail = src.snapshot().filter((e) => e.seq >= 2).map((e) => strip(e as unknown as Record<string, unknown>))
      const dstTail = dst.snapshot().filter((e) => e.seq >= 2).map((e) => strip(e as unknown as Record<string, unknown>))
      expect(dstTail, '除 sessionId 外，源与分支要逐字段一致').toEqual(srcTail)

      // 分支是**读源**：源文件一个字节都不该变
      expect((await readFile(srcFile)).equals(before), '源会话必须逐字节不变').toBe(true)
      // 列表里多了一条（分出来的那条）
      const rows = ((await (await fetch(`${h.base}/sessions`, { headers: { cookie: h.cookie } })).json()) as { sessions: Array<{ name: string; forkedFrom?: { file: string; seq: number } }> }).sessions
      expect(rows.map((r) => r.name)).toContain(body.session)
      expect(rows.map((r) => r.name)).toContain('src.jsonl')
      // 列表行要带出生记录：Web 侧栏的「分叉」小标靠它（否则前端只能编一个来源）
      expect(rows.find((r) => r.name === body.session)?.forkedFrom, '行上要有 forkedFrom').toEqual({ file: 'src.jsonl', seq: 5 })
      expect(rows.find((r) => r.name === 'src.jsonl')?.forkedFrom, '根会话没有出生记录').toBeUndefined()
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 带 `at` 分叉：只复制到那条为止；锚点落在回合中间时**报错并给出最近的合法锚点**', async () => {
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    await seedTwoTurns(root, 'src.jsonl') // created#1, user#2, assistant#3, user#4, assistant#5
    const h = await startServer(root)
    try {
      // 到 seq 3 为止（第一轮结束）——合法的回合边界
      const res = await fork(h, { session: 'src.jsonl', at: 3 })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { session: string; at: number }
      expect(body.at).toBe(3)
      const partial = await EventLog.restore(join(sessionsDirOf(root), body.session))
      expect(partial.snapshot().length, '出生记录 + 源 [2..3]').toBe(3)
      expect(partial.state.messages.filter((m) => m.role === 'user').length, '只该有第一轮').toBe(1)
      expect(partial.state.messages.filter((m) => m.role === 'assistant').length).toBe(1)
      expect(partial.state.forkedFrom!.seq, '出生记录要写清切在哪').toBe(3)

      // 越界 → 400 且说清范围
      const out = await fork(h, { session: 'src.jsonl', at: 99 })
      expect(out.status).toBe(400)
      expect(String(((await out.json()) as { error: string }).error)).toContain('越界')
      // `at` 不是正整数 → 400
      // 形状不对走**端点自己的**校验（报错文本与 core 的"越界"不同——状态码两条路都是 400，分不开，
      // 所以这里断文本；变异"去掉形状校验"就是绿的那条，靠它区分）
      const zero = await fork(h, { session: 'src.jsonl', at: 0 })
      expect(zero.status).toBe(400)
      expect(String(((await zero.json()) as { error: string }).error)).toContain('正整数')
      const half = await fork(h, { session: 'src.jsonl', at: 1.5 })
      expect(half.status).toBe(400)
      expect(String(((await half.json()) as { error: string }).error)).toContain('正整数')
      // 非法锚点（回合中间）→ 400，且**带上最近的合法锚点**（可行动）
      const seeded = await EventLog.create(join(sessionsDirOf(root), 'mid.jsonl'))
      let seq = 0
      const push = (ev: Record<string, unknown>) => { seq += 1; return seeded.append({ sessionId: 'mid', seq, ts: new Date().toISOString(), ...ev } as never) }
      await push({ type: 'session/created' })
      await push({ type: 'message/user', content: '问' })
      await push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'bash', input: {} }] })
      await push({ type: 'message/user', content: '插一句话' }) // 工具还没结果 ⇒ 这里不是合法锚点
      const mid = await fork(h, { session: 'mid.jsonl', at: 4 })
      expect(mid.status).toBe(400)
      const msg = String(((await mid.json()) as { error: string }).error)
      expect(msg, '要说清为什么不行').toContain('回合')
      expect(msg, '要列出最近的合法锚点（可行动，不让用户猜）').toMatch(/最近的合法锚点：/)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ GET /sessions/anchors：锚点来自 core 的判定（工具调用没闭合的那些 seq 不算锚点）', async () => {
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    // 造一个"工具调用还没拿到结果"的日志：它中间的 seq 不能当锚点
    const log = await EventLog.create(join(sessionsDirOf(root), 'mid.jsonl'))
    let seq = 0
    const push = (ev: Record<string, unknown>) => { seq += 1; return log.append({ sessionId: 'mid', seq, ts: new Date().toISOString(), ...ev } as never) }
    await push({ type: 'session/created' })
    await push({ type: 'message/user', content: '问' })
    await push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'bash', input: {} }] })
    await push({ type: 'message/user', content: '工具还没回结果' })
    await push({ type: 'tool/result', toolCallId: 't1', output: 'ok' })
    const h = await startServer(root)
    try {
      const res = await fetch(`${h.base}/sessions/anchors?session=mid.jsonl`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      const { anchors } = (await res.json()) as { anchors: number[] }
      // 前两条是锚点（没有未闭合调用）；第 3、4 条**不是**（工具调用开着）；第 5 条又回到锚点
      expect(anchors).toContain(1)
      expect(anchors).toContain(2)
      expect(anchors, '工具调用开着的那一刻不能当锚点').not.toContain(3)
      expect(anchors).not.toContain(4)
      expect(anchors, '工具结果落地之后又可以是锚点').toContain(5)
      // 门与错误如实
      expect((await fetch(`${h.base}/sessions/anchors?session=nope.jsonl`, { headers: { cookie: h.cookie } })).status).toBe(404)
      expect((await fetch(`${h.base}/sessions/anchors?session=..%2Fescape.jsonl`, { headers: { cookie: h.cookie } })).status).toBe(400)
      expect((await fetch(`${h.base}/sessions/anchors?session=mid.jsonl`)).status).toBe(401)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('源正在跑 → 409（它要读完整前缀）；空会话 → 400 如实说', async () => {
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    await seedTwoTurns(root, 'src.jsonl')
    // 空会话 = **零事件**的文件（core 的口径：`events[0] === undefined`）。
    // 注：只有 session/created 的日志**可以** fork（复制区间为空 ⇒ 分支只有一条出生记录），
    // 那不是"空会话"——第一版判据把它当空会话，期望写错了。
    await writeFile(join(sessionsDirOf(root), 'empty.jsonl'), '')
    // 正在跑：用一个卡住的假 provider
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    let started: () => void = () => {}
    const okStarted = new Promise<void>((r) => { started = r })
    const impl = (async () => {
      started()
      await gate
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const h = await startServer(root, new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl))
    try {
      const chatP = fetch(`${h.base}/chat`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: '慢慢来', logFile: 'busy.jsonl', stream: true }),
      })
      await okStarted
      const busy = await fork(h, { session: 'busy.jsonl' })
      expect(busy.status).toBe(409)
      expect(String(((await busy.json()) as { error: string }).error)).toContain('正在跑')
      release()
      await chatP

      const bad = await fork(h, { session: 'empty.jsonl' })
      expect(bad.status).toBe(400)
      expect(String(((await bad.json()) as { error: string }).error)).toContain('空会话')
      expect((await fork(h, {})).status).toBe(400) // 缺 session
      expect((await fork(h, { session: '../escape.jsonl' })).status).toBe(400) // 路径门
    } finally {
      await h.close()
    }
  }, 60_000)
})
