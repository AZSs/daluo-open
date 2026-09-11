import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { makeAnnotator } from '../../packages/core/src/agent/runner.ts'
import { TeamService } from '../../packages/core/src/agent/team/service.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function mk() {
  const dir = await mkdtemp(join(tmpdir(), 'r2-p6-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
  const svc = new TeamService(log, { spawnPeer: async (n: string) => n, appendEvent: makeAnnotator(log) })
  return { log, svc }
}

describe('r2 探针 6', () => {
  it('C1 并发造环后 delete 永久拒绝（看板死锁）', async () => {
    const { log, svc } = await mk()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b' })
    await Promise.all([
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'set_dependencies', expectedRevision: 0, blockedBy: [b.id] }),
      svc.updateTask({ caller: 'lead', taskId: b.id, action: 'set_dependencies', expectedRevision: 0, blockedBy: [a.id] }),
    ])
    for (const id of [a.id, b.id]) {
      const r = await svc.updateTask({ caller: 'lead', taskId: id, action: 'delete', expectedRevision: 1 }).then(() => 'deleted').catch((e: Error & { code?: string }) => `${e.code}`)
      console.log('C1 delete', id, '→', r)
    }
    console.log('C1 board', JSON.stringify(log.state.team.tasks.map((t) => [t.id, t.status, t.blockedBy])))
  })

  it('C2 CAS 双写同 revision 后，第三方按 revision 更新会误命中', async () => {
    const { log, svc } = await mk()
    await svc.spawnTeammate({ name: 'x', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    const r = await Promise.all([
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 0 }),
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'complete', expectedRevision: 0 }),
    ])
    console.log('C2 both fulfilled', r.length)
    console.log('C2 events', JSON.stringify(log.snapshot().filter((e) => e.type === 'team/task').map((e) => (e as { task: { status: string; revision: number; ownerName?: string } }).task)))
  })

  it('C3 并发 sendMessage 双成功 + id 撞（后果：收件箱无法区分）', async () => {
    const { log, svc } = await mk()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    await Promise.all([
      svc.sendMessage({ caller: 'a', target: 'b', content: 'one' }),
      svc.sendMessage({ caller: 'a', target: 'b', content: 'two' }),
    ])
    console.log('C3 messages', JSON.stringify(log.state.team.messages))
  })

  it('C4 并发 createTask 上限被绕过（maxTasks=1）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-p6b-'))
    dirs.push(dir)
    const log = await EventLog.create(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const svc = new TeamService(log, { maxTasks: 1, spawnPeer: async (n: string) => n, appendEvent: makeAnnotator(log) })
    const r = await Promise.allSettled([
      svc.createTask({ caller: 'lead', subject: 'a' }),
      svc.createTask({ caller: 'lead', subject: 'b' }),
    ])
    console.log('C4 statuses', r.map((x) => x.status), 'ids', r.map((x) => (x.status === 'fulfilled' ? x.value.id : '')))
    console.log('C4 board', JSON.stringify(log.state.team.tasks.map((t) => [t.id, t.subject])))
  })
})
