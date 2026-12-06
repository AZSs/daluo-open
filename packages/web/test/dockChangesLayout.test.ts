import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * 变更面板的布局回归（2026-12-06，用户截图：右栏「变更」页签下半截整块空白，列表一个文件都看不见）。
 *
 * 根因：页签 id `diff` 被直接当成**视图修饰类**贴在 `.dock-body-wrap` / `.dock-body` 上，
 * 而 `diff` 也是内容类（旧的行内 diff 块，规则里有 `flex: 0 0 auto; max-height: 46%`）。
 * 同名 ⇒ 遗留规则命中整块面板：46%（412px）再叠一层 46%（185px），
 * 头 31 + 筛选 33 + 提交提议卡 179 就把它吃干净了，列表区算出 **0px**。
 *
 * 几何只有真浏览器量得到，单测钉的是**病因**（类名不撞 + 列表区认领高度），
 * 行为侧靠打包后 CDP 实测复核（`.diff-sections` 高度必须 > 0）。
 */
const 读 = (相对: string): string => readFileSync(new URL(相对, import.meta.url), 'utf8')
const dock = 读('../src/styles/app-dock.css')
const shell = 读('../src/styles/app-shell.css')
const dockTsx = 读('../src/components/Dock.tsx')

describe('变更面板：列表区不能被压成 0 高', () => {
  it('★ 列表区自己认领剩余高度（`flex: 1 1 0`），不靠内容撑', () => {
    const 起 = dock.indexOf('.diff-sections {')
    expect(起).toBeGreaterThan(-1)
    const 规则 = dock.slice(起, dock.indexOf('}', 起))
    expect(规则).toContain('flex: 1 1 0')
    expect(规则).toContain('min-height: 0')
  })

  it('★ 视图修饰类不叫 `diff`（否则撞上内容类的 46% 上限）', () => {
    // 1) 两处渲染都换了名
    expect(dockTsx).not.toContain('dock-body diff')
    expect(dockTsx).toContain("dock-body-wrap ${tab === 'diff' ? 'changes' : tab}")
    // 2) 样式表里确实有 `.changes` 这一支，且没有任何裸 `.diff { … }` 块会再命中它
    expect(dock).toContain('.dock-body.changes')
    expect(dock).not.toMatch(/(^|\n)\s*\.diff\s*\{/)
    expect(shell).not.toMatch(/(^|\n)\s*\.diff\s*\{/)
    expect(shell).not.toContain('max-height: 46%')
  })

  it('★ 占位提示（读取 diff…）仍拿得到自己的样式', () => {
    const 起 = dock.indexOf('.diff-section .hunk {')
    expect(起).toBeGreaterThan(-1)
    const 规则 = dock.slice(起, dock.indexOf('}', 起))
    expect(规则).toContain('color: var(--text-3)')
    expect(规则).toContain('padding: 2px 10px')
  })
})
