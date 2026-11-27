import { describe, expect, it } from 'vitest'

import {
  空读位表,
  取读位,
  序列化读位,
  解析读位,
  记读位,
  读位上限,
} from '../../src/session/read-positions.ts'

/**
 * **[AC-36] 会话读位（D-17）**：记住「读到哪儿」。它**不是会话真相**（不进事件日志、不参与 fold），
 * 而是存在服务端的界面偏好 —— 换机器/换载体跟着走，但不污染日志。
 */
describe('[AC-36] 会话读位：存哪儿与怎么淘汰', () => {
  it('★ 记一条再取回：seq 归一成非负整数、visible 至少 1', () => {
    const 表 = 记读位(空读位表, 's1', { seq: -3.7, visible: 0 })
    expect(取读位(表, 's1')).toMatchObject({ seq: 0, visible: 1 })
  })

  it('★ 同一条会话再记 ⇒ **覆盖而不是新增**（滚动一直在变，不能越存越多）', () => {
    let 表 = 记读位(空读位表, 's1', { seq: 10, visible: 2 })
    表 = 记读位(表, 's1', { seq: 20, visible: 3 })
    expect(Object.keys(表.sessions)).toEqual(['s1'])
    expect(取读位(表, 's1')?.seq).toBe(20)
  })

  it('★ 空会话名不记（不制造一条空键）', () => {
    expect(记读位(空读位表, '   ', { seq: 1, visible: 1 }).sessions).toEqual({})
  })

  it('★ 超上限 ⇒ 淘汰**最久没读**的那条，不是插入最早的', () => {
    const 上限 = 3
    let 表: ReturnType<typeof 记读位> = {
      sessions: {
        a: { seq: 1, visible: 1, at: '2026-01-01T00:00:00.000Z' },
        b: { seq: 1, visible: 1, at: '2026-01-02T00:00:00.000Z' },
        c: { seq: 1, visible: 1, at: '2026-01-03T00:00:00.000Z' },
      },
    }
    // 再读一次 a ⇒ a 变成最新（at = now）；然后加 d
    表 = 记读位(表, 'a', { seq: 2, visible: 1 }, 上限)
    表 = 记读位(表, 'd', { seq: 1, visible: 1 }, 上限)
    // 被淘汰的应是 b（最久没读），不是 a
    expect(Object.keys(表.sessions).sort()).toEqual(['a', 'c', 'd'])
  })

  it('★ 读不懂就当空表：坏 JSON / 缺字段 / 负数 / 非对象', () => {
    expect(解析读位(undefined)).toEqual(空读位表)
    expect(解析读位('{')).toEqual(空读位表)
    expect(解析读位('{"sessions":[]}')).toEqual(空读位表)
    expect(解析读位('{"sessions":{"s":{"seq":"x","visible":1}}}')).toEqual(空读位表)
    expect(解析读位('{"sessions":{"s":{"seq":-1,"visible":1}}}')).toEqual(空读位表)
    expect(解析读位('{"sessions":{"ok":{"seq":3,"visible":2}}}')).toEqual({ sessions: { ok: { seq: 3, visible: 2, at: '' } } })
  })

  it('★ 往返：写出去读回来一致；上限是常量且有界', () => {
    const 表 = 记读位(空读位表, 's1', { seq: 7, visible: 4 })
    expect(解析读位(序列化读位(表))).toEqual(表)
    expect(读位上限).toBeGreaterThan(0)
    expect(读位上限).toBeLessThan(10_000)
  })
})
