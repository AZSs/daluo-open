import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { EventLog, sessionsDirOf } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话内切权限档（spec/policy.md 决策 9，对齐清单第 2 项）。
 *
 * 口径（先定的那条）：**用户可双向切、agent 的 escalate 仍只升**。落地只有**一个真相**——
 * `policy/profile` 事件（fold last-wins）；"只能升"那条约束留在 escalate 工具里，不在这里再判一遍。
 * 生效时机：**下一次请求**（在跑的那轮不打断——与「会话内模型」同款）。
 */
const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做（2026-09-19 实测：/tmp 全落空）。 */
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-profile-'))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  return dir
}

interface Handle { base: string; cookie: string; close: () => Promise<void> }
async function startServer(cwd: string, profile?: 'read-only' | 'workspace' | 'danger-full'): Promise<Handle> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false, ...(profile ? { profile } : {}) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}
async function post(h: Handle, path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body) })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
async function seed(h: Handle, name: string): Promise<void> {
  expect((await post(h, '/chat', { prompt: '在的', logFile: name })).status).toBe(200)
}

describe('会话内切权限档（spec/policy.md 决策 9）', () => {
  it('★ 切档落事件、可重放、刷新后还在；`by: user` 记清是谁改的', async () => {
    await tempHome()
    const home = process.env.HOME!
    const h = await startServer(home, 'read-only')
    try {
      await seed(h, 'p1.jsonl')
      const res = await post(h, '/session-profile', { session: 'p1.jsonl', profile: 'danger-full' })
      expect(res.status).toBe(200)
      expect(res.body.profile).toBe('danger-full')
      expect(res.body.appliesTo, '明说生效时机').toBe('next-request')
      // **真持久化**：全新实例读盘
      const log = await EventLog.restore(join(sessionsDirOf(home), 'p1.jsonl'))
      const ev = log.snapshot().filter((e) => e.type === 'policy/profile')
      expect(ev).toHaveLength(1)
      expect((ev[0] as { profile: string }).profile).toBe('danger-full')
      expect((ev[0] as { by?: string }).by, '记是谁改的（审计）').toBe('user')
      // fold 投影：last-wins（再切一次取最后一条）
      expect((await post(h, '/session-profile', { session: 'p1.jsonl', profile: 'workspace' })).status).toBe(200)
      const after = await EventLog.restore(join(sessionsDirOf(home), 'p1.jsonl'))
      expect(after.state.profile, 'fold 取最后一条').toBe('workspace')
    } finally {
      await h.close()
    }
  })

  it('★ 用户可**双向**切（收紧也认）；坏输入与不存在的会话各自拒，且不写事件', async () => {
    await tempHome()
    const home = process.env.HOME!
    const h = await startServer(home, 'danger-full')
    try {
      await seed(h, 'p2.jsonl')
      const before = (await EventLog.restore(join(sessionsDirOf(home), 'p2.jsonl'))).snapshot().length
      // **放宽与收紧都是用户的选择**（这是本片的决策：用户可双向）
      expect((await post(h, '/session-profile', { session: 'p2.jsonl', profile: 'read-only' })).status).toBe(200)
      expect((await post(h, '/session-profile', { session: 'p2.jsonl', profile: 'danger-full' })).status).toBe(200)
      // 坏输入
      expect((await post(h, '/session-profile', { session: 'p2.jsonl', profile: 'god-mode' })).status).toBe(400)
      expect((await post(h, '/session-profile', { session: 'p2.jsonl' })).status).toBe(400)
      expect((await post(h, '/session-profile', { profile: 'read-only' })).status).toBe(400) // 缺 session → resolveSessionFile 抛
      expect((await post(h, '/session-profile', { session: '../x.jsonl', profile: 'read-only' })).status).toBe(400)
      expect((await post(h, '/session-profile', { session: 'nope.jsonl', profile: 'read-only' })).status).toBe(404)
      const after = (await EventLog.restore(join(sessionsDirOf(home), 'p2.jsonl'))).snapshot().length
      expect(after, '合法的两条落盘、被拒的一条都不落').toBe(before + 2)
    } finally {
      await h.close()
    }
  })

  it('★ 档位真的被 policy 读到：同一个「调 bash 写文件」的假模型，read-only 下被拦、danger-full 下放行', async () => {
    await tempHome()
    const home = process.env.HOME!

    /** 假模型：第一次要求调 bash 写文件，拿到工具结果后回文本收尾。 */
    const bashWriter = (): LlmClient => {
      let n = 0
      const fetchMock = (async (_url: string, init: RequestInit) => {
        n += 1
        // **按"本轮"判**：只看最后一条 user 消息之后有没有工具结果。
        // 第一版按整段历史判（`messages.some(role==='tool')`）⇒ 同一会话的第二轮看见了上一轮的结果，
        // 直接跳过工具调用 ⇒ 那条 A/B 根本没触发 bash（打印事件才看出来：第二轮只有 assistant 文本）。
        const messages = JSON.parse(init.body as string).messages as { role: string }[]
        const lastUser = messages.map((m) => m.role).lastIndexOf('user')
        const sawTool = messages.slice(lastUser).some((m) => m.role === 'tool')
        if (!sawTool) {
          return new Response(JSON.stringify({
            choices: [{
              index: 0, finish_reason: 'tool_calls',
              message: {
                role: 'assistant', content: null,
                tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'touch /tmp/daluo-profile-probe' }) } }],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), { status: 200 })
      }) as unknown as typeof fetch
      return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    }

    const 起服务 = async (profile: 'read-only' | 'danger-full'): Promise<{ base: string; cookie: string; close: () => Promise<void> }> => {
      // **审批应答上限收紧**（缺省 5 分钟）：read-only 臂会触发 ask，没人应答就按拒绝收尾——
      // 不收的话这条用例要等 5 分钟（第一次跑就是 30s 超时挂住的，成因就在这里）。
      const server = createDaluoServer({ llm: bashWriter(), cwd: home, guardian: false, profile, askTimeoutMs: 100 })
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
      return { base, cookie: (auth.headers.get('set-cookie') ?? '').split(';')[0]!, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
    }
    /**
     * 跑一次：**启动档给相反的值**，会话档走 `POST /session-profile` 落事件——
     * 这样"行为差别只能来自会话事件"（若启动档说了算，两臂的期望恰好相反 ⇒ 必红）。
     * 第一版两臂都是"启动档就是那个值"⇒ **根本没走会话档那条路**（变异证明它证不出切档生效）。
     */
    const 跑一次 = async (启动档: 'read-only' | 'danger-full', 会话档: 'read-only' | 'danger-full', session: string): Promise<{ 事件: string[]; 结果: string }> => {
      const h = await 起服务(启动档)
      try {
        expect((await post(h, '/chat', { prompt: '起个头', logFile: session })).status).toBe(200) // 先建会话（切档要有身份）
        expect((await post(h, '/session-profile', { session, profile: 会话档 })).status).toBe(200)
        const r = await post(h, '/chat', { prompt: '写个文件', logFile: session })
        expect(r.status).toBe(200)
        const log = await EventLog.restore(join(sessionsDirOf(home), session))
        const snap = log.snapshot()
        // **只看切档之后那一段**（这个会话有两次 run："起个头"跑在**启动档**下、把两臂搅在一起——
        // 第一版没切，于是全权臂也被"起个头"那轮的 ask 判红）。切档事件就是分界线。
        const cut = snap.findIndex((e) => e.type === 'policy/profile')
        const after = cut < 0 ? [] : snap.slice(cut + 1)
        const results = after.filter((e) => e.type === 'tool/result').map((e) => JSON.stringify((e as { output?: unknown }).output))
        return { 事件: after.map((e) => e.type), 结果: results[results.length - 1] ?? '' }
      } finally {
        await h.close()
      }
    }

    // ① **启动档 = danger-full，会话档切成 read-only** ⇒ 被拦（差别只能来自会话事件）
    const 只读 = await 跑一次('danger-full', 'read-only', 'ro.jsonl')
    expect(只读.事件, '只读档下写类 bash 不该直接执行成功').toContain('ask/requested')
    expect(只读.结果, '被拦时工具结果是错误（不是"文件已创建"）').toMatch(/error|拒绝|deny|需用户确认/i)
    // ② 对照臂：**启动档 = read-only，会话档切成 danger-full** ⇒ 真的执行（两臂的期望相反，说明是会话档说了算）
    const 全权 = await 跑一次('read-only', 'danger-full', 'full.jsonl')
    expect(全权.事件, '全权档下不产生审批（直接放行）').not.toContain('ask/requested')
    expect(全权.结果, '全权档下真的跑了命令').not.toMatch(/"error"/)
    // 两臂的差别只能来自档位 ⇒ 档位确实被 policy 读到了
  })
})


describe('并发会话的权限档隔离（GitHub #123）', () => {
  it('★ B 在 A 等待 LLM 时升到 danger-full，A 的只读请求仍不能写文件', async () => {
    await tempHome()
    const home = process.env.HOME!
    let aReached = false
    let releaseA!: () => void
    const aGate = new Promise<void>((resolve) => { releaseA = resolve })
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      const payload = JSON.parse(init.body as string) as { messages: { role: string; content?: unknown }[] }
      // 服务端会在真实 prompt 之后再插一条 context user 消息；不能只看“最后一条 user”。
      const promptAt = (text: string): number =>
        payload.messages.findIndex((m) => m.role === 'user' && String(m.content).includes(text))
      const aAt = promptAt('write-a')
      const sawA = aAt >= 0 && payload.messages.slice(aAt).some((m) => m.role === 'tool')
      if (aAt >= 0 && !sawA) {
        aReached = true
        await aGate
        return new Response(JSON.stringify({
          choices: [{
            index: 0, finish_reason: 'tool_calls',
            message: {
              role: 'assistant', content: null,
              tool_calls: [{ id: 'c-a', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: `touch ${home}/proof-a` }) } }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      const bAt = promptAt('write-b')
      const sawB = bAt >= 0 && payload.messages.slice(bAt).some((m) => m.role === 'tool')
      if (bAt >= 0 && !sawB) {
        return new Response(JSON.stringify({
          choices: [{
            index: 0, finish_reason: 'tool_calls',
            message: {
              role: 'assistant', content: null,
              tool_calls: [{ id: 'c-b', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: `touch ${home}/proof-b` }) } }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fakeFetch)
    const server = createDaluoServer({ llm, cwd: home, guardian: false, profile: 'read-only', askTimeoutMs: 100 })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
    const h: Handle = { base, cookie: (auth.headers.get('set-cookie') ?? '').split(';')[0]!, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
    try {
      // 两个会话都先以 read-only 建好；B 之后切 danger-full 只应影响 B。
      await seed(h, 'a.jsonl')
      await seed(h, 'b.jsonl')
      const aRequest = post(h, '/chat', { prompt: 'write-a', logFile: 'a.jsonl' })
      await vi.waitFor(() => expect(aReached, 'A 已停在 LLM 响应边界').toBe(true), { timeout: 5000 })
      expect((await post(h, '/session-profile', { session: 'b.jsonl', profile: 'danger-full' })).status).toBe(200)
      // 正向对照：B 自己的请求必须真的按 danger-full 写文件（钉住 ALS 不是被改成“永远只读”）。
      const bResponse = await post(h, '/chat', { prompt: 'write-b', logFile: 'b.jsonl' })
      expect(bResponse.status).toBe(200)
      expect(existsSync(join(home, 'proof-b')), 'B 的全权档必须真的生效').toBe(true)
      expect(aReached, 'A 仍停在原来的 LLM 边界').toBe(true)
      releaseA()
      const aResponse = await aRequest
      expect(aResponse.status).toBe(200)

      // A 没有自己的 policy/profile 升档事件，绝不能因 B 切档而写文件。
      expect(existsSync(join(home, 'proof-a')), '只读会话不能因另一会话升档而写文件').toBe(false)
      const aLog = await EventLog.restore(join(sessionsDirOf(home), 'a.jsonl'))
      expect(aLog.snapshot().some((e) => e.type === 'policy/profile'), 'A 没有升档事件').toBe(false)
    } finally {
      await h.close()
    }
  }, 15_000)
})
