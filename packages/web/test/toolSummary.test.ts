import { describe, expect, it } from 'vitest'

import { 归类别, 汇总工具调用 } from '../src/toolSummary.ts'

/**
 * **[AC-57] 工具行合并摘要（`D-23`）**：一轮里十几个工具调用会把回答挤出屏幕，
 * 用户此刻要的是「它到底动了什么」。摘要只统计**我们真知道的事**：调用次数，不猜行数。
 */
describe('[AC-57] 工具调用汇总', () => {
  const 调 = (toolName: string, state: 'running' | 'done' | 'error' = 'done'): { toolName: string; state: 'running' | 'done' | 'error' } => ({ toolName, state })

  it('★ 按类别计数，顺序固定（读→改→命令→搜→其它）', () => {
    const s = 汇总工具调用([调('bash'), 调('read_file'), 调('read_file'), 调('edit'), 调('grep')])
    expect(s.文案).toBe('读了 2 处，改了 1 处，跑了 1 条命令，搜了 1 次')
  })

  it('★ 没有任何调用 ⇒ 空串（调用方据此不画那一行）', () => {
    const s = 汇总工具调用([])
    expect(s.文案).toBe('')
    expect(s.次数).toEqual({})
  })

  it('★ 失败单独标注，**不混进成功计数**（混进去等于骗人）', () => {
    const s = 汇总工具调用([调('bash'), 调('bash', 'error')])
    expect(s.文案).toBe('跑了 2 条命令（1 次失败）')
    expect(s.失败).toBe(1)
  })

  it('★ 进行中单独标注', () => {
    expect(汇总工具调用([调('read_file', 'running')]).文案).toBe('读了 1 处（1 个进行中）')
  })

  it('★ 不认识的工具归「其它」，**不静默消失**（新工具上线那天摘要会漏数）', () => {
    expect(归类别('brand_new_tool')).toBe('其它')
    expect(汇总工具调用([调('brand_new_tool'), 调('brand_new_tool')]).文案).toContain('其它工具 2 次')
  })

  it('★ 同一批调用在任何顺序下得到同一句话（摘要不许随渲染顺序抖动）', () => {
    const 甲 = 汇总工具调用([调('edit'), 调('read_file'), 调('bash')]).文案
    const 乙 = 汇总工具调用([调('bash'), 调('edit'), 调('read_file')]).文案
    expect(甲).toBe(乙)
  })
})

/**
 * **[AC-57] 摘要的「进行中」也必须是**每调用**判定（`D-29` 修正）**：
 * 摘要行与工具行不能各说一套——旧轮悬挂的调用如果被摘要算成「进行中」，
 * 用户看到的就是"摘要说在跑、下面那行说中断"。
 */
describe('[AC-57] 摘要逐条判定进行中', () => {
  it('★ 给了判据：投影 running 但已中断的**不算进行中**，单独标「中断」', () => {
    const s = 汇总工具调用(
      [{ toolName: 'bash', state: 'running' }, { toolName: 'bash', state: 'running' }],
      () => false,
    )
    expect(s.进行中).toBe(0)
    expect(s.中断).toBe(2)
    expect(s.文案).toBe('跑了 2 条命令（2 个中断）')
  })

  it('★ 同一条调用**不许**同时算进行中与中断', () => {
    const s = 汇总工具调用([{ toolName: 'read_file', state: 'running' }], () => true)
    expect(s.进行中).toBe(1)
    expect(s.中断).toBe(0)
  })
})
