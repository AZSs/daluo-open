import { describe, expect, it } from 'vitest'

import { DEFAULT_MODES, parseFrame, parseScreenView, parseStatus, screenRows } from '../../src/terminal/screen.ts'

/**
 * 屏幕档的纯函数判据：`GET /terminal/screen` 的回包解析 + 一屏 → 行/格（光标切分）。
 *
 * 回包形状照 `packages/core/src/terminal/screen.ts:120` 的 `ScreenView` 造（真服务端就是这么回的）；
 * 判据只喂结构，不碰 DOM。
 */
function span(text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { text, ...extra }
}

describe('parseScreenView：回包 → 屏幕（形状不认就 null，不拿半屏骗人）', () => {
  it('★ 合法回包：行列/光标/段/输入模式逐项读出，缺省档补齐', () => {
    const view = parseScreenView({
      cols: 80,
      rows: 24,
      cursorX: 3,
      cursorY: 1,
      lines: [[span('ok '), span('bad', { fg: 'rgb(255, 0, 0)', bold: true })], [span('$ ')]],

      modes: { mouseTracking: 'vt200', applicationCursorKeys: true, bracketedPaste: false },
    })
    expect(view).not.toBeNull()
    expect(view?.cols).toBe(80)
    expect(view?.rows).toBe(24)
    expect(view?.cursorX).toBe(3)
    expect(view?.cursorY).toBe(1)
    expect(view?.lines).toHaveLength(2)
    expect(view?.lines[0]).toEqual([
      { text: 'ok ' },
      { text: 'bad', fg: 'rgb(255, 0, 0)', bold: true },
    ])
    expect(view?.modes).toEqual({ mouseTracking: 'vt200', applicationCursorKeys: true, bracketedPaste: false })
  })

  it('形状不认识就 null（缺行列 / lines 不是数组 / 不是对象）', () => {
    expect(parseScreenView(null)).toBeNull()
    expect(parseScreenView('屏幕')).toBeNull()
    expect(parseScreenView({ cols: 80, rows: 24, cursorX: 0, cursorY: 0 })).toBeNull()
    expect(parseScreenView({ cols: 80, rows: 24, cursorX: 0, cursorY: 0, lines: 'x' })).toBeNull()
    expect(parseScreenView({ cols: -1, rows: 24, cursorX: 0, cursorY: 0, lines: [] })).toBeNull()
    // 一行不是数组 ⇒ 整屏不认（半屏比空屏更误导）
    expect(parseScreenView({ cols: 80, rows: 24, cursorX: 0, cursorY: 0, lines: [[span('a')], 'b'] })).toBeNull()
  })

  it('坏段被丢掉、光标夹到非负整数、没有 modes 就用缺省档', () => {
    const view = parseScreenView({
      cols: 10.9,
      rows: '24',
      cursorX: -2,
      cursorY: 1.7,
      lines: [[span('a'), null, { text: '' }, { not: 'text' }, span('b', { underline: 'yes', dim: true })]],
    })
    expect(view).toBeNull() // rows 不是数字
    const ok = parseScreenView({
      cols: 10.9,
      rows: 24,
      cursorX: -2,
      cursorY: 1.7,
      lines: [[span('a'), null, { text: '' }, { not: 'text' }, span('b', { underline: 'yes', dim: true })]],
    })
    expect(ok?.cols).toBe(10)
    expect(ok?.cursorX).toBe(0)
    expect(ok?.cursorY).toBe(1)
    expect(ok?.lines[0]).toEqual([{ text: 'a' }, { text: 'b', dim: true }])
    expect(ok?.modes).toEqual(DEFAULT_MODES)
  })
})

describe('parseStatus / parseFrame：SSE 帧（snapshot / chunk / status）', () => {
  it('★ 三种帧 + 坏数据（JSON 不合法 / 未知 kind / status 缺字段 ⇒ null）', () => {
    expect(parseStatus({ kind: 'running' })).toEqual({ kind: 'running' })
    expect(parseStatus({ kind: 'exited', exitCode: 1, signal: null })).toEqual({ kind: 'exited', exitCode: 1, signal: null })
    expect(parseStatus({ kind: 'exited', exitCode: 'x' })).toEqual({ kind: 'exited', exitCode: null, signal: null })
    expect(parseStatus({ kind: '什么' })).toBeNull()

    expect(parseFrame('{"kind":"chunk","text":"hi","prompt":"$"}')).toEqual({ kind: 'chunk', text: 'hi', prompt: '$' })
    expect(parseFrame('{"kind":"snapshot","text":"整段","status":{"kind":"running"}}')).toEqual({
      kind: 'snapshot',
      text: '整段',
      status: { kind: 'running' },
    })
    expect(parseFrame('{"kind":"status","status":{"kind":"exited","exitCode":0,"signal":null}}')).toEqual({
      kind: 'status',
      status: { kind: 'exited', exitCode: 0, signal: null },
    })
    expect(parseFrame('not json')).toBeNull()
    expect(parseFrame('{"kind":"心跳"}')).toBeNull()
    expect(parseFrame('{"kind":"status"}')).toBeNull()
    expect(parseFrame('{"kind":"snapshot"}')).toEqual({ kind: 'snapshot', text: '', status: null })
    expect(parseFrame('{"kind":"chunk"}')).toEqual({ kind: 'chunk', text: '', prompt: null })
  })
})

describe('screenRows：一屏 → 行/格（光标切分 + 宽字符按列算）', () => {
  function view(lines: Array<Array<Record<string, unknown>>>, cursorX: number, cursorY: number) {
    const parsed = parseScreenView({ cols: 20, rows: lines.length, cursorX, cursorY, lines })
    if (parsed === null) throw new Error('屏幕造错了')
    return parsed
  }

  it('★ 光标落在段中间：切成 前 / 光标格 / 后（同一段样式保留）', () => {
    const rows = screenRows(view([[span('abc'), span('de', { fg: 'red' })]], 2, 0))
    expect(rows).toHaveLength(1)
    const cells = rows[0]?.cells ?? []
    expect(cells.map((cell) => cell.text)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(cells.map((cell) => cell.cursor)).toEqual([false, false, true, false, false])
    expect(cells[3]?.style).toEqual({ fg: 'red' })
    expect(cells[2]?.style).toEqual({})
  })

  it('光标在同一行第二段里也能切开（旧页按「行内已画长度」找位置）', () => {
    const rows = screenRows(view([[span('ab'), span('cd', { bold: true })]], 3, 0))
    expect((rows[0]?.cells ?? []).map((cell) => cell.cursor)).toEqual([false, false, false, true])
  })

  it('光标越过行尾 / 空行：补一格空格当光标（旧页 el(span.tcur," ") 同款）', () => {
    const rows = screenRows(view([[span('ab')], []], 5, 0))
    const cells = rows[0]?.cells ?? []
    expect(cells).toHaveLength(3)
    expect(cells[2]).toEqual({ text: ' ', style: {}, cursor: true })
    // 空行上的光标：也是补一格
    const empty = screenRows(view([[span('ab')], []], 0, 1))
    expect(empty[1]?.cells).toEqual([{ text: ' ', style: {}, cursor: true }])
  })

  it('宽字符占两列：光标列号按显示宽算（中文行里不偏格——旧页用字符个数，这里判据钉正确值）', () => {
    // 「中」占 1 个码点/2 列：cursorX=2 应该落在「文」上（列 2 起），而不是「中」之后的第一格
    const rows = screenRows(view([[span('中文')]], 2, 0))
    expect((rows[0]?.cells ?? []).map((cell) => [cell.text, cell.cursor])).toEqual([
      ['中', false],
      ['文', true],
    ])
    const atEnd = screenRows(view([[span('中文')]], 4, 0))
    expect(atEnd[0]?.cells[2]).toEqual({ text: ' ', style: {}, cursor: true })
  })

  it('光标超出行数（服务端光标不在已给的行里）：不硬造光标，行照原样画', () => {
    const rows = screenRows(view([[span('a')]], 0, 9))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.cells).toEqual([{ text: 'a', style: {}, cursor: false }])
  })
})
