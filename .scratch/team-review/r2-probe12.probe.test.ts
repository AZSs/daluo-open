import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../packages/core/src/llm/client.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { peerLogFile, setPeersDir } from '../../packages/core/src/agent/team/peer.ts'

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

describe('r2 探针 12：名字归一化碰撞 / 同名并发落盘明细', () => {
  it('Z1 a/b 与 a_b 归一到同一文件 → 第二个成员因 sessionId 不一致启动失败', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-collide-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'a/b', prompt: 'first' })] },
      { content: 'one' },
      { toolCalls: [call('c2', 'spawn_teammate', { name: 'a_b', prompt: 'second' })] },
      { content: 'two' },
      { content: '汇总' },
    ])
    const d = new Context()
    const result = await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true })
    const log = await EventLog.restore(logFile)
    console.log('Z1 reply', result.reply.slice(0, 300))
    console.log('Z1 members', JSON.stringify(log.state.team.members))
    console.log('Z1 tool/result', JSON.stringify(log.snapshot().filter((e) => e.type === 'tool/result').map((e) => JSON.stringify((e as { output: unknown }).output).slice(0, 200))))
    await d.fiber.dispose()
  })

  it('Z2 同名并发 spawn 落盘文件内容（重复 seq 实录）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-dup2-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'dup', prompt: 'p1' }), call('c2', 'spawn_teammate', { name: 'dup', prompt: 'p2' })] },
      { content: 'one' }, { content: 'two' },
      { content: '汇总' },
    ])
    const d = new Context()
    await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true })
    const raw = await readFile(peerLogFile('dup'), 'utf8')
    console.log('Z2 peer 文件行数', raw.split('\n').filter((l) => l.trim()).length)
    console.log('Z2 peer 文件', JSON.stringify(raw.split('\n').filter((l) => l.trim()).map((l) => { try { const e = JSON.parse(l) as { seq?: number; type?: string; sessionId?: string; content?: string }; return [e.seq, e.type, e.sessionId, e.content] } catch { return ['HEADER', l.slice(0, 20)] } })))
    const restored = await EventLog.restore(peerLogFile('dup'))
    console.log('Z2 restore 成功 seq', JSON.stringify(restored.snapshot().map((e) => e.seq)))
    try {
      await restored.append({ sessionId: 'peer-dup', seq: restored.snapshot().length + 1, ts: '2026-09-11T01:00:00.000Z', type: 'plan/mode', active: false })
      console.log('Z2 续写 OK')
    } catch (e) {
      console.log('Z2 续写失败', e instanceof Error ? e.message.slice(0, 110) : String(e))
    }
    await d.fiber.dispose()
  })
})
