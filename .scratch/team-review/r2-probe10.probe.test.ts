import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { EventLog } from '../../packages/core/src/session/event-log.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('r2 探针 10：restore 的 seq 校验', () => {
  it('R1 重复 seq / 乱序 seq 的日志能 restore 而不报错', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-seq-'))
    dirs.push(dir)
    const file = join(dir, 's.jsonl')
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-11T01:00:00.000Z', type: 'team/member', teamId: 's1', member: { name: 'a', provider: 'fresh', phase: 'active' } })
    // 手动制造重复 seq（模拟两个进程并发写同一 peer 文件）
    const text = await readFile(file, 'utf8')
    const dup = text + text.split('\n').filter((l) => l.trim() !== '').slice(-2).join('\n') + '\n'
    await writeFile(file, dup)
    const restored = await EventLog.restore(file)
    console.log('R1 restore 成功，事件数', restored.snapshot().length, 'seq', JSON.stringify(restored.snapshot().map((e) => e.seq)))
    console.log('R1 成员', JSON.stringify(restored.state.team.members))
    // 后续 append 行为
    try {
      await restored.append({ sessionId: 's1', seq: restored.snapshot().length + 1, ts: '2026-09-11T01:00:00.000Z', type: 'plan/mode', active: true })
      console.log('R1 后续 append OK seq=', restored.snapshot().length)
    } catch (e) {
      console.log('R1 后续 append 失败', e instanceof Error ? e.message.slice(0, 100) : String(e))
    }
  })

  it('R2 phase 可任意跳转（failed → active 不被拒）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-phase-'))
    dirs.push(dir)
    const file = join(dir, 's.jsonl')
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    for (const phase of ['active', 'provisioning', 'failed', 'active'] as const) {
      await log.append({ sessionId: 's1', seq: log.snapshot().length + 1, ts: '2026-09-11T01:00:00.000Z', type: 'team/member', teamId: 's1', member: { name: 'a', provider: 'fresh', phase } })
    }
    console.log('R2 phase 序列 active→provisioning→failed→active 被接受 →', JSON.stringify(log.state.team.members))
  })

  it('R3 member/task 事件无 name/id 唯一性冲突校验（同名不同 provider 覆盖）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-id-'))
    dirs.push(dir)
    const file = join(dir, 's.jsonl')
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-11T01:00:00.000Z', type: 'team/member', teamId: 's1', member: { name: 'a', provider: 'fresh', phase: 'active' } })
    await log.append({ sessionId: 's1', seq: 3, ts: '2026-09-11T01:00:00.000Z', type: 'team/member', teamId: 's1', member: { name: 'a', provider: 'fork', phase: 'active' } })
    console.log('R3 同名二期 provider 覆盖（身份字段可变）→', JSON.stringify(log.state.team.members))
  })
})
