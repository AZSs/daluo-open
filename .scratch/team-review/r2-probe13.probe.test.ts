import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../packages/core/src/llm/client.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { setPeersDir } from '../../packages/core/src/agent/team/peer.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  setPeersDir(undefined)
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]) {
  let n = 0
  const fetchMock = async () => {
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm }
}
const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall => ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

describe('r2 探针 13：成员产出超预算', () => {
  it('W1 peer 回复 60k → Root 的 spawn tool/result 被预算成?', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-budget-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const big = 'X'.repeat(60_000)
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'big', prompt: 'p' })] },
      { content: big },
      { content: '汇总' },
    ])
    const d = new Context()
    await new AgentRunner().run({
      prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true,
      toolResultsDir: join(dir, 'results'),
    })
    const log = await EventLog.restore(logFile)
    const tr = log.snapshot().filter((e) => e.type === 'tool/result').map((e) => String((e as { output: unknown }).output))
    console.log('W1 tool/result 长度', tr.map((s) => s.length))
    console.log('W1 头 200', JSON.stringify(tr[0]?.slice(0, 200)))
    console.log('W1 尾 200', JSON.stringify(tr[0]?.slice(-200)))
    const peer = await EventLog.restore(join(dir, 'peers', 'big.jsonl'))
    console.log('W1 peer 会话里 assistant 全文长度', peer.state.messages.filter((m) => m.role === 'assistant').map((m) => m.content.map((p) => (p.type === 'text' ? p.text.length : 0)).reduce((a, b) => a + b, 0)))
    await d.fiber.dispose()
  })
})
