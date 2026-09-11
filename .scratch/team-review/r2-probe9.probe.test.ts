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

describe('r2 探针 9：工具层非 TeamError 逃逸', () => {
  it('X1 spawn_teammate 空名 → 整个 run 崩（不走 {kind:error}）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-crash-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: '', prompt: 'p' })] },
      { content: '完成' },
    ])
    const d = new Context()
    let err = ''
    try {
      const r = await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true })
      console.log('X1 run 存活 reply =', r.reply)
    } catch (e) {
      err = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    }
    console.log('X1 error =', err)
    const log = await EventLog.restore(logFile)
    console.log('X1 落盘事件数 =', log.snapshot().length, '有无 tool/result =', log.snapshot().some((e) => e.type === 'tool/result'))
    await d.fiber.dispose()
  })

  it('X2 team_task_create 超长 subject / 非字符串 blockedBy 元素', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-sub-'))
    dirs.push(dir)
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'team_task_create', { subject: 'x'.repeat(50_000) })] },
      { content: '完成' },
    ])
    const d = new Context()
    const r = await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true })
    const log = await EventLog.restore(logFile)
    console.log('X2 reply len', r.reply.length, 'subject len', log.state.team.tasks[0]?.subject.length)
    console.log('X2 tool/result 是否被预算', JSON.stringify(log.snapshot().filter((e) => e.type === 'tool/result').map((e) => String((e as { output: unknown }).output).slice(0, 120))))
    await d.fiber.dispose()
  })

  it('X3 peer 运行中被 Lead 中断（signal 未下传）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-sig-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const ac = new AbortController()
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'w', prompt: 'p' })] },
      { content: 'peer 完成' },
      { content: '汇总' },
    ])
    const d = new Context()
    // 在 spawn 进行中触发 abort
    setTimeout(() => ac.abort(), 5)
    const r = await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true, signal: ac.signal })
    const peer = await EventLog.restore(join(dir, 'peers', 'w.jsonl'))
    console.log('X3 run reply', r.reply, '| peer 是否仍跑完', JSON.stringify(peer.snapshot().map((e) => e.type)))
    await d.fiber.dispose()
  })
})
