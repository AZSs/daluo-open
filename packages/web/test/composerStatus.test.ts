import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ComposerStatus } from '../src/components/ComposerStatus.tsx'

/**
 * **输入卡上方状态条只报状态，不报秒数**（`spec/web-ui.md` 决策 94；用户原话「这个时间可以去掉」）。
 *
 * 旧实现是 `◌ 运行中 · 25s` + 一个一秒一次只为加一 `seconds` 的 `setInterval`。这里钉四件事：
 * ①左半侧就是「运行中」四个字加圆点，没有任何数字/秒数；②计时仍留在流内进度行（那是 `Thread.tsx`
 * 的事，本文件不该再出现一份）；③右侧那半句有哪段说哪段、**不留前导 `·`**；④CSS 靠的两个 class 不改。
 */
const 画 = (等待确认: number, 排队: number): string =>
  renderToStaticMarkup(createElement(ComposerStatus, { 等待确认, 排队 }))

describe('输入卡上方状态条（决策 94）', () => {
  it('★ 只有「运行中」，没有秒数/计时读数', () => {
    const 图 = 画(0, 0)
    expect(图).toContain('运行中')
    // 任何「数字 + s / 秒」的读数都不许出现（`25s`、`12 s`、`用时 3 秒`）
    expect(图).not.toMatch(/\d+\s*(?:s|秒)/u)
    expect(图).not.toContain('·')
  })

  it('★ class 不变（`.composer-status` 与圆点的 `.g-run` 是布局/配色的抓手）', () => {
    expect(画(0, 0)).toContain('composer-status')
    expect(画(0, 0)).toContain('g-run')
  })

  it('右侧空着时不画那半句（不渲染空 span）', () => {
    const 图 = 画(1, 0)
    // 单条确认由 `PermissionBar` 自己画，状态条不重复
    expect(图).not.toContain('还有')
    expect(图).not.toContain('排队')
    expect(图).not.toContain('margin-left:auto')
  })

  it('★ 两段都在：`还有 N 个等待确认 · 排队 M 条`（顺序与分隔符固定）', () => {
    expect(画(3, 2)).toContain('还有 3 个等待确认 · 排队 2 条')
  })

  it('★ 只剩排队时不留前导 `·`（老写法的孤立分隔符）', () => {
    const 图 = 画(1, 2)
    expect(图).toContain('排队 2 条')
    expect(图).not.toContain('· 排队')
  })
})
