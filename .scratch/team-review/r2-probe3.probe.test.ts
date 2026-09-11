import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../packages/core/src/llm/client.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { makeAnnotator } from '../../packages/core/src/agent/runner.ts'
import { TeamService } from '../../packages/core/src/agent/team/service.ts'
import { peerLogFile, setPeersDir } from '../../packages/core/src/agent/team/peer.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  setPeersDir(undefined)
})

async function mk() {
  const dir = await mkdtemp(join(tmpdir(), 'r2-probe3-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
  const svc = new TeamService(log, { spawnPeer: async (n: string) => `${n}-ok`, appendEvent: makeAnnotator(log) })
  return { dir, log, svc }
}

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

describe('r2 探针 3', () => {
  it('S1 并发 set_dependencies 绕环检测（check-then-act 不成环）', async () => {
    const { log, svc } = await mk()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b' })
    const r = await Promise.allSettled([
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'set_dependencies', expectedRevision: 0, blockedBy: [b.id] }),
      svc.updateTask({ caller: 'lead', taskId: b.id, action: 'set_dependencies', expectedRevision: 0, blockedBy: [a.id] }),
    ])
    console.log('S1 statuses', r.map((x) => x.status))
    console.log('S1 board', JSON.stringify(log.state.team.tasks.map((t) => [t.id, t.blockedBy, t.revision])))
    // 成环后 claim 全被阻塞（永久饿死）
    const c = await Promise.allSettled([
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'claim', expectedRevision: 1 }),
      svc.updateTask({ caller: 'lead', taskId: b.id, action: 'claim', expectedRevision: 1 }),
    ])
    console.log('S1 claim after cycle', c.map((x) => (x.status === 'rejected' ? (x.reason as { code?: string }).code : 'ok')))
  })

  it('S2 同一个成员名在两个不同 Root 会话复用 → 共享同一 peer 会话文件（串上下文）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-share-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    // Lead#1 的会话
    const { llm: llm1 } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'reviewer', prompt: '项目A的秘密任务 SECRET_A' })] },
      { content: 'A 完成' },
      { content: 'A 汇总' },
    ])
    const d1 = new Context()
    await new AgentRunner().run({ prompt: 'p', sessionId: 'lead-A', logFile: join(dir, 'a.jsonl'), llm: llm1, decision: d1, enableTeam: true })
    await d1.fiber.dispose()

    const peerLog = peerLogFile('reviewer')
    const afterA = await EventLog.restore(peerLog)

    // Lead#2（完全无关的新会话）复用同名
    const { llm: llm2 } = sequencedLlm([
      { toolCalls: [call('c2', 'spawn_teammate', { name: 'reviewer', prompt: '项目B的任务' })] },
      { content: 'B 完成' },
      { content: 'B 汇总' },
    ])
    const d2 = new Context()
    await new AgentRunner().run({ prompt: 'p', logFile: join(dir, 'b.jsonl'), sessionId: 'lead-B', llm: llm2, decision: d2, enableTeam: true })
    await d2.fiber.dispose()
    const afterB = await EventLog.restore(peerLog)
    console.log('S2 peer sessionId after A/B', afterA.state.sessionId, afterB.state.sessionId)
    console.log('S2 peer log 累积 user 消息', JSON.stringify(afterB.snapshot().filter((e) => e.type === 'message/user').map((e) => e.content)))
    const rootB = await EventLog.restore(join(dir, 'b.jsonl'))
    console.log('S2 rootB teamId(sessionId)', rootB.state.sessionId, 'members', JSON.stringify(rootB.state.team.members))
  })

  it('S3 provider=fork 是否真的 fork（runner 是否消费 provider）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-fork-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'f', prompt: 'P', provider: 'fork' })] },
      { content: 'done' },
      { content: '汇总' },
    ])
    const d = new Context()
    await new AgentRunner().run({ prompt: 'p', sessionId: 'l', logFile: join(dir, 'l.jsonl'), llm, decision: d, enableTeam: true })
    const root = await EventLog.restore(join(dir, 'l.jsonl'))
    console.log('S3 member', JSON.stringify(root.state.team.members))
    const peer = await EventLog.restore(peerLogFile('f'))
    console.log('S3 peer 会话消息', JSON.stringify(peer.snapshot().map((e) => e.type)))
    await d.fiber.dispose()
  })

  it('S4 teamId 不被 fold 校验（异 teamId 事件照样投影）', async () => {
    const { log } = await mk()
    await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-11T01:00:00.000Z', type: 'team/member', teamId: 'OTHER-TEAM', member: { name: 'intruder', provider: 'fresh', phase: 'active' } })
    console.log('S4 members', JSON.stringify(log.state.team.members))
  })

  it('S5 空名字 / 怪名字（服务层直调）', async () => {
    const { log, svc } = await mk()
    for (const n of ['', '   ', 'a\nb', 'Lead', 'lead ']) {
      try {
        await svc.spawnTeammate({ name: n, prompt: 'p' })
        console.log('S5 spawn ok', JSON.stringify(n))
      } catch (e) {
        console.log('S5 spawn err', JSON.stringify(n), e instanceof Error ? `${e.name}: ${e.message}` : String(e))
      }
    }
    console.log('S5 members', JSON.stringify(log.state.team.members.map((m) => m.name)))
  })

  it('S6 peer 单轮结束后 send_message 无法唤醒（信箱永久滞留）', async () => {
    const { svc, log } = await mk()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'w', content: '再干点' })
    console.log('S6 inbox', JSON.stringify(svc.getInbox('w').map((m) => m.content)))
    console.log('S6 有无 delivered/read 字段', JSON.stringify(Object.keys(log.state.team.messages[0])))
  })
})
