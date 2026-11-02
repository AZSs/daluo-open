import { describe, expect, it } from 'vitest'

import { normalizeUiScale, UI_SCALE_STEPS } from '@daluo/core'
import { normalizeUiScale as 页面normalizeUiScale, resolveUiScale } from '../../src/core/ui-scale.ts'

/**
 * 界面缩放（spec/web-ui.md 决策 62，2026-09-18）的**纯函数判据**：直接 import 页面用的同一份
 * 模块（迁移自 `packages/server/test/ui-scale.test.ts`；旧判据按 `ui-scale-core` 标记切
 * `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * `resolveUiScale` 是页面侧的档位解算；`normalizeUiScale` 在这里有两侧：
 * · 本文件顶部的 `normalizeUiScale` = **core 服务端**那份（`@daluo/core`）；
 * · `页面normalizeUiScale` = 页面模块那份。
 * 第 4 条判据就是钉「两边认的档位同一组值」（各写一份必然漂移）。
 *
 * **两条实测事实**（这两条决定了实现里的两个反常写法，都在这份判据里钉住）：
 * ① `zoom:1.5` 下裸 `100vw` 读到 **3840**（窗口才 2560）、`documentElement.scrollWidth` 也跟着 3840
 *    ⇒ 视口单位必须走 `--ui-vw/--ui-vh`（= 100vw ÷ 缩放，实测回 2560）。
 * ② 缩放后的坐标是**两套**：`getBoundingClientRect()` 返回缩放后的（fixed `left:100px` 读到 150），
 *    而 style 长度、`innerWidth`、`offsetWidth`、`scrollTop` 是缩放前的
 *    ⇒ 凡把坐标喂回 style 或与布局尺寸混算的地方，都要过 `toLayoutPx/toLayoutRect`。
 */
describe('界面缩放：档位解算（纯函数，真输入）', () => {
  it('★ 设计参照视口上**必须是 1**（1280×800 的行为与改前逐字一致，既有 dsh 比对结论不受影响）', () => {
    expect(resolveUiScale('auto', 1280, 800), '参照视口').toBe(1)
    expect(resolveUiScale('auto', 1024, 768), '比参照小：不缩（缩了反而更看不清）').toBe(1)
    expect(resolveUiScale('auto', 1440, 900), '只大一点：保守档不介入').toBe(1)
  })

  it('★ 用户那台机器（2560×1271）⇒ 1.5：宽高比取**更小**的那个，且只落保守档位', () => {
    // min(2560/1280, 1271/800) = min(2.00, 1.589) = 1.589 ⇒ 1.5
    expect(resolveUiScale('auto', 2560, 1271)).toBe(1.5)
    // 只看宽的话这种「又宽又扁」的窗口会被放大到装不下（竖向溢出）——高度比把它按住
    expect(resolveUiScale('auto', 2560, 800), '宽够高不够 ⇒ 不放大').toBe(1)
    expect(resolveUiScale('auto', 3840, 2160), '4K：min(3, 2.7) ⇒ 2').toBe(2)
    expect(resolveUiScale('auto', 1920, 1080), '1080p 笔电：min(1.5, 1.35) ⇒ 1（自动档不猜中间值）').toBe(1)
    expect(resolveUiScale('auto', 2560, 1600), '1440p 竖着多一点：min(2, 2) ⇒ 2').toBe(2)
  })

  it('★ 手动档优先于自动，坏值一律回 auto（手改坏一个 99 不该把页面放大 99 倍）', () => {
    expect(resolveUiScale(1.25, 2560, 1271), '钉死 125%：窗口再大也听用户的').toBe(1.25)
    expect(resolveUiScale(2, 1280, 800), '钉死 200%：小窗口也听').toBe(2)
    expect(resolveUiScale('1.5', 1280, 800), '字符串数字（settings.json 手写的）也认').toBe(1.5)
    expect(resolveUiScale('乱写', 2560, 1271), '坏值 → auto 的解').toBe(1.5)
    expect(resolveUiScale(99, 2560, 1271), '档位外 → auto 的解').toBe(1.5)
    expect(resolveUiScale(0.5, 2560, 1271), '小于 1 的档不接受（0.5 是缩小，不是本能力）').toBe(1.5)
    expect(resolveUiScale(NaN, 1280, 800)).toBe(1)
    expect(页面normalizeUiScale('auto')).toBe('auto')
    expect(页面normalizeUiScale(1.5)).toBe(1.5)
    expect(页面normalizeUiScale('1.25')).toBe(1.25)
    expect(页面normalizeUiScale(99)).toBe('auto')
    expect(页面normalizeUiScale('')).toBe('auto')
  })

  it('★ core 的档位表与页面侧的解算**同一组值**（两边各写一份必然漂移）', () => {
    // 服务端归一化用的 UI_SCALE_STEPS 与页面 normalizeUiScale 认的档必须一致——
    // 否则会出现「服务端存进去了、页面当坏值丢掉」（或反过来）
    expect(UI_SCALE_STEPS).toEqual([1, 1.25, 1.5, 2])
    for (const step of UI_SCALE_STEPS) {
      expect(normalizeUiScale(step), `服务端认 ${step}`).toBe(step)
      expect(页面normalizeUiScale(step), `页面也认 ${step}`).toBe(step)
    }
    expect(normalizeUiScale(3), '两边都不认 3').toBe('auto')
    expect(页面normalizeUiScale(3)).toBe('auto')
  })
})
