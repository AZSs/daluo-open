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

describe('r2 E2E 并行 team 工具（真实 tool-dispatch Promise.all 路径）', () => {
  it('D1 同一轮两个 team_task_create → 任务 id 撞号、丢一个', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-dup-'))
    dirs.push(dir)
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'team_task_create', { subject: 'A' }), call('c2', 'team_task_create', { subject: 'B' })] },
      { content: '完成' },
    ])
    const d = new Context()
    await new AgentRunner().run({ prompt: '并行建两任务', sessionId: 'l', logFile, llm, decision: d, enableTeam: true })
    const log = await EventLog.restore(logFile)
    console.log('D1 board', JSON.stringify(log.state.team.tasks.map((t) => [t.id, t.subject])))
    console.log('D1 tool/result 里两条工具回报', JSON.stringify(log.snapshot().filter((e) => e.type === 'tool/result').map((e) => (e as { output: unknown }).output)))
    await d.fiber.dispose()
  })

  it('D2 同一轮两条 claim 同任务（CAS 同时刻）→ 双成功', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-claim-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'team_task_create', { subject: 'S' })] },
      { toolCalls: [call('c2', 'spawn_teammate', { name: 'a', prompt: 'p' }), call('c3', 'spawn_teammate', { name: 'b', prompt: 'q' })] },
      { content: 'x' }, { content: 'y' },
      { toolCalls: [call('c4', 'team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 0 }), call('c5', 'team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 0 })] },
      { content: '完成' },
    ])
    const d = new Context()
    await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true })
    const log = await EventLog.restore(logFile)
    console.log('D2 board', JSON.stringify(log.state.team.tasks))
    console.log('D2 task 事件', JSON.stringify(log.snapshot().filter((e) => e.type === 'team/task').map((e) => (e as { task: { status: string; revision: number; ownerName?: string } }).task)))
    await d.fiber.dispose()
  })
})
