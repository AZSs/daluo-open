import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { PlanBar, PlanCard, 当前步骤, 已完成数 } from '../src/components/PlanCard.tsx'

/**
 * 执行计划的两处呈现（`spec/web-ui.md` 决策 91）：
 *
 * - 流内卡 = **历史**（回看/分叉时它在流里）；
 * - 输入卡上方的条 = **实时进度**（与「运行中」状态条、排队消息同屏；状态条自决策 94 起不带秒数）。
 *
 * 判据：两处读同一份 todos（不另立状态）；条收起时只占一行、全表不在 DOM；
 * 收起态的「当前步骤」= in_progress，否则第一条 pending，全完成显示「全部完成」。
 */

const 清单 = [
  { id: 'a', content: '读源码', status: 'completed' as const },
  { id: 'b', content: '写测试', status: 'in_progress' as const },
  { id: 'c', content: '跑 check', status: 'pending' as const },
]

describe('执行计划：流内卡 + 输入卡上方常驻条', () => {
  it('★ 卡：完成项划线类、当前步高亮类、计数 N/M', () => {
    const html = renderToStaticMarkup(createElement(PlanCard, { todos: 清单 }))
    expect(html).toContain('执行计划')
    expect(html).toContain('1 / 3')
    expect(html).toContain('class="done"')
    expect(html).toContain('class="doing"')
    expect(html).toContain('✓')
    expect(html).toContain('◌')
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
