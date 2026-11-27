import { describe, expect, it } from 'vitest'

import {
  空提醒表,
  加提醒,
  删提醒,
  该提醒,
  确认提醒,
  序列化提醒,
  解析提醒,
  提醒上限,
} from '../../src/session/reminders.ts'

const 条 = (id: string, at: string, text = '喝水'): { id: string; at: string; text: string } => ({ id, at, text })

/**
 * **[AC-39] 定时提醒：只提醒、不自动跑（D-16）**：
 * 不做成 `inbox/queued` —— 那会变成用户输入、模型开跑一轮，正是被否掉的行为。
 * 判据钉四件事：到点判定、错过只报一次、确认后不再报、坏输入当空表。
 */
describe('[AC-39] 提醒：到点与确认', () => {
  it('★ 未到点不提醒；到点才提醒（时间是注入的，判据不靠真实时钟）', () => {
    const 表 = 加提醒(空提醒表, 条('r1', '2026-12-01T09:00:00.000Z'))
    expect(该提醒(表, new Date('2026-12-01T08:59:59.000Z'))).toEqual([])
    expect(该提醒(表, new Date('2026-12-01T09:00:00.000Z')).map((r) => r.id)).toEqual(['r1'])
  })

  it('★ **错过的时间点只报一次**（不按分钟补发）——过期很久仍然只出现一条', () => {
    const 表 = 加提醒(空提醒表, 条('r1', '2026-11-01T09:00:00.000Z'))
    const 出 = 该提醒(表, new Date('2026-12-01T09:00:00.000Z'))
    expect(出).toHaveLength(1)
  })

  it('★ 确认过就不再提醒（`firedAt` 落盘）', () => {
    let 表 = 加提醒(空提醒表, 条('r1', '2026-12-01T09:00:00.000Z'))
    表 = 确认提醒(表, 'r1', new Date('2026-12-01T09:05:00.000Z'))
    expect(该提醒(表, new Date('2026-12-02T00:00:00.000Z'))).toEqual([])
    expect(表.reminders[0]?.firedAt).toBe('2026-12-01T09:05:00.000Z')
  })

  it('★ 同 id 再加 ⇒ **覆盖**（同一件事改时间），且按时间升序', () => {
    let 表 = 加提醒(空提醒表, 条('r1', '2026-12-02T09:00:00.000Z'))
    表 = 加提醒(表, 条('r1', '2026-12-01T09:00:00.000Z'))
    表 = 加提醒(表, 条('r0', '2026-11-30T09:00:00.000Z'))
    expect(表.reminders.map((r) => r.id)).toEqual(['r0', 'r1'])
    expect(表.reminders[1]?.at).toBe('2026-12-01T09:00:00.000Z')
  })

  it('★ 删得掉；坏输入（空 id / 空文本 / 坏时间）不记', () => {
    let 表 = 加提醒(空提醒表, 条('r1', '2026-12-01T09:00:00.000Z'))
    表 = 删提醒(表, 'r1')
    expect(表.reminders).toEqual([])
    expect(加提醒(空提醒表, 条('', '2026-12-01T09:00:00.000Z')).reminders).toEqual([])
    expect(加提醒(空提醒表, 条('r', '不是时间')).reminders).toEqual([])
    expect(加提醒(空提醒表, 条('r', '2026-12-01T09:00:00.000Z', '   ')).reminders).toEqual([])
  })

  it('★ 超上限 ⇒ 丢**最早到点**的那条；坏 JSON / 缺字段当空表；往返一致', () => {
    let 表 = 空提醒表
    for (const i of [1, 2, 3]) 表 = 加提醒(表, 条(`r${String(i)}`, `2026-12-0${String(i)}T09:00:00.000Z`), 2)
    expect(表.reminders.map((r) => r.id)).toEqual(['r2', 'r3'])

    expect(解析提醒('{')).toEqual(空提醒表)
    expect(解析提醒('{"reminders":[{"id":"a"}]}')).toEqual(空提醒表)
    const 好 = 加提醒(空提醒表, 条('r1', '2026-12-01T09:00:00.000Z'))
    expect(解析提醒(序列化提醒(好))).toEqual(好)
    expect(提醒上限).toBeGreaterThan(0)
  })
})
