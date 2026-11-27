import { describe, expect, it } from 'vitest'

import { 值得上报, 恢复可见数, 该上报, 锚点seq } from '../src/readPosition.ts'

/**
 * **[AC-38] 读位恢复（D-17）**：锚「回合窗口」而不是像素滚动 —— 像素是渲染态，换个载体就指到别的消息。
 * 代价如实记：落在那个回合的**起点**，不精确到行。
 */
describe('[AC-38] 读位：恢复与上报判定', () => {
  it('★ 没记过 ⇒ 用页大小（不凭空多露出历史）', () => {
    expect(恢复可见数(null, 100, 12)).toBe(12)
  })

  it('★ 记过 ⇒ 用记下的值，但夹在 [页大小, 总回合] 之间', () => {
    expect(恢复可见数({ visible: 30 }, 100, 12)).toBe(30)
    expect(恢复可见数({ visible: 3 }, 100, 12), '★ 比页大小还小 ⇒ 抬到页大小').toBe(12)
    expect(恢复可见数({ visible: 999 }, 20, 12), '★ 比总回合还大 ⇒ 收到总回合').toBe(20)
  })

  it('★ 锚点 seq = 窗口顶端那条（从末尾往前数 visible）', () => {
    const seq们 = [1, 2, 3, 4, 5]
    expect(锚点seq(seq们, 2)).toBe(4)
    expect(锚点seq(seq们, 5)).toBe(1)
    expect(锚点seq(seq们, 99), '★ 窗口比总回合大 ⇒ 顶端就是第一条').toBe(1)
    expect(锚点seq([], 3), '空会话没有锚点').toBeNull()
  })

  it('★ 节流：首次必发；间隔内不发；过了就发', () => {
    expect(该上报(0, 1000)).toBe(true)
    expect(该上报(1000, 1500)).toBe(false)
    expect(该上报(1000, 2000)).toBe(true)
  })

  it('★ 值没变就不发（停着不动不许一直 POST）', () => {
    expect(值得上报(null, { seq: 5, visible: 12 })).toBe(true)
    expect(值得上报({ seq: 5, visible: 12 }, { seq: 5, visible: 12 })).toBe(false)
    expect(值得上报({ seq: 5, visible: 12 }, { seq: 6, visible: 12 })).toBe(true)
    expect(值得上报({ seq: 5, visible: 12 }, { seq: 5, visible: 13 })).toBe(true)
  })
})
