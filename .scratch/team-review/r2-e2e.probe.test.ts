import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../packages/core/src/llm/client.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { peerLogFile, setPeersDir } from '../../packages/core/src/agent/team/peer.ts'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'r2-e2e-'))
  dirs.push(dir)
  return dir
}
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
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm }
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

describe('r2 E2E 探针：并行 tool-call 下的 team', () => {
  it('E1 同一轮并行 spawn 两个不同成员（真实并行路径）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'a', prompt: 'pa' }), call('c2', 'spawn_teammate', { name: 'b', prompt: 'pb' })] },
      { content: 'a内容' }, { content: 'b内容' }, // 两个 peer 各自收工
      { content: '汇总' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({ prompt: '并行派两成员', sessionId: 'l', logFile, llm, decision, enableTeam: true })
    const log = await EventLog.restore(logFile)
    console.log('E1 reply', result.reply)
    console.log('E1 members', JSON.stringify(log.state.team.members))
    console.log('E1 member events', log.snapshot().filter((e) => e.type === 'team/member').length)
    await decision.fiber.dispose()
  })

  it('E2 同一轮并行 spawn **同名**成员 → 同一 peer 会话被两个 run 并发写', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'dup', prompt: 'p1' }), call('c2', 'spawn_teammate', { name: 'dup', prompt: 'p2' })] },
      { content: 'one' }, { content: 'two' },
      { content: '汇总' },
    ])
    const decision = new Context()
    let error = ''
    try {
      await new AgentRunner().run({ prompt: '并行同名', sessionId: 'l', logFile, llm, decision, enableTeam: true })
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    console.log('E2 error', error)
    const log = await EventLog.restore(logFile).catch(() => undefined)
    console.log('E2 members', JSON.stringify(log?.state.team.members))
    const peer = await EventLog.restore(peerLogFile('dup')).catch((e) => String(e))
    console.log('E2 peer log types', peer && typeof peer !== 'string' ? JSON.stringify(peer.snapshot().map((e) => [e.seq, e.type])) : peer)
    await decision.fiber.dispose()
  })

  it('E3 send_message 给已收工的 peer（无唤醒）→ 消息永不被消费', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'w', prompt: '干完就停' })] },
      { content: 'w 收工' },
      { toolCalls: [call('c2', 'send_message', { target: 'w', content: '再改一处' })] },
      { content: '已通知' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({ prompt: 'spawn 后发消息', sessionId: 'l', logFile, llm, decision, enableTeam: true })
    const log = await EventLog.restore(logFile)
    console.log('E3 reply', result.reply)
    console.log('E3 msgs', JSON.stringify(log.state.team.messages))
    const peer = await EventLog.restore(peerLogFile('w'))
    console.log('E3 peer 会话是否被唤醒（有无第二次 user 消息）', JSON.stringify(peer.snapshot().filter((e) => e.type === 'message/user').map((e) => e.content)))
    await decision.fiber.dispose()
  })
})
