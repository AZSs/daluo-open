import { describe, expect, it } from 'vitest'

import {
  DOCK_FALLBACK_WIDTH,
  DOCK_FULL_WIDTH_CSS,
  DOCK_MIN_WIDTH,
  DOCK_WIDTH_STEP,
  dockCssWidthOf,
  dockLayoutOf,
  draggedDockWidth,
  effectiveScale,
  layoutPxOf,
  layoutWidthOf,
  railWidthOf,
  steppedDockWidth,
} from '../../src/dock/geometry.ts'

/**
 * 右栏宽度几何的判据（task-8 要求覆盖「dock 宽度 clamp」）：
 * 直接 import 页面用的同一份模块。夹取规则本身来自 `core/dockw.ts`（已有判据），这里钉
 * **页面侧多出来的那几步**——两套坐标换算（`--ui-scale` 的缩放）、`--dock-w` 的两种写法、
 * 拖动与键盘调宽的输入形状，以及「窗口装不下 ⇒ 自动占满」。
 */
describe('右栏几何：缩放坐标、夹取与 --dock-w', () => {
  it('★ 布局空间换算：innerWidth÷scale、缩放坐标÷scale，坏 scale 按 1', () => {
    expect(layoutWidthOf(1600, 1)).toBe(1600)
    expect(layoutWidthOf(2560, 1.5)).toBeCloseTo(1706.667, 3)
    expect(layoutPxOf(300, 1.5)).toBe(200)
    expect(effectiveScale(0)).toBe(1)
    expect(effectiveScale(Number.NaN)).toBe(1)
    expect(effectiveScale(2)).toBe(2)
    expect(railWidthOf(280)).toBe(280)
    expect(railWidthOf(56.6), '量到的宽度取整').toBe(57)
    expect(railWidthOf(0), '量不到（未挂上）回落 CSS fallback').toBe(280)
    expect(railWidthOf(null)).toBe(280)
  })

  it('★ 宽度夹取：区间内原样 / 下限 240 / 窗口 60% / 给对话列留底线 / 坏值缺省 352', () => {
    // 1600 宽窗口：上限 min(960, 1600-320=1280) = 960
    expect(dockLayoutOf(1600, 0, 600, false)).toEqual({ mode: 'docked', width: 600, full: false })
    expect(dockLayoutOf(1600, 0, 10, false).width, '太窄夹到下限').toBe(DOCK_MIN_WIDTH)
    expect(dockLayoutOf(1600, 0, 1900, false).width, '太宽夹到窗口 60%').toBe(960)
    // 600 宽：min(360, 600-320=280) = 280（左栏另算）
    expect(dockLayoutOf(600, 0, 400, false)).toEqual({ mode: 'docked', width: 280, full: false })
    expect(dockLayoutOf(1600, 0, Number.NaN, false).width, '坏值给缺省而不是 NaN').toBe(DOCK_FALLBACK_WIDTH)
    expect(dockLayoutOf(1600, 0, 0, false).width, '没存过（0）同样给缺省').toBe(DOCK_FALLBACK_WIDTH)
  })

  it('★ 装不下就自动占满：左侧 280 + 右栏 + 对话底线放不下 ⇒ fullscreen', () => {
    // 可用 = 500 - 0 = 500 < 240 + 320 = 560 ⇒ 占满
    expect(dockLayoutOf(500, 0, 352, false)).toEqual({ mode: 'fullscreen', width: 500, full: true })
    // 用户手动要求占满 ⇒ 即使并排装得下也 full
    expect(dockLayoutOf(1600, 280, 352, true)).toEqual({ mode: 'docked', width: 352, full: true })
    // 左栏展开 280 时可用宽度跟着减：900-280=620，上限 min(540, 620-320=300) = 300
    expect(dockLayoutOf(900, 280, 352, false).width).toBe(300)
  })

  it('★ --dock-w 的两种写法：并排给 px，占满给 CSS 表达式', () => {
    expect(dockCssWidthOf({ mode: 'docked', width: 600, full: false })).toBe('600px')
    expect(dockCssWidthOf({ mode: 'fullscreen', width: 500, full: true })).toBe(DOCK_FULL_WIDTH_CSS)
    expect(DOCK_FULL_WIDTH_CSS).toBe('calc(var(--ui-vw) - var(--rail-w, 280px))')
  })

  it('★ 拖动：宽度 = 布局视口宽 − clientX÷scale，再夹一次', () => {
    // 缩放 1.5：clientX 是缩放后坐标，先除回布局空间
    expect(draggedDockWidth(1500, 1600, 1.5, 0)).toBe(600)
    // 缩放 2：拖到最右 -> 0 -> 夹到下限
    expect(draggedDockWidth(3100, 1600, 2, 0)).toBe(DOCK_MIN_WIDTH)
    // 想要的宽度 ≤0 时 dockPresentation 当「没设过」给缺省 352（旧页同款）
    expect(draggedDockWidth(3200, 1600, 2, 0)).toBe(DOCK_FALLBACK_WIDTH)
    // 拖到最左 -> 超过窗口 60% -> 夹到上限
    expect(draggedDockWidth(0, 1600, 1, 0)).toBe(960)
    // 窄窗：拖多宽都夹到 280（对话列底线优先）
    expect(draggedDockWidth(100, 600, 1, 0)).toBe(280)
  })

  it('★ 键盘调宽：← 加一档、→ 减一档，再夹一次', () => {
    expect(DOCK_WIDTH_STEP).toBe(32)
    expect(steppedDockWidth(600, DOCK_WIDTH_STEP, 1600, 0)).toBe(632)
    expect(steppedDockWidth(940, DOCK_WIDTH_STEP, 1600, 0), '上限夹住').toBe(960)
    expect(steppedDockWidth(250, -DOCK_WIDTH_STEP, 1600, 0), '下限夹住').toBe(DOCK_MIN_WIDTH)
    expect(steppedDockWidth(600, 0, 1600, 0)).toBe(600)
  })
})
