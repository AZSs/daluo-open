import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { makeAnnotator } from '../../packages/core/src/agent/runner.ts'
import { TeamService } from '../../packages/core/src/agent/team/service.ts'

const dir = await mkdtemp(join(tmpdir(), 'race-'))
const mk = async (name: string) => {
  const log = await EventLog.create(join(dir, name))
  await log.append({ sessionId: name, seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
  const svc = new TeamService(log, { spawnPeer: async () => 'ok', appendEvent: makeAnnotator(log) })
  return { log, svc }
}
try {
  // P1: 并发 createTask（模拟并行 tool-call）
  const { log: l1, svc: s1 } = await mk('s1.jsonl')
  const r1 = await Promise.allSettled([
    s1.createTask({ caller: 'lead', subject: 'A' }),
    s1.createTask({ caller: 'lead', subject: 'B' }),
  ])
  console.log('P1 statuses ->', r1.map((r) => (r.status === 'fulfilled' ? r.value.id : 'rejected')))
  console.log('P1 concurrent createTask ->', JSON.stringify(l1.state.team.tasks.map((t) => [t.id, t.subject])))

  // P2: 并发 CAS claim 同一任务
  const { log: l2, svc: s2 } = await mk('s2.jsonl')
  await s2.spawnTeammate({ name: 'x', prompt: 'p' })
  await s2.spawnTeammate({ name: 'y', prompt: 'p' })
  const t = await s2.createTask({ caller: 'lead', subject: 'share' })
  const r2 = await Promise.allSettled([
    s2.updateTask({ caller: 'x', taskId: t.id, action: 'claim', expectedRevision: 0 }),
    s2.updateTask({ caller: 'y', taskId: t.id, action: 'claim', expectedRevision: 0 }),
  ])
  console.log('P2 concurrent claim ->', r2.map((r) => r.status), JSON.stringify(l2.state.team.tasks[0]))

  // P3: 并发同名 spawn
  const { log: l3, svc: s3 } = await mk('s3.jsonl')
  const r3 = await Promise.allSettled([
    s3.spawnTeammate({ name: 'dup', prompt: 'p1' }),
    s3.spawnTeammate({ name: 'dup', prompt: 'p2' }),
  ])
  console.log('P3 dup spawn ->', r3.map((r) => r.status), JSON.stringify(l3.state.team.members))

  // P4: 并发 sendMessage 的 id
  const { log: l4, svc: s4 } = await mk('s4.jsonl')
  await s4.spawnTeammate({ name: 'a', prompt: 'p' })
  await s4.spawnTeammate({ name: 'b', prompt: 'p' })
  await Promise.allSettled([
    s4.sendMessage({ caller: 'a', target: 'b', content: 'm1' }),
    s4.sendMessage({ caller: 'b', target: 'a', content: 'm2' }),
  ])
  console.log('P4 msg ids ->', JSON.stringify(l4.state.team.messages.map((m) => [m.id, m.content])))

  // P5: 同事件循环内并发 set_dependencies 环检测
  const { log: l5, svc: s5 } = await mk('s5.jsonl')
  const a = await s5.createTask({ caller: 'lead', subject: 'a' })
  const b = await s5.createTask({ caller: 'lead', subject: 'b' })
  const r5 = await Promise.allSettled([
    s5.updateTask({ caller: 'lead', taskId: a.id, action: 'set_dependencies', expectedRevision: 0, blockedBy: [b.id] }),
    s5.updateTask({ caller: 'lead', taskId: b.id, action: 'set_dependencies', expectedRevision: 0, blockedBy: [a.id] }),
  ])
  console.log('P5 concurrent cycle ->', r5.map((r) => r.status), JSON.stringify(l5.state.team.tasks.map((t) => [t.id, t.blockedBy, t.revision])))

  // P6: deleted 任务仍可被 claim？findTask 拒，但 set_dependencies 用 tasks.some(status!==deleted) 校验
  const { log: l6, svc: s6 } = await mk('s6.jsonl')
  const d = await s6.createTask({ caller: 'lead', subject: 'd' })
  await s6.updateTask({ caller: 'lead', taskId: d.id, action: 'delete', expectedRevision: 0 })
  const r6 = await Promise.allSettled([s6.createTask({ caller: 'lead', subject: 'uses-deleted', blockedBy: [d.id] })])
  console.log('P6 blockedBy deleted ->', r6.map((r) => r.status))

  // P7: reassign 到 failed 成员
  const { log: l7, svc: s7 } = await mk('s7.jsonl')
  const s7b = new TeamService(l7, { spawnPeer: async () => { throw new Error('boom') }, appendEvent: makeAnnotator(l7) })
  await s7b.spawnTeammate({ name: 'ghost', prompt: 'p' }).catch(() => {})
  const t7 = await s7.createTask({ caller: 'lead', subject: 'x' })
  const r7 = await Promise.allSettled([s7.updateTask({ caller: 'lead', taskId: t7.id, action: 'reassign', expectedRevision: 0, ownerName: 'ghost' })])
  console.log('P7 reassign to failed member ->', r7.map((r) => (r.status === 'fulfilled' ? 'ok' : String((r.reason as Error).message))))
} finally {
  await rm(dir, { recursive: true, force: true })
}
