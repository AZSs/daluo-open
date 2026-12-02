import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { 预算收尾事实, 预算预警帧 } from '../src/chat-routes.ts'

/**
 * 时长预算可观测性的 **HTTP 面**（`spec/budget-duration-observability.md`，2026-12-02，下游审查清单 #6）：
 * 走 HTTP 的编排器此前连 `stopReason` 都拿不到。这里用一次真实的 `/chat`（强制 `budget-turns` 停止）钉结果字段，
 * `/live` 的预警帧与 done 帧用纯函数 + 源码级接线钉住。
 */

const TOKEN = 't'.repeat(40)
const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 每次都回一个工具调用的 mock：模型永不自己收手 ⇒ 预算是唯一的停因。 */
function 工具循环mock(计数: { n: number }): LlmClient {
  const fetchMock = vi.fn(async () => {
    计数.n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: { role: 'assistant', content: null, tool_calls: [{ id: `c${计数.n}`, type: 'function', function: { name: 'read', arguments: '{"path":"nope.txt"}' } }] },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

describe('时长预算可观测性的 HTTP 面（spec/budget-duration-observability.md）', () => {
  it('[AC-5] ★ POST /chat（非流式）结果带 stopReason / turns / elapsedMs；没发生的 budgetMs / budgetOverrunMs 不出现', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-budget-obs-'))
    dirs.push(cwd)
    const 计数 = { n: 0 }
    const server = createDaluoServer({
      llm: 工具循环mock(计数), cwd, guardian: false, configHome: join(cwd, 'cfg'), launchToken: TOKEN,
      env: { DALUO_SESSION_MAX_TURNS: '1' }, // 没设时长预算 ⇒ 不该出现 budgetMs
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      const res = await fetch(`${base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ prompt: '读一个文件' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as Record<string, unknown>
      expect(body.stopReason, '走 HTTP 的编排器此前只能解析 reply 文本').toBe('budget-turns')
      expect(body.turns).toBe(1)
      expect(typeof body.elapsedMs, '实际墙钟').toBe('number')
      expect(body.elapsedMs as number).toBeGreaterThanOrEqual(0)
      expect('budgetMs' in body, '没设时长预算 ⇒ 不写 0、不出现').toBe(false)
      expect('budgetOverrunMs' in body).toBe(false)
      // 请求次数不在此钉：完成契约等 step 可能再发一次请求；本条钉的是**停止原因与输出字段**
      expect(计数.n).toBeGreaterThanOrEqual(1)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('[AC-6] ★ /live 的预警帧形状固定；done 帧带 stopReason / elapsedMs；派发真的把 runner 的预警接到广播上', async () => {
    expect(预算预警帧({ limitMs: 1000, elapsedMs: 850, remainingMs: 150, threshold: 0.8 }))
      .toEqual({ budget: { kind: 'warning', limitMs: 1000, elapsedMs: 850, remainingMs: 150, threshold: 0.8 } })
    expect(预算收尾事实({ stopReason: 'budget-time', elapsedMs: 1500 })).toEqual({ stopReason: 'budget-time', elapsedMs: 1500 })
    expect(预算收尾事实({}), '没发生的不出现').toEqual({})
    const src = await (await import('node:fs/promises')).readFile(new URL('../src/chat-routes.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/onBudgetWarning: \(warning: BudgetTimeWarning\) => \{[\s\S]{0,160}deps\.live\.broadcast\(chatLogFile, 预算预警帧\(warning\)\)/)
    expect(src).toMatch(/收尾事实 = 预算收尾事实\(result\)/)
    // 非流式也接预警（2026-12-02 对抗审查：/live 按会话订阅，与请求是否流式无关）
    expect(src, 'onBudgetWarning 不许再被 `streamed ? … : {}` 包住').not.toMatch(/streamed\s*\?\s*\{\s*onBudgetWarning/)
    // 异常路径也要填收尾事实（否则页面收到 {done:true} 不知道跑了多久）
    expect(src).toMatch(/收尾事实 \?\?= \{ elapsedMs: Math\.max\(0, Date\.now\(\) - 本轮起点\) \}/)
    expect(src).toMatch(/\{ done: true, \.\.\.\(dropped > 0 \? \{ dropped \} : \{\}\), \.\.\.\(收尾事实 \?\? \{\}\) \}/)
  })
})
