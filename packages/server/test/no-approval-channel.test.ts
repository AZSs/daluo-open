import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog, LlmClient, buildThread } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `L-01`：IM 渠道**没有审批 UI**，所以请求带 `noApprovalChannel: true`。
 *
 * 这条要证的是「真的不挂通道」：服务端不再装默认 `askUser`/`askPermission` ⇒
 * `permission-ask-flow` 的 fail-safe 分支**立即**命中（带 `无通道拒绝标记`），
 * 而不是挂 5 分钟等一个永远不会来的 `/answer`，最后记成"用户拒绝"。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-no-approval-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 主 LLM：先调一次 bash，之后文本收尾。 */
function 主LLM(): LlmClient {
  let calls = 0
  const fetchMock = vi.fn(async () => {
    const toolCall = calls === 0
    calls += 1
    return new Response(
      JSON.stringify({
        choices: [
          toolCall
            ? {
                index: 0,
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    { id: 'call_a', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo SHOULD-NOT-RUN' }) } },
                  ],
                },
              }
            : { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '已处理' } },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

/** 审查 LLM：永远 review ⇒ 一定会去要审批。 */
function 审查LLM(): LlmClient {
  const fetchMock = vi.fn(async () =>
    new Response(
      JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ outcome: 'review', reason: '可能产生副作用' }) } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  )
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

interface Harness { base: string; cookie: string; close: () => Promise<void> }
async function startServer(cwd: string): Promise<Harness> {
  const server = createDaluoServer({ llm: 主LLM(), cwd, guardian: 审查LLM(), profile: 'workspace' })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

describe('noApprovalChannel（IM 渠道没有审批 UI）', () => {
  it('★ 需要审批 ⇒ 立即 fail-safe 拒绝、命令没执行，响应带 deniedWithoutChannel', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      const session = 's-no-approval.jsonl'
      const 起 = Date.now()
      const res = await fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '跑命令', logFile: session, noApprovalChannel: true }),
      })
      const 用时 = Date.now() - 起
      expect(res.status).toBe(200)
      const body = (await res.json()) as { deniedWithoutChannel?: number }
      expect(body.deniedWithoutChannel ?? 0, '没有通道 ⇒ 拒了几次要报出来').toBeGreaterThan(0)
      // 没有这个标记时会挂 askTimeoutMs（缺省 5 分钟）再按"用户拒绝"收尾
      expect(用时, '无审批通道不该等超时').toBeLessThan(30_000)

      const log = await EventLog.restore(join(dir, '.daluo', 'sessions', session))
      const 调用 = buildThread(log.snapshot()).turns.flatMap((t) => t.toolCalls).find((c) => c.toolName === 'bash')
      expect(调用?.state).toBe('error')
      expect(JSON.stringify(调用?.output)).toContain('无交互通道')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 不传这个标记 ⇒ 既有行为不变（有通道：照旧挂起等 /answer）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      const session = 's-with-channel.jsonl'
      const chat = fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '跑命令', logFile: session }),
      })
      // 有通道时它不会立刻返回：等到日志里出现 ask/requested 再断言"还在等"
      const 文件 = join(dir, '.daluo', 'sessions', session)
      let 有ask = false
      for (let i = 0; i < 200 && !有ask; i++) {
        const { readFile } = await import('node:fs/promises')
        const text = await readFile(文件, 'utf8').catch(() => '')
        有ask = text.includes('"ask/requested"')
        if (!有ask) await new Promise((r) => setTimeout(r, 25))
      }
      expect(有ask, '缺省装配应装通道（问题落成事件等 /answer）').toBe(true)
      // 收尾：中断这条会挂着的请求，避免测试端口关不掉
      await fetch(`${h.base}/interrupt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ session }),
      })
      await chat.catch(() => undefined)
    } finally {
      await h.close()
    }
  }, 60_000)
})
