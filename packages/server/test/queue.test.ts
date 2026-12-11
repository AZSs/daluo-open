import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog, LlmClient } from '@daluo/core'
import { claimWriterLock } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 输入队列的宿主面（spec/input-queue.md 演进节）。最要紧的是**端到端那条**：
 * 「跑着的时候还能说话」——入队的待发项要**真的被投递进对话**（日志里出现带该 `inboxId` 的 `message/user`）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做（2026-09-19 实测：/tmp 全落空）。 */
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

/** 按序返回、每次带延迟的 mock（好让「跑着的时候」有窗口）。 */
function slowLlm(responses: { content?: string | null; toolCalls?: { id: string; name: string; args: unknown }[] }[], delayMs: number): LlmClient {
  let i = 0
  const impl = vi.fn(async () => {
    // **循环**给响应：这样每一轮 run 都有「工具调用 → 文本」两次 request，
    // 「跑着的时候入队」才有窗口（固定取最后一个响应会让某轮只发一次 request，判据就成了测时序）
    const r = responses[i % responses.length]!
    i += 1
    await new Promise((res) => setTimeout(res, delayMs))
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args) } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl as unknown as typeof fetch)
}

interface Handle { base: string; cookie: string; root: string; close: () => Promise<void> }
async function startServer(root: string, llm?: LlmClient): Promise<Handle> {
  const server = createDaluoServer({ llm: llm ?? slowLlm([{ content: '好' }], 0), cwd: root, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, root, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}
async function tempRoot(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-queue-')))
  dirs.push(dir)
  process.env.HOME = join(dir, 'home')
  process.env.USERPROFILE = join(dir, 'home')
  await mkdir(process.env.HOME, { recursive: true })
  return dir
}

interface Pending { id: string; content: string; placement: string }
async function queueOp(h: Handle, payload: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}/queue`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(payload),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
async function listQueue(h: Handle, session: string): Promise<Pending[]> {
  const res = await fetch(`${h.base}/queue?session=${encodeURIComponent(session)}`, { headers: { cookie: h.cookie } })
  return ((await res.json()) as { pending: Pending[] }).pending
}
async function eventsOf(root: string, session: string): Promise<Record<string, unknown>[]> {
  const raw = await readFile(join(root, '.daluo', 'sessions', session), 'utf8')
  return raw.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l) as Record<string, unknown>)
}
async function seedSession(h: Handle, session: string, content = '开头一句'): Promise<void> {
  await fetch(`${h.base}/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify({ prompt: content, logFile: session, sessionId: session.replace(/\.jsonl$/u, '') }),
  })
}

describe('输入队列宿主面（spec/input-queue.md 演进节）', () => {
  it('★ 判据 1：四态——add 落日志、edit 改内容、steer 改档位、remove 移出（都以读回为准）', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      await seedSession(h, 'q.jsonl')
      const add = await queueOp(h, { session: 'q.jsonl', op: 'add', content: '排队第一条', placement: 'steering' })
      expect(add.status).toBe(200)
      const id = String(add.body.id)
      expect(id).toMatch(/^in-/)
      // 日志里真有那条（读回核对，而不是看返回值）
      const queued = (await eventsOf(root, 'q.jsonl')).find((e) => e.type === 'inbox/queued')
      expect(queued).toMatchObject({ id, content: '排队第一条', placement: 'steering' })
      // 列表读得出
      expect((await listQueue(h, 'q.jsonl')).map((p) => [p.id, p.content, p.placement])).toEqual([[id, '排队第一条', 'steering']])
      // edit
      expect((await queueOp(h, { session: 'q.jsonl', op: 'edit', id, content: '改过之后' })).status).toBe(200)
      expect((await listQueue(h, 'q.jsonl'))[0]!.content).toBe('改过之后')
      // steer 回到 queued
      expect((await queueOp(h, { session: 'q.jsonl', op: 'steer', id, placement: 'queued' })).status).toBe(200)
      expect((await listQueue(h, 'q.jsonl'))[0]!.placement).toBe('queued')
      // remove
      expect((await queueOp(h, { session: 'q.jsonl', op: 'remove', id })).status).toBe(200)
      expect(await listQueue(h, 'q.jsonl')).toEqual([])
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 2：错误映射如实——空内容 / 未知 id / 未知 op / 越界 / 不存在 / 无 cookie', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      await seedSession(h, 'q2.jsonl')
      const empty = await queueOp(h, { session: 'q2.jsonl', op: 'add', content: '   ' })
      expect(empty.status).toBe(400)
      expect(String(empty.body.error)).toContain('不能为空')
      const unknownId = await queueOp(h, { session: 'q2.jsonl', op: 'remove', id: 'in-nope' })
      expect(unknownId.status).toBe(400)
      expect(String(unknownId.body.error)).toContain('不在队列里')
      expect((await queueOp(h, { session: 'q2.jsonl', op: 'nope' })).status).toBe(400)
      expect((await queueOp(h, { session: '../evil.jsonl', op: 'add', content: 'x' })).status).toBe(400)
      expect((await queueOp(h, { session: 'missing.jsonl', op: 'add', content: 'x' })).status).toBe(404)
      expect((await fetch(`${h.base}/queue?session=q2.jsonl`)).status).toBe(401)
      expect((await fetch(`${h.base}/queue`, { headers: { cookie: h.cookie } })).status).toBe(400)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 3a（端到端，确定性）：**开跑前**入队的项，会在本轮第一次 request 前被投递进对话', async () => {
    const root = await tempRoot()
    const llm = slowLlm([
      { toolCalls: [{ id: 'call_ls', name: 'read', args: { path: 'seed.txt' } }] },
      { content: '收到了。' },
    ], 50)
    const h = await startServer(root, llm)
    try {
      await writeFile(join(root, 'seed.txt'), '内容\n')
      await seedSession(h, 'q4.jsonl', '先看个文件')
      // 先入队（会话空闲时走文件 restore 那条路），**再**开跑
      const add = await queueOp(h, { session: 'q4.jsonl', op: 'add', content: '开跑前就排好的一句', placement: 'steering' })
      expect(add.status).toBe(200)
      const inboxId = String(add.body.id)
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '再看一次 seed.txt', logFile: 'q4.jsonl', sessionId: 'q4' }),
      })
      const delivered = (await eventsOf(root, 'q4.jsonl')).filter((e) => e.type === 'message/user' && e.inboxId === inboxId)
      expect(delivered, '排好的那句要真的进对话').toHaveLength(1)
      expect(String(delivered[0]!.content)).toContain('开跑前就排好的一句')
      expect((await listQueue(h, 'q4.jsonl')).map((p) => p.id)).not.toContain(inboxId) // 投递后不在待发列表
    } finally {
      await h.close()
    }
  }, 90_000)

  /**
   * **判据 3b（确定性版）**：**跑着的时候**入队的那条，会被**下一次 request** 取走并投递进对话。
   *
   * 旧的 3b 是 skip 的「缺口」，2026-09-16 用探针定位到**真因是测试时序**（不是产品缺陷）：
   * 探针时间戳显示那轮 run 只剩**最后一次** request，测试的 `POST /queue` 落在那次拉取之后 21ms——
   * 之后没有「下一次 request」来取它，所以它按契约老实留在待发列表里（**没丢**）。
   *
   * 新版把它做成**确定性的**：用带闸门的假 provider 把第一次 LLM 调用**卡住**，测试在「run 已经跑起来、
   * 但下一轮 request 还没开始」这个窗口里入队，然后放行——于是「下一次 request 会取到」这条不变量
   * 不再依赖任何 sleep 或时序碰运气。
   */
  it('★ 判据 3b：跑着的时候入队 → **下一次 request** 取到并投递（确定性：闸门卡住第一次调用）', async () => {
    const root = await tempRoot()
    let openGate: () => void = () => undefined
    const gate = new Promise<void>((r) => { openGate = r })
    let armed = false // 武装之后**第一次**调用被卡住（按序号卡会被 seed 那轮的第二次调用误伤）
    let 已进第一轮 = false // 闸门真的卡住了 ⇒ run 已进入它的第一轮 request（**这才是"在半路"的真信号**）
    const rsp = (body: Record<string, unknown>): Response =>
      new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'tool_calls' in body ? 'tool_calls' : 'stop', message: { role: 'assistant', content: null, ...body } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    const impl = (async () => {
      if (armed) {
        armed = false
        已进第一轮 = true
        await gate // **卡住**：此刻 run 在跑、但下一轮 request 还没开始
        return rsp({ tool_calls: [{ id: 'call_read', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'seed.txt' }) } }] })
      }
      return rsp({ content: '看到了。' })
    }) as unknown as typeof fetch
    const h = await startServer(root, new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl))
    try {
      await writeFile(join(root, 'seed.txt'), '第一行\n第二行\n')
      await seedSession(h, 'q3.jsonl', '先看个文件')
      armed = true // 接下来这次调用属于**正在跑的那轮**：把它卡住，好让入队发生在「下一轮 request 之前」
      const running = fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '再看一次 seed.txt', logFile: 'q3.jsonl', sessionId: 'q3' }),
      }).then(() => undefined)
      // 等到 run **真的在半路**：闸门卡住的就是它的第一轮 request。
      // **不再拿 `/running` 当代理**——那个信号（R10 起是注册表口径）在 run 刚登记时就为真，
      // 于是入队会落在 runner 还没把日志打开的窗口里，与本条要验的"下一轮 request 之前"不是同一件事
      // （全量并行时就是这么红的；一起跑 4 个文件反而不红）。桩被调用才是本条真正想等的条件。
      for (let i = 0; i < 400 && !已进第一轮; i++) await new Promise((r) => setTimeout(r, 10))
      expect(已进第一轮, 'run 已进第一轮 request（闸门卡住的就是它）').toBe(true)
      const add = await queueOp(h, { session: 'q3.jsonl', op: 'add', content: '插一句：记得看第二行。', placement: 'steering' })
      expect(add.status).toBe(200)
      const inboxId = String(add.body.id)
      expect((await listQueue(h, 'q3.jsonl')).map((p) => p.id), '投递前它就在待发列表里').toContain(inboxId)
      openGate() // 放行 ⇒ 下一轮 request 开始 ⇒ 它该在那一轮的拉取里被取走
      await running
      const delivered = (await eventsOf(root, 'q3.jsonl')).filter((e) => e.type === 'message/user' && e.inboxId === inboxId)
      expect(delivered, '跑着入队的那条要真的进对话').toHaveLength(1)
      expect(String(delivered[0]!.content)).toContain('记得看第二行')
      expect((await listQueue(h, 'q3.jsonl')).map((p) => p.id), '投递后不再待发（回执与消息同一条事件）').not.toContain(inboxId)
    } finally {
      openGate()
      await h.close()
    }
  }, 90_000)

  /**
   * issue #27 的真机形状：**空闲**会话上两条并发 `POST /queue`。
   *
   * 改前（闸按 `EventLog` 实例分键）：每个请求各 `restore` 一份实例 ⇒ 两条都 200，盘上写下
   * `[1,2,3,3]`，随后 `EventLog.restore` 直接抛「seq 非单调」——会话变成 `daluo ls` 眼里的 `[corrupt]`。
   * 改后：端点整段进**按文件路径分键**的写入门，闸内重新领取实例 ⇒ seq 是**当前**的，两条都落得住。
   */
  it('★ #118 复审：CLI queue add 与 serve /queue 并发 ⇒ 干净成功/409，日志不坏不丢', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      await seedSession(h, 'q118.jsonl')
      const CLI = resolve(import.meta.dirname, '..', '..', 'cli', 'src', 'run.ts')
      const 跑CLI = (index: number): Promise<number | null> => new Promise((resolveCode, reject) => {
        const child = spawn(process.execPath, [CLI, 'queue', 'add', 'q118.jsonl', `cli-${String(index)}`], {
          cwd: root,
          env: { ...process.env },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        child.once('error', reject)
        child.once('close', (code) => resolveCode(code))
      })
      const [http结果, cli码] = await Promise.all([
        Promise.all(Array.from({ length: 6 }, (_, i) => queueOp(h, { session: 'q118.jsonl', op: 'add', content: `http-${String(i)}` }))),
        Promise.all(Array.from({ length: 6 }, (_, i) => 跑CLI(i))),
      ])
      for (const result of http结果) expect([200, 409], `serve 状态 ${String(result.status)}`).toContain(result.status)
      for (const code of cli码) expect([0, 42], `CLI 退出码 ${String(code)}`).toContain(code)

      const 成功数 = http结果.filter((result) => result.status === 200).length + cli码.filter((code) => code === 0).length
      const 文件 = join(root, '.daluo', 'sessions', 'q118.jsonl')
      const 回放 = await EventLog.restore(文件, { onTruncated: () => undefined })
      const 事件seq = 回放.snapshot().map((event) => event.seq)
      expect(new Set(事件seq).size, 'seq 不能重复').toBe(事件seq.length)
      expect(事件seq, 'seq 从 1 连续递增').toEqual(事件seq.map((_, i) => i + 1))
      expect((await listQueue(h, 'q118.jsonl')), '成功几次就应留下几条').toHaveLength(成功数)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ #118 复审：同进程 /chat 与 /queue 并发 ⇒ chat 不假忙，日志仍合法', async () => {
    const root = await tempRoot()
    const h = await startServer(root, slowLlm([{ content: '好' }], 30))
    try {
      await seedSession(h, 'q118chat.jsonl', '开头')
      const chat = fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '并发跑一轮', logFile: 'q118chat.jsonl' }),
      })
      const 入队 = await Promise.all(
        Array.from({ length: 12 }, (_, i) => queueOp(h, { session: 'q118chat.jsonl', op: 'add', content: `同pid-${String(i)}`, placement: 'queued' })),
      )
      const chatRes = await chat
      expect(chatRes.status, '同进程 queue 不能把 runner 的 claim 假判成另一个写者').toBe(200)
      expect(入队.map((r) => r.status), '同 pid runner 持锁时 /queue 应写 live 实例').toEqual(Array(12).fill(200))

      const 回放 = await EventLog.restore(join(root, '.daluo', 'sessions', 'q118chat.jsonl'), { onTruncated: () => undefined })
      const seq = 回放.snapshot().map((event) => event.seq)
      expect(seq).toEqual(seq.map((_, i) => i + 1))
      const queued = 回放.snapshot().filter((event) => event.type === 'inbox/queued')
      expect(queued.length, '12 条并发入队都要落盘').toBeGreaterThanOrEqual(12)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ #118 复审：同 pid 持锁但 live 实例未发布 ⇒ /queue 409 且不写（Runner 启动窗口）', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      await seedSession(h, 'q-window.jsonl')
      const file = join(root, '.daluo', 'sessions', 'q-window.jsonl')
      const 前 = await readFile(file, 'utf8')
      // 模拟 Runner 已 claim writer，但 onSessionLog 尚未把活实例放进 runningLogs 的窗口。
      const 领取 = claimWriterLock(file, process.pid)
      if (!领取.ok) throw new Error(`夹具没拿到锁：${String(领取.pid)}`)
      try {
        const 结果 = await queueOp(h, { session: 'q-window.jsonl', op: 'add', content: '窗口内不该写' })
        expect(结果.status).toBe(409)
        expect(结果.body.code).toBe('busy')
        expect(await readFile(file, 'utf8'), '未发布的 Runner 实例不能被另一份 EventLog 写穿').toBe(前)
      } finally {
        领取.release()
      }
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 5（并发，issue #27）：两条并发 /queue ⇒ 都 200、seq 连续、日志仍可 restore', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      await seedSession(h, 'q27.jsonl')
      const [甲, 乙] = await Promise.all([
        queueOp(h, { session: 'q27.jsonl', op: 'add', content: '并发第一条', placement: 'queued' }),
        queueOp(h, { session: 'q27.jsonl', op: 'add', content: '并发第二条', placement: 'queued' }),
      ])
      expect([甲.status, 乙.status], '两条都该成（闸是排队，不是拒绝）').toEqual([200, 200])

      const 盘上 = await eventsOf(root, 'q27.jsonl')
      // 日志首行是版本头（不是事件、没有 seq）⇒ 只对事件行判 seq
      const 事件的seq = 盘上.map((e) => e.seq).filter((n): n is number => typeof n === 'number')
      expect(事件的seq, `seq 必须从 1 起连续——改前是 [1,2,3,3]（盘上原文 ${JSON.stringify(盘上.map((e) => [e.type, e.seq]))}）`)
        .toEqual(事件的seq.map((_, i) => i + 1))
      // 真机复现里这一步就是 `[corrupt]` 的来源：读回时 seq 非单调直接抛
      const 回放 = await EventLog.restore(join(root, '.daluo', 'sessions', 'q27.jsonl'), { onTruncated: () => undefined })
      expect(回放.snapshot().map((e) => e.seq)).toEqual(事件的seq)
      // 两条都真的进了待发队列（不是「都 200 但只落了一条」）
      expect((await listQueue(h, 'q27.jsonl')).map((p) => p.content).sort()).toEqual(['并发第一条', '并发第二条'])
    } finally {
      await h.close()
    }
  }, 60_000)
})
