import { describe, expect, it } from 'vitest'

import { clampTop, maxTop, panelWindow, scrollPanel } from '../src/tui/panel.ts'

const 行 = (n: number): string[] => Array.from({ length: n }, (_, i) => `L${i}`)

describe('TUI 可滚动面板（spec/tui.md 刀11）', () => {
  it('maxTop：内容不足一屏时为 0；否则 N-H', () => {
    expect(maxTop(3, 5)).toBe(0)
    expect(maxTop(5, 5)).toBe(0)
    expect(maxTop(10, 4)).toBe(6)
    expect(maxTop(0, 4)).toBe(0)
    expect(maxTop(10, 0)).toBe(10) // 视口为 0：没有可见行，但「还能滚」仍成立
  })

  it('panelWindow：默认吸顶——帮助从第一条读起（与消息区吸底相反）', () => {
    const w = panelWindow(行(10), 0, 4)
    expect(w.lines).toEqual(['L0', 'L1', 'L2', 'L3'])
    expect(w.above).toBe(0)
    expect(w.below).toBe(6)
  })

  it('panelWindow：top 越界会先夹一次（渲染侧不必自己 clamp）', () => {
    expect(panelWindow(行(10), 99, 4).lines).toEqual(['L6', 'L7', 'L8', 'L9'])
    expect(panelWindow(行(10), -3, 4).top).toBe(0)
    expect(panelWindow(行(10), Number.NaN, 4).top).toBe(0)
  })

  it('panelWindow：最后一屏 below 归零，above 正确', () => {
    const w = panelWindow(行(10), 6, 4)
    expect(w.lines).toEqual(['L6', 'L7', 'L8', 'L9'])
    expect(w.above).toBe(6)
    expect(w.below).toBe(0)
  })

  it('panelWindow：视口为 0 时给空窗，不抛', () => {
    const w = panelWindow(行(10), 3, 0)
    expect(w.lines).toEqual([])
    expect(w.top).toBe(3)
    expect(w.below).toBe(7)
  })

  it('panelWindow：内容比视口短 ⇒ 全显示、上下都为零', () => {
    const w = panelWindow(行(2), 7, 5)
    expect(w.lines).toEqual(['L0', 'L1'])
    expect(w.above).toBe(0)
    expect(w.below).toBe(0)
  })

  it('scrollPanel：向下为正（与消息区的 scrollByLines 符号相反，这里只谈面板）', () => {
    expect(scrollPanel(0, 1, 10, 4)).toBe(1)
    expect(scrollPanel(6, 1, 10, 4)).toBe(6) // 到底不动
    expect(scrollPanel(0, -1, 10, 4)).toBe(0) // 到顶不动
    expect(scrollPanel(2, 4, 10, 4)).toBe(6) // 一页到底正好是 maxTop
    expect(scrollPanel(0, 100, 10, 4)).toBe(6) // 超量夹住
  })

  it('clampTop：小数截断；非有限值（NaN/±Infinity）一律回家到顶端', () => {
    expect(clampTop(2.9, 10, 4)).toBe(2)
    expect(clampTop(Number.POSITIVE_INFINITY, 10, 4)).toBe(0)
    expect(clampTop(Number.NEGATIVE_INFINITY, 10, 4)).toBe(0)
    expect(clampTop(Number.NaN, 10, 4)).toBe(0)
    expect(clampTop(-1, 10, 4)).toBe(0)
    expect(clampTop(99, 10, 4)).toBe(6)
  })
})
