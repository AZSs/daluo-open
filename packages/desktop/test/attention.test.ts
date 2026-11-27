import { describe, expect, it } from 'vitest'

import { 徽标数字, 新完成, 托盘标题, 通知文案, 该弹通知, type 现场, type 任务行 } from '../src/attention.ts'

const 任务 = (id: string, 状态: 任务行['状态'], 标签 = id): 任务行 => ({ id, 状态, 标签 })
const 现场 = (p: Partial<现场> = {}): 现场 => ({ 在跑回合: 0, 等审批: 0, 任务: [], ...p })

describe('[AC-15] 后台在场感：徽标与托盘（D-08）', () => {
  it('★ 什么都没在跑 ⇒ 徽标**清空**（挂个 0 比不挂更烦）', () => {
    expect(徽标数字(现场(), 0)).toBe(0)
  })

  it('★ 徽标 = 等审批 + 未查看的完成（都是「需要你看一眼」）', () => {
    expect(徽标数字(现场({ 等审批: 2 }), 1)).toBe(3)
  })

  it('★ 托盘标题：空闲就是产品名；有在跑就带数量（菜单栏放得下）', () => {
    expect(托盘标题(现场())).toBe('大罗')
    expect(托盘标题(现场({ 在跑回合: 1 }))).toContain('1')
    expect(托盘标题(现场({ 在跑回合: 3 }))).toContain('3')
  })

  it('★ 托盘标题不把「等审批」漏掉（它比「在跑」更需要人）', () => {
    expect(托盘标题(现场({ 等审批: 1 }))).toContain('审批')
  })
})

describe('[AC-16] 后台在场感：通知只在「不在前台」时弹（D-08）', () => {
  it('★ 窗口在前台 ⇒ 不弹（用户正看着，弹就是噪音）', () => {
    expect(该弹通知(true)).toBe(false)
  })

  it('★ 不在前台 ⇒ 弹', () => {
    expect(该弹通知(false)).toBe(true)
  })

  it('★ 通知文案说清「哪个任务、结果如何」，且**看得到会话/命令**', () => {
    const 文 = 通知文案('任务完成', 任务('t1', 'completed', 'npm test'))
    expect(文.title).toContain('大罗')
    expect(文.title).toContain('完成')
    expect(文.body).toContain('npm test')

    const 失败 = 通知文案('任务完成', 任务('t2', 'error', 'npm test'))
    expect(失败.title, '★ 失败不许说成完成').toContain('失败')
    expect(失败.title).not.toContain('完成')
  })
})

describe('[AC-17] 后台在场感：只对「状态迁移」通知一次（D-08）', () => {
  it('★ 运行中 ⇒ 完成：算新完成', () => {
    const 旧 = [任务('t1', 'running')]
    const 新 = [任务('t1', 'completed')]
    expect(新完成(旧, 新).map((t) => t.id)).toEqual(['t1'])
  })

  it('★ 一直是完成：**不再算**（否则每次轮询都通知一遍）', () => {
    expect(新完成([任务('t1', 'completed')], [任务('t1', 'completed')])).toEqual([])
  })

  it('★ 首次看到就已结束（重启后）：也通知一次（用户不知道它结束过）', () => {
    expect(新完成([], [任务('t9', 'completed')]).map((t) => t.id)).toEqual(['t9'])
  })

  it('★ 从列表里消失：不算新完成（不是结束，是被清了）', () => {
    expect(新完成([任务('t1', 'completed')], [])).toEqual([])
  })
})
