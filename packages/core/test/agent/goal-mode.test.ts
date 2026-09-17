import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 目标模式（`spec/a2-plan-goal.md` 演进，2026-09-16 改判）：**用户显式开启、缺省关**。
 *
 * 改判的理由是三家上游的实读（都在那份演进节里）：
 * - codex：`create_goal` 的描述明写 *only when explicitly requested… **do not infer goals from ordinary tasks***，
 *   且"别停"的续跑**只在有 Active goal 时**注入；
 * - dsh：round-driver 也只在 goal `armed` 时才续跑；
 * - claudecode：**根本没有 goal 对象**（只有清单），那套"必须先独立验证"的重机制对外部用户默认关。
 *
 * 而 daluo 此前是"缺省开 + **执行过任何非只读工具**就要求表态（bash 也算）+ **harness 代建目标**"——
 * 用户实测反馈：随手问一句、或只让它跑条命令看看，都会被套上目标并收到"你还没声明完成"的纠正。
 *
 * 这组判据钉住改判后的两条：
 * ①**缺省**：工具面里没有 `goal`（连它的行为指引一起下线），跑了命令也**不会冒出 goal 事件**；
 * ②**开了才有**：`requireGoalCompletion: true` 时 `goal` 工具在工具面里（行为指引随之注入）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-goalmode-'))
  dirs.push(dir)
  return dir
}

/** 假 provider：记下每次请求的工具名清单（这就是"工具面里有没有 goal"的观测点）。 */
function capturingLlm(seen: string[][]): LlmClient {
  const impl = (async (_url: string, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: Array<{ function: { name: string } }> }
    seen.push((body.tools ?? []).map((t) => t.function.name))
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
}

describe('目标模式缺省关（用户显式开启）', () => {
  it('★ 缺省：工具面里**没有** goal（行为指引随之不注入）', async () => {
    const dir = await tempDir()
    const seen: string[][] = []
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()
    await runner.run({ prompt: '随便问一句', sessionId: 's1', logFile, llm: capturingLlm(seen), decision })
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[0], '缺省不该给模型 goal 工具').not.toContain('goal')
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 显式开启：工具面里**有** goal', async () => {
    const dir = await tempDir()
    const seen: string[][] = []
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()
    await runner.run({ prompt: '随便问一句', sessionId: 's1', logFile, llm: capturingLlm(seen), decision, requireGoalCompletion: true })
    expect(seen[0], '开了就该有').toContain('goal')
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 缺省下"动过手"（跑命令）**不会冒出 goal 事件**（代建已删——这正是用户报的那件事）', async () => {
    const dir = await tempDir()
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    // 第一轮要一次 bash 调用，第二轮收尾（假 provider 按"拿到工具结果没有"决定）
    const impl = (async (_url: string, init?: { body?: unknown }) => {
      const body = String(init?.body ?? '')
      const hasResult = body.includes('"role":"tool"')
      const message = hasResult
        ? { role: 'assistant', content: '跑完了。' }
        : { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo hi' }) } }] }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: hasResult ? 'stop' : 'tool_calls', message }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const runner = new AgentRunner()
    const out = await runner.run({
      prompt: '跑条命令看看', sessionId: 's1', logFile, decision,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl),
    })
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'goal/set'), '缺省下不该有任何目标事件').toEqual([])
    expect(out.stopReason, '也不该因为"没表态"被标成 goal-incomplete').not.toBe('goal-incomplete')
    await decision.fiber.dispose()
  }, 60_000)
})
