/**
 * 内联模式的**切分判据**（spec/tui.md 刀95）。
 *
 * 为什么这几条要单独钉：内联模式（普通屏、历史进 scrollback）与全屏模式的差别不在画法，而在
 * **哪一段还能变**——已定稿的条目一旦提交给 ink 的 `<Static>` 就再也改不了，只有活动区（running
 * 条目 + 流式尾）还在逐帧重绘。切错一处，屏上不是「多一行空行」，是**同一段话进两次 scrollback**
 * 或**正在流的内容被提前冻住**。故这一层只放纯函数，pty 上只验最终观感。
 */
import { describe, expect, it } from 'vitest'

import { DARK } from '../src/tui/theme.ts'
import {
  applyStreamDelta, emptyTui, finishAssistant, pushSystem, submitUser,
} from '../src/tui/screen.ts'
import { 静止前缀, 活动行, 窗口尾部, 静态块s } from '../src/tui/inline.ts'

describe('内联模式：定稿前缀（[AC-6]）', () => {
  it('[AC-6] 第一条 running 之前算定稿，running 那条留在活动区', () => {
    let m = emptyTui('h')
    m = submitUser(m, '问题')
    // 流式增量**遇到换行才固化**成 running 条目（`applyStreamDelta`）；没有换行时只在 streamTail 里
    m = applyStreamDelta(m, '回答中\n')
    // 用户那条没有 running 标记 ⇒ 立刻定稿；助手那条正在流 ⇒ 活动区
    expect(m.entries.map((e) => e.running === true)).toEqual([false, true])
    expect(静止前缀(m.entries)).toBe(1)
  })

  it('[AC-6] 还没换行的残尾不进 entries：前缀照旧只到用户那条', () => {
    let m = emptyTui('h')
    m = submitUser(m, '问题')
    m = applyStreamDelta(m, '半句')
    expect(m.entries).toHaveLength(1)
    expect(m.streamTail).toBe('半句')
    expect(静止前缀(m.entries)).toBe(1)
  })

  it('[AC-6] 流式结束后整段定稿；空模型是 0', () => {
    let m = emptyTui('h')
    m = submitUser(m, '问题')
    m = applyStreamDelta(m, '回答')
    m = finishAssistant(m, '回答完了')
    expect(静止前缀(m.entries)).toBe(m.entries.length)
    expect(静止前缀([])).toBe(0)
  })

  it('[AC-6] 只有旁白（system）时仍算首屏：一条都不提交（起手卡片还挂着）', () => {
    const m = pushSystem(emptyTui('h'), '一条旁白')
    expect(静止前缀(m.entries)).toBe(0)
  })
})

describe('内联模式：静态块（[AC-7]）', () => {
  it('[AC-7] 条目之间补且只补一行空行，首块不补', () => {
    let m = emptyTui('h')
    m = submitUser(m, '第一句')
    m = finishAssistant(m, '第一答')
    m = pushSystem(m, '旁白')
    const 块s = 静态块s(m.entries, DARK, 80)
    expect(块s.length, '三条都要上屏').toBe(3)
    expect(块s[0]!.行s[0]?.startsWith(' '), '首块不带前置空行').toBe(false)
    // 后两块的**第一个元素**都是那条分隔空行（渲染时画成一个空格，保持行高）
    expect(块s[1]!.行s[0]).toBe('')
    expect(块s[2]!.行s[0]).toBe('')
  })

  it('[AC-7] 零行的条目跳过，且不留下孤立空行', () => {
    let m = emptyTui('h')
    m = submitUser(m, '唯一一句')
    // 一条空的思维链（零行）夹在中间：不应多画一个空行
    m = { ...m, entries: [m.entries[0]!, { role: 'reasoning', text: '' }, m.entries[1] ?? { role: 'system', text: '尾' }] }
    const 块s = 静态块s(m.entries, DARK, 80)
    expect(块s.every((b) => b.行s.length > 0)).toBe(true)
  })
})

describe('内联模式：活动区（[AC-8]）', () => {
  it('[AC-8] 有定稿前缀时活动区前补一行，避免与静态块粘住', () => {
    let m = emptyTui('h')
    m = submitUser(m, '问题')
    m = applyStreamDelta(m, '回答中')
    const 行 = 活动行(m, DARK, 80)
    expect(行.length).toBeGreaterThan(1)
    expect(行[0], '分界空行').toBe('')
  })

  it('[AC-8] 还没开口时活动区就是起手卡片（不提交，第一次说话就消失）', () => {
    const m = emptyTui('h')
    const 行 = 活动行(m, DARK, 100)
    expect(行.length).toBeGreaterThan(3)
    expect(行[0], '空会话不带前置空行').not.toBe('')
  })

  it('[AC-8] 全部定稿且没有流式尾时活动区为空', () => {
    let m = emptyTui('h')
    m = submitUser(m, '问题')
    m = finishAssistant(m, '答')
    expect(活动行(m, DARK, 80)).toEqual([])
  })
})

describe('内联模式：活动区开窗（[AC-9]）', () => {
  it('[AC-9] 超过上限只留最后几行（更早的行等定稿再一次提交）', () => {
    const 行 = ['1', '2', '3', '4', '5']
    expect(窗口尾部(行, 3)).toEqual(['3', '4', '5'])
    expect(窗口尾部(行, 10)).toEqual(行)
    expect(窗口尾部(行, 0)).toEqual([])
    expect(窗口尾部(行, -1)).toEqual([])
  })
})
