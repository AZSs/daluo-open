import { describe, expect, it } from 'vitest'

import { 关闭确认文案, 需要确认关闭, type 关闭确认 } from '../src/close-guard.ts'

/** 标题 + 正文拼起来看（判据断言的是「用户能读到什么」，不是字段名）。 */
const 全文 = (o: 关闭确认): string => `${o.message}\n${o.detail}`

describe('[AC-14] 关窗口前确认（D-04）', () => {
  it('★ 没在跑任何东西 ⇒ **不打扰**（每次关窗都弹一句会让人学会无视它）', () => {
    expect(需要确认关闭({ 运行中回合: 0, 后台任务: 0 })).toBe(false)
  })

  it('★ 有在跑的回合 ⇒ 要问（关掉 = 这轮白跑，且日志里只有半截）', () => {
    expect(需要确认关闭({ 运行中回合: 1, 后台任务: 0 })).toBe(true)
  })

  it('★ 只有后台任务 ⇒ 也要问（后台任务被一起带走）', () => {
    expect(需要确认关闭({ 运行中回合: 0, 后台任务: 2 })).toBe(true)
  })

  it('★ 文案说清**具体在跑几个**（「确定要退出吗」不提供任何信息）', () => {
    const 文 = 全文(关闭确认文案({ 运行中回合: 1, 后台任务: 2 }))
    expect(文).toContain('1')
    expect(文).toContain('2')
    expect(文).toContain('后台任务')
    expect(文).toContain('回合')
  })

  it('★ 文案里给出**它会怎么做**（不是「请确认」而是「关掉就中断」）', () => {
    const 文 = 全文(关闭确认文案({ 运行中回合: 1, 后台任务: 0 }))
    expect(文).toMatch(/中断|停/)
  })

  it('★ 只有一项时不说另一项是 0（少给一句噪音）', () => {
    const 文 = 全文(关闭确认文案({ 运行中回合: 0, 后台任务: 3 }))
    expect(文).not.toContain('0 个')
    expect(文).toContain('3')
  })
})
