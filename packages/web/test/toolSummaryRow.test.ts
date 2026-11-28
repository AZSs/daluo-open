import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { 汇总工具调用 } from '../src/toolSummary.ts'

/**
 * **[AC-58] 摘要行真的画出来（`D-23`）**：纯函数判据管不到「组件有没有画」——
 * 这里用 `react-dom/server` 真渲染一个等价结构（与 `Thread.tsx` 里的那一段一致）。
 */
describe('[AC-58] 摘要行渲染', () => {
  const 画 = (调用们: readonly { toolName: string; state: 'running' | 'done' | 'error' }[]): string => {
    const 文 = 汇总工具调用(调用们).文案
    // 与 `Thread.tsx` 同一条件：没有调用就**不画**这一行
    return 文 === '' ? '' : renderToStaticMarkup(createElement('div', { className: 'tool-summary' }, 文))
  }

  it('★ 有调用 ⇒ 画出摘要文案（带 className，样式才挂得上）', () => {
    const html = 画([{ toolName: 'read_file', state: 'done' }, { toolName: 'edit', state: 'done' }])
    expect(html).toContain('tool-summary')
    expect(html).toContain('读了 1 处')
    expect(html).toContain('改了 1 处')
  })

  it('★ 没有调用 ⇒ 整行不画（空 div 会留一条空隙）', () => {
    expect(画([])).toBe('')
  })

  it('★ 失败要出现在摘要里（用户得知道刚才没成）', () => {
    expect(画([{ toolName: 'bash', state: 'error' }])).toContain('失败')
  })
})
