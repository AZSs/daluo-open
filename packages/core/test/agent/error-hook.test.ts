import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/** on/error 接线（spec/scheduler.md §5 + decision-points）：LLM 错误经 on/error，plugin 可吞/放。 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-err-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('on/error 接线', () => {
  it('LLM 抛错 + on/error listener handled → run 正常结束（吞错）', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('llm down')
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const decision = new Context()
    // plugin 吞掉 LLM 错误
    decision.on('on/error', () => ({ kind: 'handled' as const }))

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: 'hi', sessionId: 's1', logFile: await tempLogFile(), llm, decision,
    })

    // 吞错后 run 正常结束（reply 空——本 request 无产物）
    expect(result.logFile).toBeTruthy()
    await decision.fiber.dispose()
  })

  it('LLM 抛错 + 无 on/error listener → 默认 propagate 上抛', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('llm down')
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const decision = new Context() // 无 on/error listener

    const runner = new AgentRunner()
    await expect(
      runner.run({ prompt: 'hi', sessionId: 's1', logFile: await tempLogFile(), llm, decision }),
    ).rejects.toThrow(/llm down/)
    await decision.fiber.dispose()
  })
})
