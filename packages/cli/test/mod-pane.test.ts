import { describe, expect, it } from 'vitest'

import { 渲染面板行s, 移动选中, 追加输入, 退格输入, 换选项, 夹光标, 移动输入光标, 插入输入, 退格输入在 } from '../src/tui/mod-pane.ts'

/**
 * **TUI 面板渲染**（`X-03`，AC-10/AC-46）：树拍成「行 + 按钮 key」，焦点/Enter 靠它定位。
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
    expect(行s.slice(0, 2)).toEqual([{ 文本: '标题' }, { 文本: '副标题' }])
    expect(行s[2]).toMatchObject({ 文本: '[点我]', 键: 'go', 控件: 'press' })
  })

  it('[AC-11] ★ 超行折叠：最多 N 行，最后一行说还剩几行', () => {
    const 行s = 渲染面板行s({ type: 'Code', source: '1\n2\n3\n4\n5' }, 40, 3)
    expect(行s.length).toBe(3)
    expect(行s[2]?.文本).toContain('另有')
  })

  it('[AC-11] ★ 多行 Button 只在第一行带 key；Box row 里的按钮仍可选中', () => {
    const 多行 = 渲染面板行s({ type: 'Button', key: 'go', label: '第一行\n第二行' }, 40, 6)
    expect(多行[0]).toMatchObject({ 文本: '[第一行', 键: 'go', 控件: 'press' })
    expect(多行[1]).toEqual({ 文本: '第二行]' })

    const 行内 = 渲染面板行s({
      type: 'Box',
      flexDirection: 'row',
      children: [{ type: 'Text', text: '前' }, { type: 'Button', key: 'go', label: '点' }],
    }, 40, 6)
    expect(行内[0]).toMatchObject({ 文本: '前[点]', 键: 'go', 控件: 'press' })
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

  it('[AC-23] ★ Raster 按 rows/columns 切成多行', () => {
    const 行s = 渲染面板行s({ type: 'Raster', cells: 'abcd', columns: 2, rows: 2 }, 40, 6)
    expect(行s.map((l) => l.文本)).toEqual(['ab', 'cd'])
  })

  it('[AC-15] ★ Input 可挂 submit、Select 可挂 select；本地草稿覆盖显示值', () => {
    const 行s = 渲染面板行s({
      type: 'Box',
      flexDirection: 'column',
      children: [
        { type: 'Input', key: 'name', label: '名字', value: '初始' },
        { type: 'Select', key: 'pick', options: [{ value: 'a' }, { value: 'b' }] },
      ],
    }, 40, 6, { name: '草稿', pick: 'b' })
    expect(行s[0]).toMatchObject({ 键: 'name', 控件: 'submit' })
    expect(行s[0]?.文本).toContain('草稿')
    expect(行s[1]).toMatchObject({ 键: 'pick', 控件: 'select' })
    expect(行s[1]?.文本).toContain('b')
  })

  it('[AC-15] ★ 输入追加/退格；Select ←/→ 循环（当前值不在 options 从第一项起）', () => {
    const 选 = { type: 'Select' as const, key: 's', options: [{ value: 'a' }, { value: 'b' }, { value: 'c' }] }
    expect(追加输入('ab', 'c')).toBe('abc')
    expect(退格输入('abc')).toBe('ab')
    expect(换选项(选, 'a', 1)).toBe('b')
    expect(换选项(选, 'a', -1)).toBe('c')
    expect(换选项(选, 'zzz', 1)).toBe('a')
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
    expect(src).toContain("触发('submit'")
    expect(src).toContain("触发('select'")
    // 草稿必须随树更新 / Esc 清掉，且用无原型对象（constructor/__proto__ 作 key 安全）
    expect(src).toContain('}, [modPanes])')
    expect(src).toContain('setModDrafts(Object.create(null)')
    expect(src).toContain('Object.assign(Object.create(null)')
    // Select 提交前校验当前值仍在 options（旧草稿不发出去）
    expect(src).toContain('options.some((o) => o.value === 候选)')
  })

  it('[AC-12] ★ tui.ts 在会话起来后派发 session.start（源码级）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/tui/tui.ts', import.meta.url), 'utf8')
    expect(src).toContain("mods.钩子('session.start'")
  })

  it('[AC-46] ★ Input 光标：左右移动、中间插入、光标处退格、边界夹紧', () => {
    expect(移动输入光标('abc', 1, -1)).toBe(0)
    expect(移动输入光标('abc', 2, 1)).toBe(3)
    expect(移动输入光标('abc', 0, -1)).toBe(0)
    expect(移动输入光标('abc', 3, 1)).toBe(3)
    expect(插入输入('ac', 1, 'b')).toEqual({ 文本: 'abc', 光标: 2 })
    expect(插入输入('', 0, '你')).toEqual({ 文本: '你', 光标: 1 })
    expect(退格输入在('abc', 2)).toEqual({ 文本: 'ac', 光标: 1 })
    expect(退格输入在('abc', 0)).toEqual({ 文本: 'abc', 光标: 0 })
    expect(夹光标('ab', 99)).toBe(2)
    expect(夹光标('ab', -3)).toBe(0)
  })
})
