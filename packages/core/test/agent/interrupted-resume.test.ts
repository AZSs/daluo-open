import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { CloseInterruptedTurnResult } from '../../src/session/recovery.ts'

/**
 * **续跑时把上一回合没跑完的调用摆到人类面前**（`TODO.md` 的 `G3-16`；上游 `C§5.4`/`C§11.4`：
 * gemini `/restore` 会「重新提出原来那个工具调用」，让你选**重跑 / 修改 / 忽略**）。
 *
 * 勘察（本片的关键判断）：**模型侧的那半早就有** —— P0-5 把悬空调用闭合为「结果未知」并注入中断提示，
 * 而那条 assistant 消息（含 `tool_calls` 与**原参数**）本来就留在请求里 ⇒ 模型自己就能重跑/改参数。
 * **缺的是人类面**：用户看不见「上一轮到底是哪次调用没跑完、参数是什么」，于是「选重跑/修改/忽略」无从谈起
 * （进程崩溃那种场景更糟：用户根本不在场）。
 *
 * 本片补的就是这条缝：`RunInput.onInterruptedTurn`（**只在真闭合过时**回调；幂等 no-op 不吵）
 * ——入口据此把调用摊给用户（CLI stderr / MCP warning / server warn）。
 */

const ISO = '2026-10-13T00:00:00.000Z'
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-intr-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

function stubLlm(): LlmClient {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '回应' } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

/** 造一份**被中断**的日志：assistant 声明了 tool-call，事件到此为止（工具没跑完/进程崩了）。 */
async function tornLogFile(dir: string): Promise<string> {
  const file = join(dir, 's.jsonl')
  const log = await EventLog.create(file)
  await log.append({ sessionId: 's1', seq: 1, ts: ISO, type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: ISO, type: 'message/user', content: '把 a.txt 改成 v2' })
  await log.append({
    sessionId: 's1', seq: 3, ts: ISO, type: 'message/assistant',
    content: [{ type: 'tool-call', toolCallId: 'c-edit', toolName: 'edit', input: { path: '/tmp/a.txt', old_string: 'v1', new_string: 'v2' } }],
  })
  return file
}

describe('续跑：上一回合没跑完的调用要摆到人类面前（G3-16）', () => {
  it('★ 真跑一轮收尾：onInterruptedTurn 收到**原调用（含原参数）**', async () => {
    const dir = await tempDir()
    const logFile = await tornLogFile(dir)
    const info: CloseInterruptedTurnResult[] = []
    const decision = new Context()

    await new AgentRunner().run({
      prompt: '继续', sessionId: 's1', logFile, llm: stubLlm(), decision,
      onInterruptedTurn: (r) => info.push(r),
    })

    expect(info).toHaveLength(1)
    expect(info[0]!.calls).toEqual([
      { toolCallId: 'c-edit', toolName: 'edit', input: { path: '/tmp/a.txt', old_string: 'v1', new_string: 'v2' }, started: false },
    ])
    // 三条出口的事实基础都在（调用名 + 参数）——至于怎么选由用户定
    expect(info[0]!.closedToolNames).toEqual(['edit'])
    await decision.fiber.dispose()
  })

  it('★ 幂等：同一份日志再跑一轮（已闭合）⇒ 零回调（不吵）', async () => {
    const dir = await tempDir()
    const logFile = await tornLogFile(dir)
    const decision = new Context()
    const runner = new AgentRunner()

    await runner.run({ prompt: '继续', sessionId: 's1', logFile, llm: stubLlm(), decision })
    const 第二次: CloseInterruptedTurnResult[] = []
    await runner.run({
      prompt: '再来', sessionId: 's1', logFile, llm: stubLlm(), decision,
      onInterruptedTurn: (r) => 第二次.push(r),
    })

    expect(第二次).toEqual([])
    await decision.fiber.dispose()
  })

  it('正控：干净会话（没有悬空调用）⇒ 零回调', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 'clean.jsonl')
    const decision = new Context()
    const 回调 = vi.fn()

    await new AgentRunner().run({
      prompt: '你好', sessionId: 's1', logFile, llm: stubLlm(), decision, onInterruptedTurn: 回调,
    })

    expect(回调).not.toHaveBeenCalled()
    await decision.fiber.dispose()
  })
})
