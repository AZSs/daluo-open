import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

/**
 * **mods 的 TUI 渲染面**（`X-03`，spec/mods.md）：状态带真的进 frame、在输入框上方、进高度预算、超宽要裁。
 *
 * **内核判据不在这里**：沙箱逃逸 / 树校验 / 加载与坏 mod 隔离在 `packages/core/test/mods.test.ts`——
 * 那部分与渲染端无关，CLI 与 server 共用，放在 CLI 测试里会让人以为「只有 TUI 有 mods」。
 */

/** AC-4 的**渲染面**：状态带真的进 frame、且在输入框上方；没有 mod 时**逐字不变**。 */
describe('状态带进 frame（AC-4）', () => {
  it('[AC-4] ★ 有 mod ⇒ 状态带在「输入框上方」；没有 ⇒ 与改动前逐字一致', async () => {
    const { frameView } = await import('../src/tui/frame.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const 基 = {
      表头: 'H', body: [], menu: [], prompt: [], inputRows: [], status: 'S', 队列行: null,
      busy: false, 内容宽: 40, 主题: DARK,
    } as never
    const 无 = JSON.stringify(frameView(基))
    const 空带 = JSON.stringify(frameView({ ...(基 as object), modBand: [] } as never))
    expect(空带, '空状态带必须与「没有这个参数」逐字一样').toBe(无)
    const 有 = frameView({ ...(基 as object), modBand: ['mod 说：甲'] } as never)
    expect(JSON.stringify(有)).toContain('mod 说：甲')
  })
})

/** AC-4 位置：状态带必须在**输入框上方**（与 wave 的 AbovePrompt 同位置）。 */
describe('状态带的位置（AC-4）', () => {
  it('[AC-4] ★ 状态带在输入区**之前**（不是之后、不是状态栏里）', async () => {
    const { frameView } = await import('../src/tui/frame.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const { createElement: h } = await import('react')
    const { Text } = await import('ink')
    const view = frameView({
      表头: 'H', body: [], menu: [], prompt: [],
      inputRows: [h(Text, { key: 'i' }, 'INPUT区')],
      status: 'STATUS', 队列行: null, busy: false, 内容宽: 40, 主题: DARK,
      modBand: ['MOD带'],
    } as never)
    const s = JSON.stringify(view)
    const 带位 = s.indexOf('MOD带')
    const 输入位 = s.indexOf('INPUT区')
    expect(带位).toBeGreaterThanOrEqual(0)
    expect(输入位).toBeGreaterThanOrEqual(0)
    expect(带位, '状态带必须在输入区上方').toBeLessThan(输入位)
  })
})

/**
 * 第一轮审查 P0 的闭环判据：**状态带行数必须进高度预算**。
 *
 * 不测 `app.ts`（那是 React 组件，起渲染器成本高），测**同一条算式**：`bodyHeight` 的
 * `extraRows` 里加不加状态带行数，结果必须不同 —— 而 `app.ts` 里那份算式只有一处。
 */
describe('高度预算（X-03 审查 P0）', () => {
  it('★ 状态带 N 行 ⇒ 消息区高度少 N 行（否则滚动/翻页全按错的 height 算）', async () => {
    const { bodyHeight } = await import('../src/tui/layout.ts')
    const 无 = bodyHeight(40, 0)
    const 带2 = bodyHeight(40, 2)
    expect(带2).toBe(无 - 2)
    // 下限 3 仍成立（状态带再多也不会把消息区压成 0）
    expect(bodyHeight(8, 5)).toBe(3)
  })

  it('★ `app.ts` 的算式里含 `状态带行数`（源码级，防装配处漏传）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/tui/app.ts', import.meta.url), 'utf8')
    expect(src).toContain('状态带行数')
    // 只取 `bodyHeight(` 之后的那一行参数（算式里有括号，不能用 `[^)]*` 跨）
    const 算式行 = src.split('\n').find((l) => l.includes('bodyHeight(termRows'))
    expect(算式行, '要找到那行算式').toBeDefined()
    // **只看代码部分**：行尾注释里也写着「状态带行数」，用它判定会假通过（本轮实测）
    const 代码部分 = (算式行 ?? '').split('//')[0] ?? ''
    expect(代码部分).toContain('状态带行数')
  })
})

/** AC-10：TUI 面板先只读显示第一块，且在状态带之前、输入区之前。 */
describe('TUI 面板（AC-10）', () => {
  it('[AC-10] ★ 面板行在状态带之前、输入区之前', async () => {
    const { frameView } = await import('../src/tui/frame.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const { createElement: h } = await import('react')
    const { Text } = await import('ink')
    const view = frameView({
      表头: 'H', body: [], menu: [], prompt: [], inputRows: [h(Text, { key: 'i' }, 'INPUT区')],
      status: 'S', 队列行: null, busy: false, 内容宽: 40, 主题: DARK,
      modPane: ['PANEL行'], modBand: ['BAND行'],
    } as never)
    const s = JSON.stringify(view)
    const 面板 = s.indexOf('PANEL行')
    const 带 = s.indexOf('BAND行')
    const 输入 = s.indexOf('INPUT区')
    expect(面板).toBeGreaterThanOrEqual(0)
    expect(面板, '面板在状态带之前').toBeLessThan(带)
    expect(带, '状态带在输入区之前').toBeLessThan(输入)
  })

  it('[AC-17] ★ 状态行在状态带之后、输入区之前', async () => {
    const { frameView } = await import('../src/tui/frame.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const { createElement: h } = await import('react')
    const { Text } = await import('ink')
    const view = frameView({
      表头: 'H', body: [], menu: [], prompt: [], inputRows: [h(Text, { key: 'i' }, 'INPUT区')],
      status: 'S', 队列行: null, busy: false, 内容宽: 40, 主题: DARK,
      modBand: ['BAND行'], modStatus: ['STATUS行'], modToast: ['TOAST行'],
    } as never)
    const s = JSON.stringify(view)
    const 带 = s.indexOf('BAND行')
    const 状 = s.indexOf('STATUS行')
    const 提示 = s.indexOf('TOAST行')
    const 输入 = s.indexOf('INPUT区')
    expect(带).toBeGreaterThanOrEqual(0)
    expect(带).toBeLessThan(状)
    expect(状).toBeLessThan(提示)
    expect(提示).toBeLessThan(输入)
  })

  it('[AC-20] ★ CLI 走 ctx.mods 服务，不再手工 createModManager', async () => {
    const src = await readFile(new URL('../src/tui/tui.ts', import.meta.url), 'utf8')
    expect(src).toContain('applyMods(s.decision')
    expect(src).not.toContain('createModManager(')
  })

  it('★ app.ts 的高度预算里含 面板行s（源码级，防装配处漏传）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/tui/app.ts', import.meta.url), 'utf8')
    const 算式行 = src.split('\n').find((l) => l.includes('bodyHeight(termRows'))
    expect(算式行).toBeDefined()
    const 代码部分 = (算式行 ?? '').split('//')[0] ?? ''
    expect(代码部分).toContain('面板总行')
  })
})

/** 第一轮审查 P1-a：超宽状态带必须在 frame 侧裁掉（否则 Ink 折行 ⇒ 实际行数超预算）。 */
describe('超宽裁剪（X-03 审查 P1-a）', () => {
  it('★ 超宽行被裁到内容宽并给省略号（不是折成两行）', async () => {
    const { frameView } = await import('../src/tui/frame.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const 长 = 'x'.repeat(100)
    const view = frameView({
      表头: 'H', body: [], menu: [], prompt: [], inputRows: [], status: 'S', 队列行: null,
      busy: false, 内容宽: 20, 主题: DARK, modBand: [长],
    } as never)
    const s = JSON.stringify(view)
    expect(s).toContain('…')
    expect(s.length, '不该把 100 个字符原样画出来').toBeLessThan(2000)
    expect(s).not.toContain(长)
  })
})
