import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import { goalUnconfirmed } from '../../src/session/scheduler/steps/completion-guard.ts'
import {
  blockGoal, clearGoal, completeGoal, createGoal, editGoal, getGoal, pauseGoal, resumeGoal, setGoalStatus,
} from '../../src/session/goal-ops.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 目标的分操作面（spec/goal-ops.md）：宿主侧的按操作入口，与模型面的单工具共用同一份状态与校验。
 * pause/resume 是**用户语义**（2026-11-05 用户裁定）：挂起目标后完成门不再逼表态，恢复写回 active。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-goalops-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function seedLog(dir: string): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' })
  return log
}

describe('goal-ops：分操作（唯一校验源）', () => {
  it('createGoal → 目标在且 active；再 create → 抛（唯一目标）', async () => {
    const log = await seedLog(await tempDir())
    await createGoal(log, { objective: '修好登录', criteria: 'e2e 绿' })
    expect(getGoal(log)).toMatchObject({ objective: '修好登录', status: 'active', criteria: 'e2e 绿' })
    await expect(createGoal(log, { objective: '另一个' })).rejects.toThrow(/已有目标/)
  })

  it('★ editGoal 改内容/判据但**不动状态**（对齐 dsh edit 的 without changing phase）', async () => {
    const log = await seedLog(await tempDir())
    await createGoal(log, { objective: '旧目标', criteria: '旧判据' })
    await completeGoal(log)
    await editGoal(log, { objective: '新目标', criteria: '新判据' })
    expect(getGoal(log)).toMatchObject({ objective: '新目标', criteria: '新判据', status: 'completed' }) // 状态仍是 completed
    await expect(editGoal(log, {})).rejects.toThrow(/至少要给一个/)
    const empty = await seedLog(await tempDir())
    await expect(editGoal(empty, { objective: 'x' })).rejects.toThrow(/当前没有目标/)
  })

  it('★ setGoalStatus：completed/blocked 生效；**同状态幂等**（不写冗余事件）', async () => {
    const log = await seedLog(await tempDir())
    await createGoal(log, { objective: 'x' })
    await blockGoal(log)
    expect(getGoal(log)!.status).toBe('blocked')
    const before = log.snapshot().length
    await blockGoal(log) // 已是 blocked
    expect(log.snapshot().length).toBe(before)
    await completeGoal(log)
    expect(getGoal(log)!.status).toBe('completed')
  })

  it('★ pauseGoal / resumeGoal：挂起仍可见、恢复回 active；同状态幂等', async () => {
    const log = await seedLog(await tempDir())
    await createGoal(log, { objective: '先挂起' })
    await pauseGoal(log)
    expect(getGoal(log)).toMatchObject({ objective: '先挂起', status: 'paused' })
    expect(goalUnconfirmed(getGoal(log), false)).toBe(false) // 挂起期间不逼表态
    const before = log.snapshot().length
    await pauseGoal(log) // 已暂停 ⇒ 幂等
    expect(log.snapshot().length).toBe(before)
    await resumeGoal(log)
    expect(getGoal(log)!.status).toBe('active')
    expect(goalUnconfirmed(getGoal(log), false)).toBe(true) // 恢复后完成门重新生效
    const empty = await seedLog(await tempDir())
    await expect(pauseGoal(empty)).rejects.toThrow(/当前没有目标/)
    await expect(resumeGoal(empty)).rejects.toThrow(/当前没有目标/)
  })

  it('★ clearGoal：不再有当前目标，但**墓碑与历史都在日志里**', async () => {
    const log = await seedLog(await tempDir())
    await createGoal(log, { objective: '要清掉的' })
    await clearGoal(log)
    expect(getGoal(log)).toBeUndefined()
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('goal/cleared') // 墓碑
    expect(types).toContain('goal/set') // 历史
    await expect(clearGoal(log)).rejects.toThrow(/当前没有目标/) // 无目标不再写空墓碑
  })

  it('空 objective → 抛且未落盘', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const before = (await readFile(log.file, 'utf8')).length
    await expect(createGoal(log, { objective: '   ' })).rejects.toThrow(/不能为空/)
    expect((await readFile(log.file, 'utf8')).length).toBe(before)
  })
})

describe('goal-ops：完成门语义（动 status 的风险面）', () => {
  it('★ active → 要求显式表态；completed/blocked → 不要求；**clear 之后 → 不要求**', async () => {
    const log = await seedLog(await tempDir())
    await createGoal(log, { objective: 'x' })
    expect(goalUnconfirmed(getGoal(log), false)).toBe(true) // active：未确认完成
    await blockGoal(log)
    expect(goalUnconfirmed(getGoal(log), false)).toBe(false) // blocked：显式表态过
    await setGoalStatus(log, 'active')
    await completeGoal(log)
    expect(goalUnconfirmed(getGoal(log), false)).toBe(false) // completed
    await clearGoal(log)
    expect(goalUnconfirmed(getGoal(log), false)).toBe(false) // 没有目标：不要求
  })

  it('★ 手写 goalId 不匹配的 goal/cleared → 状态**不动**（不静默清错目标）', () => {
    const ev = (seq: number, extra: Record<string, unknown>): SessionEvent =>
      ({ sessionId: 's1', seq, ts: 't', ...extra }) as SessionEvent
    const s = foldSession([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'goal/set', goalId: 'g1', objective: '甲的', status: 'active' }),
      ev(3, { type: 'goal/cleared', goalId: 'g-other' }), // 清的不是当前目标
    ])
    expect(s.goal).toMatchObject({ goalId: 'g1', objective: '甲的' })
  })
})
