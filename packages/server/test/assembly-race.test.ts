import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 工具装配的懒初始化竞态（进程最初两个并发请求各建一份 assembly——
 * 先建的那份资源 sqlite 句柄/MCP 连接泄漏，只有后写的那个会被 close 释放）。
 *
 * 判据：对 `assembleTools` 计数（包一层带延迟的 mock：延迟给并发请求留出
 * 同时进懒初始化分支的窗口），断言并发请求下**只装配一次**。
 * 单独成文件：`vi.mock('@daluo/core')` 是文件级的，别污染其它用例的真实装配。
 */

const probe = vi.hoisted(() => ({ assembleCalls: 0 }))

vi.mock('@daluo/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@daluo/core')>()
  return {
    ...actual,
    // 包一层：计数 + 80ms 延迟（没有延迟的话两个请求未必同时进懒初始化分支，竞态测不出来）
    assembleTools: vi.fn(async (input: Parameters<typeof actual.assembleTools>[0]) => {
      probe.assembleCalls += 1
      await new Promise((r) => setTimeout(r, 80))
      return actual.assembleTools(input)
    }),
  }
})

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-asm-race-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(): LlmClient {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
  }), { status: 200 }))
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

describe('toolsAssembly 懒初始化竞态', () => {
  it('★ 并发请求只装配一次（`??=` 跨 await 非原子——缓存 promise 而不是结果）', async () => {
    const cwd = await tempDir()
    const server = createDaluoServer({ llm: mockLlm(), cwd })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address() as AddressInfo
    const base = `http://127.0.0.1:${addr.port}`
    try {
      const auth = await fetch(`${base}/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: server.launchToken }),
      })
      if (auth.status !== 200) throw new Error(`测试前置失败：/auth → ${auth.status}`)
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      // 两个并发 /chat：进程最初的请求（assembly 还没建好）
      const pair = await Promise.all([1, 2].map((i) =>
        fetch(`${base}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', cookie },
          body: JSON.stringify({ prompt: `p${i}`, sessionId: `race_${i}` }),
        })))
      for (const res of pair) expect(res.status).toBe(200) // 都成功（不只是第一个）
      expect(probe.assembleCalls).toBe(1) // ★ 只装配一次；旧实现在这里计数为 2
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
