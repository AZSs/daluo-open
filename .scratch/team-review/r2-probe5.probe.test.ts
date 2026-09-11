import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { makeAnnotator } from '../../packages/core/src/agent/runner.ts'
import { TeamService } from '../../packages/core/src/agent/team/service.ts'
import { createTeamTools } from '../../packages/core/src/agent/team/tools.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function freshSvc() {
  const dir = await mkdtemp(join(tmpdir(), 'r2-name-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
  const svc = new TeamService(log, { spawnPeer: async (n: string) => n, appendEvent: makeAnnotator(log) })
  return { log, svc }
}

describe('r2 探针 5：成员名校验（每次全新 log，避免链毒化污染）', () => {
  it('N1 逐个测名字', async () => {
    for (const n of ['Lead', 'LEAD', 'lead ', ' lead', 'a\nb', 'a/b', 'a_b', '..', 'x'.repeat(300), '好名字']) {
      const { svc, log } = await freshSvc()
      try {
        await svc.spawnTeammate({ name: n, prompt: 'p' })
        console.log('N1 OK  ', JSON.stringify(n), '→ roster', JSON.stringify(log.state.team.members.map((m) => m.name)))
      } catch (e) {
        console.log('N1 FAIL', JSON.stringify(n), '→', e instanceof Error ? e.message.slice(0, 70) : String(e))
      }
    }
  })

  it('N2 名字带空格/换行 → 工具面 caller 与授权', async () => {
    const { svc, log } = await freshSvc()
    await svc.spawnTeammate({ name: 'a\nb', prompt: 'p' })
    const tools = createTeamTools({ service: svc, caller: 'a\nb', depth: 1 })
    const list = tools.find((t) => t.name === 'list_agents')!
    console.log('N2 list output', JSON.stringify(await list.run({})))
    console.log('N2 members', JSON.stringify(log.state.team.members))
  })

  it('N3 名为 Lead 的成员能否拿到 Lead 授权', async () => {
    const { svc, log } = await freshSvc()
    await svc.spawnTeammate({ name: 'Lead', prompt: 'p' })
    // 模拟该成员自报 caller='Lead'（工具面 caller 由 runner 传，但服务层只认字符串）
    try {
      await svc.spawnTeammate({ name: 'child', prompt: 'p' }, { caller: 'Lead' })
      console.log('N3 spawn by "Lead" OK → roster', JSON.stringify(log.state.team.members.map((m) => m.name)))
    } catch (e) {
      console.log('N3 spawn by "Lead" 拒', e instanceof Error ? e.message.slice(0, 60) : String(e))
    }
    // 数据面：Lead 名成员能否 reassign（isLead 判据）
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    const r = await svc.updateTask({ caller: 'Lead', taskId: t.id, action: 'reassign', expectedRevision: 0, ownerName: 'Lead' }).then(() => 'ok').catch((e: Error) => e.message)
    console.log('N3 reassign by "Lead" →', r)
  })
})
