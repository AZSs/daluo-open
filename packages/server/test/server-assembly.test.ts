import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog, LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * server 装配补齐（spec/agent-complete.md G7/G8）：
 * 此前 server 只挂 policy——无 toolResultsDir（大输出不落盘 → agent 无法 read 续读）、
 * 无 guardian、无记忆、无 session_search、无 compact → 是**降级 agent**，与 CLI 行为不一致。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-srv-g8-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  // 注：不再用 rm 的 maxRetries——Windows 上其退避是指数级（实测 10 次重试要 34s，直接吊死 hook）。
  // sqlite 句柄现在由 server 'close' 释放（server.ts），删目录不再撞 EBUSY。
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按序返回响应的 mock LLM（支持 tool_calls）。 */
function mockLlm(responses: { content?: string | null; toolCalls?: { id: string; name: string; args: unknown }[] }[]) {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls
            ? {
                tool_calls: r.toolCalls.map((tc) => ({
                  id: tc.id,
                  type: 'function',
                  function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                })),
              }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return llm
}

/**
 * 起服务并**先走一次真实 /auth**（spec/web-transport.md）：这些用例验的是装配行为，
 * 不该被授权挡住——但也不给它「关掉认证」的开关（那个开关本身就是漏洞）。
 * 回调拿到的 `base` 已带一个「自动附 cookie」的 fetch 语义：见 `postChat`/`getJson`。
 */
async function withServer(
  llm: LlmClient,
  cwd: string,
  fn: (base: string, af: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>,
  opts: Partial<Parameters<typeof createDaluoServer>[0]> = {},
): Promise<void> {
  const server = createDaluoServer({ llm, cwd, ...opts })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`
  try {
    const auth = await fetch(`${base}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: server.launchToken }),
    })
    if (auth.status !== 200) throw new Error(`测试前置失败：/auth → ${auth.status}`)
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const af = (path: string, init: RequestInit = {}): Promise<Response> =>
      fetch(`${base}${path}`, {
        ...init,
        headers: { ...((init.headers as Record<string, string> | undefined) ?? {}), cookie },
      })
    await fn(base, af)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function postChat(
  af: (path: string, init?: RequestInit) => Promise<Response>,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await af('/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

describe('G7 工具结果落盘根', () => {
  it('缺省给出 toolResultsDir（大输出可落盘 → agent 能 read 续读）', async () => {
    const cwd = await tempDir()
    // 让 agent 产生超大输出：read_file 一个超长文件（超预算 → 落盘 stub）
    const big = join(cwd, 'big.txt')
    await writeFile(big, 'x'.repeat(300_000), 'utf8')

    const llm = mockLlm([
      { toolCalls: [{ id: 'c1', name: 'read_file', args: { path: big } }] },
      { content: '读完了' },
    ])
    await withServer(llm, cwd, async (base, af) => {
      const { json } = await postChat(af, { prompt: '读大文件' })
      expect(json.reply).toBe('读完了')
      // 落盘产物目录已创建（overflow 产物）
      const { readdir } = await import('node:fs/promises')
      const entries = await readdir(join(cwd, '.daluo', 'tool-results')).catch(() => [])
      expect(entries.length).toBeGreaterThan(0)
    })
  })
})

describe('与 CLI/MCP 同源装配（消除 server 手写装配的漂移）', () => {
  it('★ 按 DALUO_LSP_SERVERS 挂 lsp 工具（此前 HTTP 侧完全没有——手写 buildTools 漏了）', async () => {
    const cwd = await tempDir()
    // 工具面在 LLM 请求体里可观测：捕获每次请求带去的工具名
    const seenTools: string[][] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: { function: { name: string } }[] }
      seenTools.push((body.tools ?? []).map((t) => t.function.name))
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
      }), { status: 200 })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
    const prev = process.env.DALUO_LSP_SERVERS
    // 真 command（不 spawn：createLspAssembly 是惰性的，工具先挂上）
    process.env.DALUO_LSP_SERVERS = JSON.stringify([{ command: process.execPath, args: ['-e', 'process.stdin.resume()'], extensions: ['.ts'] }])
    try {
      await withServer(llm, cwd, async (base, af) => {
        const res = await postChat(af, { prompt: '打个招呼' })
        expect(res.status).toBe(200)
      })
    } finally {
      if (prev === undefined) delete process.env.DALUO_LSP_SERVERS
      else process.env.DALUO_LSP_SERVERS = prev
    }
    expect(seenTools[0]).toContain('lsp') // 与 CLI 同一份装配 → env 配了就该挂
    expect(seenTools[0]).toContain('read_file') // 基线工具仍在
  })
})

describe('G8 装配补齐（不再降级）', () => {
  it('记忆工具可用：remember 后能被 recall（跨请求持久）', async () => {
    const cwd = await tempDir()
    const llm = mockLlm([
      // 第 1 次请求：remember
      { toolCalls: [{ id: 'c1', name: 'remember', args: { key: 'k1', content: '项目用 pnpm' } }] },
      { content: '记住了' },
      // 完成契约（spec/a2-plan-goal.md A2b-2/3）：remember 是实际动作 → 必须显式声明完成，否则 run 追加提醒
      { toolCalls: [{ id: 'c3', name: 'goal', args: { operation: 'update', status: 'completed' } }] },
      { content: '记住了' },
      // 第 2 次请求：recall（只读，无动作 → 不触发声明要求）
      { toolCalls: [{ id: 'c2', name: 'recall', args: { query: 'pnpm' } }] },
      { content: 'pnpm 是包管理器' },
    ])
    await withServer(llm, cwd, async (base, af) => {
      const a = await postChat(af, { prompt: '记住项目用 pnpm' })
      expect(a.json.reply).toBe('记住了')
      // 记忆落盘
      const mem = await readFile(join(cwd, '.daluo', 'memory.jsonl'), 'utf8').catch(() => '')
      expect(mem).toContain('pnpm')
      const b = await postChat(af, { prompt: '用什么包管理器' })
      expect(b.json.reply).toBe('pnpm 是包管理器')
    })
  })

  it('session_search 工具可用（可检索历史会话）', async () => {
    const cwd = await tempDir()
    const llm = mockLlm([
      { toolCalls: [{ id: 'c1', name: 'session_search', args: { query: '部署' } }] },
      { content: '找到了' },
    ])
    await withServer(llm, cwd, async (base, af) => {
      const { json } = await postChat(af, { prompt: '找一下部署讨论' })
      expect(json.reply).toBe('找到了') // 工具存在且调用未报「未注册」
    })
  })

  it('guardian 审查生效：高风险工具被执行前审查（deny 则真被拦）', async () => {
    const cwd = await tempDir()
    const target = join(cwd, 'x.txt')
    // guardian 用 LLM 审查；mock 第 1 次响应给审查结果 deny，第 2 次给正常回答
    let call = 0
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      call += 1
      const body = init?.body ? String(init.body) : ''
      // 审查请求（guardian 的 prompt 特征）→ 回 deny
      if (body.includes('审查') || body.includes('guardian')) {
        return new Response(JSON.stringify({
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'deny' } }],
        }), { status: 200 })
      }
      void url
      // 正常 agent 响应：调 write_file
      if (call === 1) {
        return new Response(JSON.stringify({
          choices: [{
            index: 0, finish_reason: 'tool_calls',
            message: {
              role: 'assistant', content: null,
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: target, content: '写入' }) } }],
            },
          }],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '结束了' } }],
      }), { status: 200 })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

    await withServer(llm, cwd, async (base, af) => {
      await postChat(af, { prompt: '写文件' })
      // 若 guardian 生效且 deny，文件不应被写入
      const written = await readFile(target, 'utf8').catch(() => undefined)
      expect(written).toBeUndefined()
    })
  })

  it('compact 预算生效：超预算长会话仍能完成（长会话自愈）', async () => {
    const cwd = await tempDir()
    const llm = mockLlm([{ content: '答一' }, { content: '答二' }])
    await withServer(llm, cwd, async (base, af) => {
      const { status } = await postChat(af, { prompt: 'x'.repeat(1000) })
      expect(status).toBe(200)
    })
  })

  it('askUser 接缝：policy ask 命中 → 通道被调；用户拒则工具不执行', async () => {
    const cwd = await tempDir()
    const envPath = join(cwd, '.env')
    const askUser = vi.fn(async () => false) // 用户拒绝
    const llm = mockLlm([
      { toolCalls: [{ id: 'c1', name: 'write_file', args: { path: envPath, content: 'S=1' } }] },
      { content: '被拒了' },
    ])
    await withServer(
      llm,
      cwd,
      async (base, af) => {
        await postChat(af, { prompt: '写 .env' })
        expect(askUser).toHaveBeenCalled() // 确认通道真被调
        const written = await readFile(envPath, 'utf8').catch(() => undefined)
        expect(written).toBeUndefined() // 用户拒 → 未写
      },
      // 缺省 policy 无 ask 规则（需显式配）；这里配 .env 为 ask 目标
      { askUser, policyAsk: { paths: ['.env'] } },
    )
  })

  // 2026-09-15（M2-12）：服务端**缺省装内建审批通道**（spec/ask-channel.md 决策 3），
  // 于是「无通道 → 立刻拒」变成「**没人答 → 超时按拒绝**」——**fail-safe 的结果不变（不放行）**，
  // 变的是延迟（从瞬时变成有界等待）。本用例随之改成断言新语义：超时收紧到 300ms，
  // 断言①文件没写 ②日志里留下 `reason:'timeout'` 的痕迹（可审计，而不是无声拒绝）。
  it('命中 ask 规则 + 没人应答 → 超时按拒绝（fail-safe 不放行；延迟由 askTimeoutMs 界定）', async () => {
    const cwd = await tempDir()
    const envPath = join(cwd, '.env')
    const llm = mockLlm([
      { toolCalls: [{ id: 'c1', name: 'write_file', args: { path: envPath, content: 'S=1' } }] },
      { content: '没通道' },
    ])
    await withServer(
      llm,
      cwd,
      async (base, af) => {
        await postChat(af, { prompt: '写 .env' })
        const written = await readFile(envPath, 'utf8').catch(() => undefined)
        expect(written).toBeUndefined() // 没人答 → 拒（不静默放行）
        // 拒这件事本身留痕（M2-12 的落盘）：不是无声拒绝，审计看得到
        const sessions = await readdir(join(cwd, '.daluo', 'sessions'))
        const log = await EventLog.restore(join(cwd, '.daluo', 'sessions', sessions[0]!))
        expect(log.snapshot().find((e) => e.type === 'ask/answered')).toMatchObject({ reason: 'timeout', allow: false })
      },
      { policyAsk: { paths: ['.env'] }, askTimeoutMs: 300 },
    )
  })
})
