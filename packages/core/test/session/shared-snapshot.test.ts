import { describe, expect, it } from 'vitest'

import { 共享快照 } from '../../src/session/shared-snapshot.ts'

/**
 * 可复制状态的共享快照（`G10-39`，spec/shared-snapshot.md）。
 *
 * 判据钉两句承诺：①**指纹没变就不重算**（派生次数 = 0，且对象引用复用）；②**只在真变时 +1**（revision）。
 */

/** 条目载荷（对象：这样「复用引用」与「重派生」才区分得开 —— 字符串会被内联）。 */
interface 条目 { 值: string; 第几次派生: number }

/** 计数派生：每次被调都记一笔（判据靠它证明「没重算」）。 */
function 计数派生(值: Record<string, string>): { 派生: (源: string) => Promise<条目 | undefined>; 次数: () => number } {
  let n = 0
  return {
    派生: async (源: string) => {
      n += 1
      const v = 值[源]
      return v === undefined ? undefined : { 值: v, 第几次派生: n }
    },
    次数: () => n,
  }
}

const 源 = (...名字s: string[]): { 源: string; 指纹: string }[] =>
  名字s.map((名字, i) => ({ 源: 名字, 指纹: `f${i}-${名字}` }))

describe('共享快照：不变就不重算', () => {
  it('★ 指纹没变 ⇒ 派生次数 0、引用复用（toBe）、revision 不变', async () => {
    const { 派生, 次数 } = 计数派生({ a: 'A', b: 'B' })
    const s = new 共享快照<条目>(派生)
    const 一 = await s.刷新(源('a', 'b'))
    expect(次数()).toBe(2)
    expect(一.revision).toBe(1)
    expect(一.全量.map((x) => x.值)).toEqual(['A', 'B'])
    const 二 = await s.刷新(源('a', 'b'))
    expect(次数(), '第二次一个都不该重派生').toBe(2)
    expect(二.重派生数).toBe(0)
    expect(二.changed).toEqual([])
    expect(二.revision, '没变就不该有新 revision').toBe(1)
    expect(二.全量[0], '未变条目必须按引用复用（结构共享）').toBe(一.全量[0])
    expect(二.全量[1]).toBe(一.全量[1])
  })

  it('★ 只有指纹变了的那条重派生，其余引用照旧；revision +1，changed 只含它', async () => {
    const { 派生, 次数 } = 计数派生({ a: 'A', b: 'B', c: 'C' })
    const s = new 共享快照<条目>(派生)
    const 一 = await s.刷新(源('a', 'b', 'c'))
    const 二 = await s.刷新([{ 源: 'a', 指纹: 'f0-a' }, { 源: 'b', 指纹: '变了' }, { 源: 'c', 指纹: 'f2-c' }])
    expect(次数()).toBe(4)
    expect(二.重派生数).toBe(1)
    expect(二.changed.map((x) => x.值)).toEqual(['B'])
    expect(二.revision).toBe(2)
    expect(二.全量[0]).toBe(一.全量[0])
    expect(二.全量[2]).toBe(一.全量[2])
    expect(二.全量[1], '重派生过的那条是新对象').not.toBe(一.全量[1])
  })

  it('★ 源消失 ⇒ removed 报它、全量里没有它、revision +1', async () => {
    const { 派生 } = 计数派生({ a: 'A', b: 'B' })
    const s = new 共享快照<条目>(派生)
    await s.刷新(源('a', 'b'))
    const 二 = await s.刷新([{ 源: 'a', 指纹: 'f0-a' }])
    expect(二.removed).toEqual(['b'])
    expect(二.全量.map((x) => x.值)).toEqual(['A'])
    expect(二.revision).toBe(2)
  })

  it('派生返回 undefined（读不了）⇒ 不进全量；原先有的话算 removed', async () => {
    const 值: Record<string, string> = { a: 'A', b: 'B' }
    const { 派生 } = 计数派生(值)
    const s = new 共享快照<条目>(派生)
    await s.刷新(源('a', 'b'))
    delete 值.b
    const 二 = await s.刷新([{ 源: 'a', 指纹: 'f0-a' }, { 源: 'b', 指纹: '变了' }])
    expect(二.全量.map((x) => x.值)).toEqual(['A'])
    expect(二.removed).toEqual(['b'])
  })

  it('全量顺序 = 本次传入的源顺序（排序是调用方的事）', async () => {
    const { 派生 } = 计数派生({ a: 'A', b: 'B', c: 'C' })
    const s = new 共享快照<条目>(派生)
    const 一 = await s.刷新(源('a', 'b', 'c'))
    expect(一.全量.map((x) => x.值)).toEqual(['A', 'B', 'C'])
    const 二 = await s.刷新([{ 源: 'c', 指纹: 'f2-c' }, { 源: 'a', 指纹: 'f0-a' }, { 源: 'b', 指纹: 'f1-b' }])
    expect(二.全量.map((x) => x.值), '换序不算变化（指纹没变）也不重算').toEqual(['C', 'A', 'B'])
    expect(二.revision, '只换了顺序 ⇒ revision 不变').toBe(1)
  })

  it('空源列表 ⇒ 全量空、全部进 removed、revision +1（只在第一次）', async () => {
    const { 派生 } = 计数派生({ a: 'A' })
    const s = new 共享快照<条目>(派生)
    await s.刷新(源('a'))
    const 二 = await s.刷新([])
    expect(二.全量).toEqual([])
    expect(二.removed).toEqual(['a'])
    expect(二.revision).toBe(2)
    const 三 = await s.刷新([])
    expect(三.removed).toEqual([])
    expect(三.revision, '本来就空 ⇒ 不该再涨').toBe(2)
  })
})
