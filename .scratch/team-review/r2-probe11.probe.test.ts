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

describe('r2 探针 11：毒化链在同 run 内的影响 + X1 事件明细', () => {
  it('Y1 空名 spawn 之后，同一 run 里合法 spawn 是否还能成功', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-y1-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: '', prompt: 'p' })] },
      { toolCalls: [call('c2', 'spawn_teammate', { name: 'ok', prompt: 'p' })] },
      { content: 'ok 完成' },
      { content: '汇总' },
    ])
    const d = new Context()
    let err = ''
    try {
      const r = await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true })
      console.log('Y1 run 存活 reply =', r.reply)
    } catch (e) {
      err = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    }
    console.log('Y1 error =', err)
    const log = await EventLog.restore(logFile)
    console.log('Y1 事件明细', JSON.stringify(log.snapshot().map((e) => [e.seq, e.type])))
    console.log('Y1 tool/result 输出', JSON.stringify(log.snapshot().filter((e) => e.type === 'tool/result').map((e) => String((e as { output: unknown }).output).slice(0, 160))))
    console.log('Y1 members', JSON.stringify(log.state.team.members))
    await d.fiber.dispose()
  })

  it('Y2 空名 spawn 之后，同 run 里 todo_write / goal 是否失效', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-y2-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: '', prompt: 'p' })] },
      { toolCalls: [call('c2', 'todo_write', { todos: [{ id: 't', content: 'x', status: 'pending' }] })] },
      { content: '结束' },
    ])
    const d = new Context()
    let err = ''
    try {
      const r = await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true })
      console.log('Y2 run 存活 reply =', r.reply)
    } catch (e) {
      err = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    }
    console.log('Y2 error =', err)
    const log = await EventLog.restore(logFile)
    console.log('Y2 事件明细', JSON.stringify(log.snapshot().map((e) => [e.seq, e.type])))
    console.log('Y2 todos 是否落盘', JSON.stringify(log.state.todos))
    console.log('Y2 tool/result', JSON.stringify(log.snapshot().filter((e) => e.type === 'tool/result').map((e) => String((e as { output: unknown }).output).slice(0, 140))))
    await d.fiber.dispose()
  })
})
