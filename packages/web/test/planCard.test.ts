import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { PlanBar, PlanList, PlanMoved, 当前步骤, 已完成数 } from '../src/components/PlanCard.tsx'

/**
 * 执行计划的两处呈现（`spec/web-ui.md` 决策 91；模块 23 帧 06/07 修订）：
 *
 * - 流内**一行占位** = 历史（说明当时走到 N / M、已钉在输入卡上方）；
 * - 输入卡上方的条 = **实时进度**（与「待确认」卡、排队消息同屏）。
 *
 * 判据：两处读同一份 todos（不另立状态）；条收起时只占一行、全表不在 DOM；
 * 收起态的「当前步骤」= in_progress，否则第一条 pending，全完成显示「全部完成」；
 * **计划卡本身不在流里**（帧 06：它是跨回合的当前状态，不该被后续内容顶走）。
 */

const 清单 = [
  { id: 'a', content: '读源码', status: 'completed' as const },
  { id: 'b', content: '写测试', status: 'in_progress' as const },
  { id: 'c', content: '跑 check', status: 'pending' as const },
]

describe('执行计划：流内占位 + 输入卡上方常驻条', () => {
  it('★ 流内只留一行占位：计数 N/M + 指向输入卡上方，不再画可展开的卡', () => {
    const html = renderToStaticMarkup(createElement(PlanMoved, { todos: 清单 }))
    expect(html).toContain('执行计划')
    expect(html).toContain('1 / 3')
    expect(html).toContain('已钉在输入卡上方')
    expect(html).not.toContain('plan-list')
    expect(renderToStaticMarkup(createElement(PlanMoved, { todos: [] }))).toBe('')
  })

  it('★ 清单本体（条展开后与钉住卡共用）：完成项划线类、当前步高亮类', () => {
    const html = renderToStaticMarkup(createElement(PlanList, { todos: 清单 }))
    expect(html).toContain('class="done"')
    expect(html).toContain('class="doing"')
    expect(html).toContain('读源码')
    expect(html).toContain('跑 check')
  })

  it('★ 条：空清单不渲染；收起只一行（当前步 + N/M），全表不在 DOM', () => {
    expect(renderToStaticMarkup(createElement(PlanBar, { todos: [] }))).toBe('')
    const html = renderToStaticMarkup(createElement(PlanBar, { todos: 清单 }))
    expect(html).toContain('data-dsh-part="plan-bar"')
    expect(html).toContain('写测试')
    expect(html).toContain('1 / 3')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('plan-list')
  })

  it('★ 当前步骤：in_progress 优先；没有则首条 pending；全完成 ⇒ undefined', () => {
    expect(当前步骤(清单)?.id).toBe('b')
    expect(当前步骤([{ id: 'x', content: 'x', status: 'pending' }])?.id).toBe('x')
    expect(当前步骤([{ id: 'y', content: 'y', status: 'completed' }])).toBeUndefined()
    expect(已完成数(清单)).toBe(1)
  })

  it('★ 全完成时条上写「全部完成」，不再指一个假当前步', () => {
    const html = renderToStaticMarkup(createElement(PlanBar, {
      todos: [{ id: 'z', content: '收尾', status: 'completed' }],
    }))
    expect(html).toContain('全部完成')
    expect(html).toContain('1 / 1')
  })
})
