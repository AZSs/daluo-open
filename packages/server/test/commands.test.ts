import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { EventLog, sessionsDirOf } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 斜杠命令的 HTTP 面（`spec/commands.md` 决策 1 —— 原文写着「HTTP 端点与 UI 批次同做」）。
 *
 * 这一片**没有新契约**：注册表、两条事件（`command/run` + `command/done`）、
 * admission miss 不落事件、settle 不抛——全部由 core 保证。本面只做
 * 「解析会话文件 → 拿单写者那个 log → 执行 → 回话」，所以判据重点也在**接线**：
 * 命令真的改了会话（不是只回了一句话）、未知命令**不写任何事件**、跑着的会话写进**同一个 log 实例**。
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
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cmd-'))
  dirs.push(dir)
  process.env.HOME = dir // 隔离：设置/注册表都落在这里（同 project.test.ts 的手法）
  process.env.USERPROFILE = dir // 隔离：设置/注册表都落在这里（同 project.test.ts 的手法）
  return dir
}

interface Handle { base: string; cookie: string; close: () => Promise<void> }
async function startServer(cwd: string): Promise<Handle> {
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

async function post(h: Handle, path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/**
 * 造一个「已有内容」的会话：**走真路**（POST /chat 让 runner 建日志）——
 * 手写 `message/user` 事件不行：日志的 sessionId 来自 `session/created`，而命令要求日志**有身份**
 * （core 的 execute 对空会话 fail loud：「先跑一轮对话再执行命令」——这条我第一次就踩到了，
 * 手搓的事件被它当场拒掉）。
 */
async function seedSession(h: Handle, name: string): Promise<void> {
  const res = await post(h, '/chat', { prompt: '在的', logFile: name })
  expect(res.status, '造会话这一步本身要成功').toBe(200)
}

describe('斜杠命令的 HTTP 面（spec/commands.md 决策 1）', () => {
  it('★ GET /commands 列出内置四条（与 CLI 同一份 core 装配）', async () => {
    await tempHome()
    const home = process.env.HOME!
    const h = await startServer(home)
    try {
      await seedSession(h, 'c1.jsonl')
      const res = await fetch(`${h.base}/commands`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      const j = (await res.json()) as { commands: { name: string; description: string }[] }
      expect(j.commands.map((c) => c.name).sort()).toEqual(['archive', 'help', 'title', 'unarchive'])
      for (const c of j.commands) expect(c.description.length).toBeGreaterThan(0)
    } finally {
      await h.close()
    }
  })

  it('★ POST /command 真改会话（不是只回一句话）：/title 落 session/renamed + 两事件成对', async () => {
    await tempHome()
    const home = process.env.HOME!
    const h = await startServer(home)
    try {
      await seedSession(h, 'c2.jsonl')
      const res = await post(h, '/command', { logFile: 'c2.jsonl', line: '/title 新名字' })
      expect(res.status).toBe(200)
      expect(res.body.message).toBe('已改名：新名字')
      // **真持久化**：全新实例从磁盘读（不是复用内存对象）
      const log = await EventLog.restore(join(sessionsDirOf(home), 'c2.jsonl'))
      const types = log.snapshot().map((e) => e.type)
      expect(types).toContain('command/run')
      expect(types).toContain('command/done')
      expect(types, 'run 与 done 成对（且 run 在前）').toContain('session/renamed')
      const runs = log.snapshot().filter((e) => e.type === 'command/run')
      const dones = log.snapshot().filter((e) => e.type === 'command/done')
      expect(runs.length).toBe(1)
      expect(dones.length).toBe(1)
      expect((runs[0] as { commandId: string }).commandId).toBe((dones[0] as { commandId: string }).commandId)
      // 标题投影真的变了（/sessions 的标题来自 session/renamed，不另存一份）
      const list = (await (await fetch(`${h.base}/sessions`, { headers: { cookie: h.cookie } })).json()) as { sessions: { name: string; title?: string }[] }
      expect(list.sessions.find((s) => s.name === 'c2.jsonl')?.title).toBe('新名字')
    } finally {
      await h.close()
    }
  })

  it('★ 未知命令 / 缺 line / 会话不存在：各自如实拒，且**一个事件都不写**', async () => {
    await tempHome()
    const home = process.env.HOME!
    const h = await startServer(home)
    try {
      await seedSession(h, 'c3.jsonl')
      const before = (await EventLog.restore(join(sessionsDirOf(home), 'c3.jsonl'))).snapshot().length
      const unknown = await post(h, '/command', { logFile: 'c3.jsonl', line: '/nope 参数' })
      expect(unknown.status).toBe(400)
      expect(String(unknown.body.error)).toContain('未知命令')
      expect((await post(h, '/command', { logFile: 'c3.jsonl', line: '   ' })).status).toBe(400)
      // 目录里没有这个会话：**不预建空日志**（空壳红线）
      const missing = await post(h, '/command', { logFile: 'nope.jsonl', line: '/help' })
      expect(missing.status).toBe(404)
      // 越界文件名走 /chat 同一道门
      expect((await post(h, '/command', { logFile: '../x.jsonl', line: '/help' })).status).toBe(400)
      const after = (await EventLog.restore(join(sessionsDirOf(home), 'c3.jsonl'))).snapshot().length
      expect(after, 'admission miss 不落事件（core 的口径，本面不另立）').toBe(before)
    } finally {
      await h.close()
    }
  })

  it('★ handler 抛错也不把服务打挂：/title 空参数 → done kind:error，接口仍 200 并回转原话', async () => {
    await tempHome()
    const home = process.env.HOME!
    const h = await startServer(home)
    try {
      await seedSession(h, 'c4.jsonl')
      // 空白 title 是用户错误：core 的 handler fail loud ⇒ done kind:error，**接口仍 200**（settle 不抛）
      const res = await post(h, '/command', { logFile: 'c4.jsonl', line: '/title ' })
      // core 的语义：handler 出错 → command/done kind:'error' + execute **不抛**（settle）
      expect(res.status).toBe(200)
      expect(String(res.body.message)).toContain('不能为空')
      const log = await EventLog.restore(join(sessionsDirOf(home), 'c4.jsonl'))
      const done = log.snapshot().find((e) => e.type === 'command/done') as { outcome: { kind: string } }
      expect(done.outcome.kind).toBe('error')
    } finally {
      await h.close()
    }
  })
})
