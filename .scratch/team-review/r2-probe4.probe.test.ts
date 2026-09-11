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

describe('r2 探针 4：annotator 链毒化', () => {
  it('T1 一次 append 失败 → 之后所有 annotator append 永久失败', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-poison-'))
    dirs.push(dir)
    const log = await EventLog.create(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const annotator = makeAnnotator(log)
    const svc = new TeamService(log, { spawnPeer: async (n: string) => n, appendEvent: annotator })

    // 第一次：空名 → schema 拒（TeamService 未自校验，脏事件直落 EventLog）
    await svc.spawnTeammate({ name: '', prompt: 'p' }).catch((e) => console.log('T1 first err', String(e).slice(0, 90)))

    // 之后：合法事件也全失败（链被毒化）
    for (const label of ['todo/update', 'goal/set', 'team/task']) {
      try {
        if (label === 'todo/update') await annotator({ type: 'todo/update', todos: [{ id: 'a', content: 'x', status: 'pending' }] })
        if (label === 'goal/set') await annotator({ type: 'goal/set', goalId: 'g', objective: 'o', status: 'active' })
        if (label === 'team/task') await svc.createTask({ caller: 'lead', subject: 'x' })
        console.log('T1 after-poison', label, 'OK')
      } catch (e) {
        console.log('T1 after-poison', label, 'STILL FAILS:', String(e).slice(0, 90))
      }
    }
    console.log('T1 最终 seq 数', log.snapshot().length)
  })
})
