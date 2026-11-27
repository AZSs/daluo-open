import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ReminderBanner } from '../src/components/ReminderBanner.tsx'

/**
 * **[AC-42] 提醒横幅真的画出来，且**没有「开始执行」**（`D-16`）**：
 * 纯函数判据管不到「组件画没画」，更管不到「有没有偷偷加一个执行按钮」——这条真渲染一遍。
 */
describe('[AC-42] 提醒横幅渲染', () => {
  const 条 = { id: 'r1', at: '2026-12-01T09:00:00.000Z', text: '开会' }

  it('★ 有该提醒的 ⇒ 画出文案与「知道了」', () => {
    const html = renderToStaticMarkup(createElement(ReminderBanner, { 条, 现在: new Date('2026-12-01T09:00:10.000Z'), onAck: () => undefined }))
    expect(html).toContain('提醒：开会')
    expect(html).toContain('知道了')
  })

  it('★ **没有「执行 / 开始跑」这类按钮**（那会把「只提醒」变成「自动跑」）', () => {
    const html = renderToStaticMarkup(createElement(ReminderBanner, { 条, 现在: new Date('2026-12-01T09:00:10.000Z'), onAck: () => undefined }))
    for (const 禁 of ['执行', '开始跑', '运行', '立即开始']) {
      expect(html, `★ 不该出现「${禁}」`).not.toContain(禁)
    }
  })

  it('★ 没有该提醒 ⇒ 整条不画', () => {
    expect(renderToStaticMarkup(createElement(ReminderBanner, { 条: undefined, 现在: new Date(), onAck: () => undefined }))).toBe('')
  })
})
