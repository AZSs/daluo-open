import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { makeAnnotator } from '../../packages/core/src/agent/runner.ts'
import { TeamService } from '../../packages/core/src/agent/team/service.ts'
import { peerLogFile } from '../../packages/core/src/agent/team/peer.ts'

const dirs: string[] = []
async function mk() {
  const dir = await mkdtemp(join(tmpdir(), 'r2-probe-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
  const svc = new TeamService(log, { spawnPeer: async (n: string) => `${n}-reply`, appendEvent: makeAnnotator(log) })
  return { dir, log, svc }
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('r2 并发/CAS/身份探针', () => {
  it('P1 并发 createTask → 任务 id 撞号', async () => {
    const { log, svc } = await mk()
    const r = await Promise.allSettled([
      svc.createTask({ caller: 'lead', subject: 'A' }),
      svc.createTask({ caller: 'lead', subject: 'B' }),
    ])
    console.log('P1 statuses', r.map((x) => (x.status === 'fulfilled' ? x.value.id : 'rej')))
    console.log('P1 board', JSON.stringify(log.state.team.tasks.map((t) => [t.id, t.subject])))
  })

  it('P2 并发 claim 同一任务 → 双成功、后者覆盖', async () => {
    const { log, svc } = await mk()
    await svc.spawnTeammate({ name: 'x', prompt: 'p' })
    await svc.spawnTeammate({ name: 'y', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 'share' })
    const r = await Promise.allSettled([
      svc.updateTask({ caller: 'x', taskId: t.id, action: 'claim', expectedRevision: 0 }),
      svc.updateTask({ caller: 'y', taskId: t.id, action: 'claim', expectedRevision: 0 }),
    ])
    console.log('P2 statuses', r.map((x) => x.status))
    console.log('P2 final task', JSON.stringify(log.state.team.tasks[0]))
    console.log('P2 task/task events', log.snapshot().filter((e) => e.type === 'team/task').length)
  })

  it('P3 并发同名 spawn → 双成功（同名两名）', async () => {
    const { log, svc } = await mk()
    const r = await Promise.allSettled([
      svc.spawnTeammate({ name: 'dup', prompt: 'p1' }),
      svc.spawnTeammate({ name: 'dup', prompt: 'p2' }),
    ])
    console.log('P3 statuses', r.map((x) => x.status))
    console.log('P3 members', JSON.stringify(log.state.team.members))
  })

  it('P4 并发 sendMessage → 消息 id 撞号', async () => {
    const { log, svc } = await mk()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    await Promise.allSettled([
      svc.sendMessage({ caller: 'a', target: 'b', content: 'm1' }),
      svc.sendMessage({ caller: 'b', target: 'a', content: 'm2' }),
    ])
    console.log('P4 msgs', JSON.stringify(log.state.team.messages.map((m) => [m.id, m.content])))
  })

  it('P5 并发 spawn 突破 maxMembers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-probe-'))
    dirs.push(dir)
    const log = await EventLog.create(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const svc = new TeamService(log, { maxMembers: 1, spawnPeer: async (n: string) => n, appendEvent: makeAnnotator(log) })
    const r = await Promise.allSettled([
      svc.spawnTeammate({ name: 'a', prompt: 'p' }),
      svc.spawnTeammate({ name: 'b', prompt: 'p' }),
    ])
    console.log('P5 statuses', r.map((x) => x.status))
    console.log('P5 members', JSON.stringify(log.state.team.members.map((m) => m.name)))
  })

  it('P6 fold 不校验 revision 单调/环（直接 append 脏事件）', async () => {
    const { log, svc } = await mk()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b' })
    // 伪造：b 依赖 a（环）且 revision 回退
    await log.append({
      sessionId: 's1', seq: log.snapshot().length + 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/task', teamId: 's1',
      task: { id: b.id, subject: 'b', status: 'pending', blockedBy: [a.id], revision: 0 },
    })
    await log.append({
      sessionId: 's1', seq: log.snapshot().length + 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/task', teamId: 's1',
      task: { id: a.id, subject: 'a', status: 'pending', blockedBy: [b.id], revision: 0 },
    })
    console.log('P6 fold accepted cycle', JSON.stringify(log.state.team.tasks.map((t) => [t.id, t.blockedBy, t.revision])))
  })

  it('P7 peerLogFile 名字碰撞 + 名字无校验', async () => {
    console.log('P7 a/b vs a_b', peerLogFile('a/b'), peerLogFile('a_b'), peerLogFile('a/b') === peerLogFile('a_b'))
    console.log('P7 换行名', JSON.stringify(peerLogFile('a\nb')))
    const { log, svc } = await mk()
    const r = await svc.spawnTeammate({ name: '', prompt: 'p' })
    console.log('P7 empty name spawn', r, JSON.stringify(log.state.team.members))
  })

  it('P8 收件箱无已读语义（重复读返回全量）', async () => {
    const { svc } = await mk()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: 'm1' })
    console.log('P8 read1', svc.getInbox('a').length, 'read2', svc.getInbox('a').length)
  })

  it('P9 reassign/complete 无状态门禁', async () => {
    const { svc, log } = await mk()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    // pending 未认领直接 complete
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'complete', expectedRevision: 0 })
    console.log('P9 complete from pending', JSON.stringify(log.state.team.tasks[0]))
    // 已完成任务再 reassign 给成员
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reassign', expectedRevision: 1, ownerName: 'a' })
    console.log('P9 reassign completed', JSON.stringify(log.state.team.tasks[0]))
  })

  it('P10 failed 成员仍可被 set_dependencies 之类授权（owner 判定）', async () => {
    const { log, svc } = await mk()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'a', target: 'a', content: 'self' }).catch((e) => console.log('P10 self', String(e.code)))
    expect(log.state.team.members.length).toBe(1)
  })
})
