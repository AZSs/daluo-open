import { describe, expect, it } from 'vitest'

import {
  TERM_CELL_RATIO,
  TERM_MIN_COLS,
  TERM_MIN_ROWS,
  TERM_MOUSE_PAD_X,
  TERM_MOUSE_PAD_Y,
  terminalCell,
  terminalSize,
} from '../../src/terminal/size.ts'

/**
 * 终端尺寸的纯函数判据（旧页 `syncTerminalSize` / `wireTerminalMouse` 的 `格()` 同一串算式）：
 * ①正文区像素 → cols/rows（有下限）；②指针 → 格坐标（缩放要除回布局空间）。
 */
describe('terminalSize：正文区像素 → PTY 的行列（旧页同一串算式）', () => {
  it('★ 常规尺寸按等宽字符估算：(宽-24)/(字号*0.6) 与 (高-20)/行高', () => {
    // (800-24)/(12*0.6)=107.77 ⇒ 107； (400-20)/20=19
    expect(terminalSize(800, 400, 12, 20)).toEqual({ cols: 107, rows: 19 })
    // 字号/行高变了就跟着变（同一块像素，大字号 ⇒ 列更少）
    expect(terminalSize(800, 400, 24, 40)).toEqual({ cols: 53, rows: 9 })
    expect(TERM_CELL_RATIO).toBe(0.6)
  })

  it('小面板夹到下限（20 列 / 5 行），坏尺寸也不画出负行列', () => {
    expect(terminalSize(10, 10, 12, 20)).toEqual({ cols: TERM_MIN_COLS, rows: TERM_MIN_ROWS })
    expect(terminalSize(Number.NaN, Number.POSITIVE_INFINITY, 12, 20)).toEqual({
      cols: TERM_MIN_COLS,
      rows: TERM_MIN_ROWS,
    })
    // 字号/行高取不到（0/NaN）时回落 12/20
    expect(terminalSize(800, 400, 0, 0)).toEqual(terminalSize(800, 400, 12, 20))
  })
})

describe('terminalCell：指针 → 格坐标（SGR 鼠标上报从 1 开始）', () => {
  const base = {
    left: 100,
    top: 60,
    scrollTop: 0,
    fontSize: 12,
    lineHeight: 20,
    scale: 1,
  }

  it('★ 左上角内侧第一格是 (1,1)；每格宽 7.2px（12*0.6）、高 20px', () => {
    // 正文区左边距 8px、上边距 6px 之后才算第一格
    expect(terminalCell({ ...base, clientX: 100 + TERM_MOUSE_PAD_X + 1, clientY: 60 + TERM_MOUSE_PAD_Y + 1 })).toEqual({
      col: 1,
      row: 1,
    })
    // 再往右一格（>7.2px）⇒ 第 2 列；再往下一格 ⇒ 第 2 行
    expect(terminalCell({ ...base, clientX: 100 + 8 + 8, clientY: 60 + 6 + 21 })).toEqual({ col: 2, row: 2 })
    // 指针在留白区里也不给 0/负（夹到 1）
    expect(terminalCell({ ...base, clientX: 100, clientY: 60 })).toEqual({ col: 1, row: 1 })
  })

  it('缩放要除回布局空间（zoom:1.5 下同一视觉位置 = 更靠前的列/行）', () => {
    const at = { clientX: 100 + 8 + 72, clientY: 60 + 6 + 200 }
    expect(terminalCell({ ...base, ...at }).col).toBe(11) // (80-8)/7.2=10 ⇒ 第 11 列
    // 同一次点击在 zoom:1.5 下：位移先除回布局空间 (80/1.5≈53.3)，列号因此更靠前
    expect(terminalCell({ ...base, ...at, scale: 1.5 }).col).toBe(7)
  })

  it('滚动了就按 scrollTop 换算行号（内容往上滚，指针落在更后的行）', () => {
    expect(terminalCell({ ...base, clientX: 100 + 9, clientY: 60 + 7, scrollTop: 40 })).toEqual({ col: 1, row: 3 })
  })
})
