import { describe, expect, it } from 'vitest'

import { 渲染面板行s, 移动选中 } from '../src/tui/mod-pane.ts'

/**
 * **TUI 面板渲染**（`X-03`，AC-10/AC-11）：树拍成「行 + 按钮 key」，焦点/Enter 靠它定位。
 *
 * 判据：①Button 行带 key、Text 换行拆行；②超过上限时如实折叠；③选中在按钮间循环。
 */
describe('TUI mod 面板', () => {
  it('[AC-11] ★ Button 行带 key；Text 的 \\n 拆成多行', () => {
    const 行s = 渲染面板行s({
      type: 'Box',
      flexDirection: 'column',
      children: [
        { type: 'Text', text: '标题\n副标题' },
        { type: 'Button', key: 'go', label: '点我' },
      ],
    }, 40, 6)
    expect(行s).toEqual([
      { 文本: '标题' },
      { 文本: '副标题' },
      { 文本: '[点我]', 键: 'go' },
    ])
  })

  it('[AC-11] ★ 超行折叠：最多 N 行，最后一行说还剩几行', () => {
    const 行s = 渲染面板行s({ type: 'Code', source: '1\n2\n3\n4\n5' }, 40, 3)
    expect(行s.length).toBe(3)
    expect(行s[2]?.文本).toContain('另有')
  })

  it('[AC-11] ★ 多行 Button 只在第一行带 key；Box row 里的按钮仍可选中', () => {
    const 多行 = 渲染面板行s({ type: 'Button', key: 'go', label: '第一行\n第二行' }, 40, 6)
    expect(多行[0]).toEqual({ 文本: '[第一行', 键: 'go' })
    expect(多行[1]).toEqual({ 文本: '第二行]' })

    const 行内 = 渲染面板行s({
      type: 'Box',
      flexDirection: 'row',
      children: [{ type: 'Text', text: '前' }, { type: 'Button', key: 'go', label: '点' }],
    }, 40, 6)
    expect(行内).toEqual([{ 文本: '前[点]', 键: 'go' }])
  })

  it('[AC-11] ★ Progress 保留字符条（不是只有百分比）', () => {
    const 行s = 渲染面板行s({ type: 'Progress', label: '下载', value: 1, max: 4 }, 40, 6)
    expect(行s[0]?.文本).toContain('█')
    expect(行s[0]?.文本).toContain('25%')
  })

  it('[AC-11] ★ Markdown/Code 只裁首尾空行，内部空行保留', () => {
    const 文 = 渲染面板行s({ type: 'Markdown', text: '\n\na\n\nb\n\n' }, 40, 6)
    expect(文.map((l) => l.文本)).toEqual(['a', '', 'b'])
    const 码 = 渲染面板行s({ type: 'Code', source: 'x\n\ny' }, 40, 6)
    expect(码.map((l) => l.文本)).toEqual(['x', '', 'y'])
  })

  it('[AC-11] ★ 普通 Text 的空行仍跳过（不占高度）', () => {
    const 行s = 渲染面板行s({ type: 'Text', text: '\n\na\n\nb' }, 40, 6)
    expect(行s.map((l) => l.文本)).toEqual(['a', 'b'])
  })

  it('[AC-11] ★ 选中在按钮间循环', () => {
    expect(移动选中(0, 3, -1)).toBe(2)
    expect(移动选中(2, 3, 1)).toBe(0)
    expect(移动选中(5, 0, 1)).toBe(0)
  })

  it('★ app.ts 里真的把面板按钮接到 manager.事件（源码级）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/tui/app.ts', import.meta.url), 'utf8')
    expect(src).toContain("key.ctrl && input === 'p'")
    expect(src).toContain('props.modPane?.press?.')
    // 焦点只吞可打印键：Ctrl+C/D/F/O/U 必须继续走到壳级处理
    expect(src).toContain("!key.ctrl && !key.meta && input >= ' '")
    // press 的错误要落在屏上，不能 void 丢弃
    expect(src).toContain('setModError')
  })

  it('[AC-12] ★ tui.ts 在会话起来后派发 session.start（源码级）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/tui/tui.ts', import.meta.url), 'utf8')
    expect(src).toContain("mods.钩子('session.start'")
  })
})
