import { describe, expect, it } from 'vitest'

import { clampDockWidth as clampDockWidthRaw } from '../../src/core/dockw.ts'

// 测试侧类型桥：抽出的模块保持原样（第三参无默认值）；旧判据只喂两个输入（RailW 由调用方补 0）。
const clampDockWidth = clampDockWidthRaw as (px: number, winW: number, railW?: number) => number

/**
 * 右栏宽度夹取的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 38；旧判据按 `dockw-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 上限取「窗口 60%」与「可用 − 对话列底线」的**更小者**；坏值/没存过落到缺省宽度 352
 * （22rem，与 CSS 的 `var(--dock-w,22rem)` 同值），不是 NaN 也不是下限。
 */
describe('右栏可拖宽：宽度夹取（dockw-core）', () => {
  it('★ 宽度夹取：区间内原样 / 太窄下限 / 太宽窗口 60% / 窄屏给对话列留底线 / 坏值缺省', () => {
    expect(clampDockWidth(600, 1600), '区间内原样').toBe(600)
    expect(clampDockWidth(10, 1600), '太窄夹到下限（读不了）').toBe(240)
    expect(clampDockWidth(1900, 1600), '太宽夹到窗口的 60%（别把对话区挤没）').toBe(960)
    // 语义在 2026-09-18 变严：上限取「窗口 60%」与「可用 − 对话列底线」的**更小者**。
    // 600px 窗口、左栏按 0 算：min(360, 600−320=280) = 280（真实左栏 280 时形态会直接判成占满）
    expect(clampDockWidth(400, 600), '窄屏：上限跟着窗口走，且给对话列留底线').toBe(280)
    // 坏值/没存过 ⇒ 落到**缺省宽度**（352 = 22rem，与 CSS 的 var(--dock-w,22rem) 同值），不是 NaN 也不是下限
    expect(clampDockWidth(NaN, 1600), '坏值给缺省而不是 NaN').toBe(352)
    expect(clampDockWidth(0, 1600), '没存过（0）同样给缺省').toBe(352)
  })
})
