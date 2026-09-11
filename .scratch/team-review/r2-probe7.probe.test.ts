import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../packages/core/src/llm/client.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { setPeersDir } from '../../packages/core/src/agent/team/peer.ts'
import { createPolicy } from '../../packages/core/src/agent/policy.ts'
import { createTeamTools } from '../../packages/core/src/agent/team/tools.ts'
import { TeamService } from '../../packages/core/src/agent/team/service.ts'
import { makeAnnotator } from '../../packages/core/src/agent/runner.ts'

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

describe('r2 探针 7', () => {
  it('L1 超长成员名 → peer 会话文件 ENAMETOOLONG，且永久占名', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-long-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const longName = 'n'.repeat(300)
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: longName, prompt: 'p' })] },
      { toolCalls: [call('c2', 'spawn_teammate', { name: 'ok', prompt: 'p' })] },
      { content: 'ok done' },
      { content: '汇总' },
    ])
    const d = new Context()
    const result = await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile: join(dir, 'l.jsonl'), llm, decision: d, enableTeam: true })
    const log = await EventLog.restore(join(dir, 'l.jsonl'))
    console.log('L1 reply', result.reply.slice(0, 200))
    console.log('L1 members', JSON.stringify(log.state.team.members.map((m) => [m.name.slice(0, 12), m.phase])))
    await d.fiber.dispose()
  })

  it('L2 plan 模式下 team 读工具被拒（readOnly=false）', async () => {
    const policy = createPolicy({ cwd: '/tmp', profile: 'danger-full' })
    const metas = ['read_messages', 'list_agents', 'team_task_list'].map((toolName) => ({
      toolCallId: 'c', toolName, input: {}, mode: 'plan' as const,
      meta: { readOnly: false as const, capability: 'team' as const },
    }))
    for (const exec of metas) console.log('L2', exec.toolName, '→', JSON.stringify(policy(exec)))
  })

  it('M1 并发 peer 互发消息（真正对等窗口）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-msg-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'a', prompt: 'pa' }), call('c2', 'spawn_teammate', { name: 'b', prompt: 'pb' })] },
      { toolCalls: [call('c3', 'send_message', { target: 'b', content: 'A→B hello' })] },
      { toolCalls: [call('c4', 'read_messages', {})] },
      { content: 'a 完成' },
      { content: 'b 完成' },
      { content: 'Lead 汇总' },
    ])
    const d = new Context()
    const result = await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile: join(dir, 'l.jsonl'), llm, decision: d, enableTeam: true })
    const log = await EventLog.restore(join(dir, 'l.jsonl'))
    console.log('M1 reply', result.reply)
    console.log('M1 messages', JSON.stringify(log.state.team.messages))
    await d.fiber.dispose()
  })

  it('M2 成员在单轮内被 Lead 用 send_message 唤醒？无路径可查证：roster 无成员可复用', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-wake-'))
    dirs.push(dir)
    const log = await EventLog.create(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const svc = new TeamService(log, { spawnPeer: async (n: string) => n, appendEvent: makeAnnotator(log) })
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    for (const again of ['w', 'w2']) {
      const r = await svc.spawnTeammate({ name: again, prompt: 'p2' }).then(() => 'ok').catch((e: Error & { code?: string }) => e.code ?? e.message)
      console.log('M2 spawn', again, '→', r)
    }
    // 8 次之后 team 失效
    for (let i = 0; i < 8; i++) {
      await svc.spawnTeammate({ name: `m${i}`, prompt: 'p' }).catch(() => {})
    }
    const r = await svc.spawnTeammate({ name: 'm9', prompt: 'p' }).then(() => 'ok').catch((e: Error & { code?: string }) => e.code ?? e.message)
    console.log('M2 spawn 第 10 个 →', r, 'roster size', svc.getRoster().length)
  })
})
