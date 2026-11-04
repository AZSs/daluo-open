import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog, LlmClient, buildThread } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 「完全放开」= 全部放行（用户 2026-11-04 定稿，`spec/permission-response.md` 演进节）：
 * 会话档 danger-full 时**不跑** Guardian 审查；低档时 Guardian 照审，`review` 走页面审批通道问人
 * （不再是「需人工 review」变一条 error——Web 里根本没有人可问）。
 *
 * 两条都从**真 HTTP /chat + 真事件日志**验，不 mock 决策点本身：要证的是「服务端把会话档接到了
 * Guardian 的 enabled/confirm 上」，不是「Guardian 函数会返回什么」。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-guardian-profile-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 主 LLM：先调一次 bash（echo GUARD-OK），之后文本收尾。 */
function 主LLM(): LlmClient {
  let calls = 0
  const fetchMock = vi.fn(async () => {
    const toolCall = calls === 0
    calls += 1
    return new Response(JSON.stringify({
      choices: [toolCall
        ? { index: 0, finish_reason: 'tool_calls', message: {
            role: 'assistant', content: null,
            tool_calls: [{ id: 'call_guard', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo GUARD-OK' }) } }],
          } }
        : { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '已处理' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

/** 审查 LLM：永远回 review（「拿不准，交给人」——正是用户在真机上被卡住的那一态）。固定 count 让判据能读「审了几次」。 */
function 审查LLM(): { llm: LlmClient; calls: () => number } {
  let calls = 0
  const fetchMock = vi.fn(async () => {
    calls += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: {
        role: 'assistant',
        content: JSON.stringify({ outcome: 'review', reason: '执行本地 TypeScript 脚本可能产生未知副作用或泄露数据，需人工确认脚本内容安全。' }),
      } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch), calls: () => calls }
}

interface Harness { base: string; cookie: string; close: () => Promise<void> }
async function startServer(opts: {
  cwd: string
  llm: LlmClient
  guardian: LlmClient
  profile?: 'read-only' | 'workspace' | 'danger-full'
  askTimeoutMs?: number
}): Promise<Harness> {
  const server = createDaluoServer({
    llm: opts.llm,
    cwd: opts.cwd,
    guardian: opts.guardian,
    ...(opts.profile !== undefined ? { profile: opts.profile } : {}),
    ...(opts.askTimeoutMs !== undefined ? { askTimeoutMs: opts.askTimeoutMs } : {}),
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

const post = (h: Harness, path: string, body: unknown): Promise<Response> =>
  fetch(`${h.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body) })

/** 有界等会话日志里出现 ask/requested（不猜 tick；append 带 fsync）。 */
async function waitForAsk(file: string): Promise<string> {
  for (let i = 0; i < 400; i += 1) {
    const text = await readFile(file, 'utf8').catch(() => '')
    for (const line of text.split('\n')) {
      if (!line.includes('"ask/requested"')) continue
      try {
        const parsed = JSON.parse(line) as { id?: string }
        if (typeof parsed.id === 'string') return parsed.id
      } catch {
        // 末行可能正写到一半：跳过
      }
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('waitForAsk 超时：ask/requested 没落盘')
}

/** 读会话日志 → thread 投影里那次 bash 调用的状态（`running/done/error` + 输出原文）。 */
async function bash调用(dir: string, session: string): Promise<{ state: string; output: unknown }> {
  const log = await EventLog.restore(join(dir, '.daluo', 'sessions', session))
  const 调用 = buildThread(log.snapshot()).turns.flatMap((t) => t.toolCalls).find((c) => c.toolName === 'bash')
  expect(调用, 'thread 投影里应有一次 bash 调用').toBeDefined()
  return { state: 调用!.state, output: 调用!.output }
}

describe('「完全放开」与 Guardian（用户 2026-11-04：完全权限就是全部放行）', () => {
  it('★ 缺省档 danger-full：Guardian **一次都不跑**，命令直接执行', async () => {
    const dir = await tempDir()
    const 审查 = 审查LLM()
    const h = await startServer({ cwd: dir, llm: 主LLM(), guardian: 审查.llm })
    try {
      const session = 's-guard-danger.jsonl'
      const res = await post(h, '/chat', { prompt: '跑命令', logFile: session })
      expect(res.status).toBe(200)
      expect(审查.calls(), '完全放开 ⇒ 不做 LLM 审查（审了就是「完全放开却仍被拦」的旧现场）').toBe(0)
      const 调用 = await bash调用(dir, session)
      expect(调用.state).toBe('done')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 低档 workspace：Guardian 照审，review 走审批通道问人——「允许」后命令真的执行', async () => {
    const dir = await tempDir()
    const 审查 = 审查LLM()
    const h = await startServer({ cwd: dir, llm: 主LLM(), guardian: 审查.llm, profile: 'workspace' })
    try {
      const session = 's-guard-workspace.jsonl'
      const file = join(dir, '.daluo', 'sessions', session)
      const chat = post(h, '/chat', { prompt: '跑命令', logFile: session })
      const askId = await waitForAsk(file)
      const answer = await post(h, '/answer', { session, id: askId, allow: true })
      expect(answer.status).toBe(200)
      expect((await chat).status).toBe(200)
      expect(审查.calls(), '低档必须真的审一次').toBeGreaterThan(0)
      const 调用 = await bash调用(dir, session)
      expect(调用.state).toBe('done')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 低档 workspace：没人应答 → 按拒绝收尾（fail-safe 不破），命令没被执行', async () => {
    const dir = await tempDir()
    const 审查 = 审查LLM()
    const h = await startServer({ cwd: dir, llm: 主LLM(), guardian: 审查.llm, profile: 'workspace', askTimeoutMs: 300 })
    try {
      const session = 's-guard-timeout.jsonl'
      const res = await post(h, '/chat', { prompt: '跑命令', logFile: session })
      expect(res.status).toBe(200)
      const 调用 = await bash调用(dir, session)
      expect(调用.state).toBe('error')
      expect(JSON.stringify(调用.output)).toContain('Guardian')
    } finally {
      await h.close()
    }
  }, 60_000)
})
