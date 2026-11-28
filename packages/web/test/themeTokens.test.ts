import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * **[AC-68] 配色归一：组件规则里不许再有硬编码色**（`D-24`，`U-33` P2-1）。
 *
 * 真实现场：暖灰阶只换了 `:root` 的 7 个 token，而组件里还散着 76 处写死的颜色
 * （`app-cards.css` 的 `#8a8f98` 冷灰、`#4f8cff` 冷蓝、`app-panels.css` 的 `#3fb950` 绿…），
 * 暖化后它们更显眼。更隐蔽的是**写错 token 名**：`var(--fg-dim, #8a8f98)` / `var(--ok, #3fb950)`
 * —— 本仓根本没有 `--fg-dim`/`--ok`，规则一直在用**回退值**，看起来"用了 token"其实没生效。
 *
 * 判据：硬编码 hex 只允许出现在 ①token 定义行（`--name: #…`）②注释 ③本文件的自检样本里；
 * 并且彩色前景 / 头像面 / 品牌面在浅色与深色主题里**各定义一次**（同一套语义名）。
 */
const 目录 = new URL('../src/styles/', import.meta.url)
const 文件s = readdirSync(目录).filter((f) => f.endsWith('.css')).sort()

interface 违规 { readonly file: string; readonly line: number; readonly text: string }

/** 扫一份 CSS：返回「非 token/注释行里出现硬编码色」的清单（纯函数式，判据直接调）。 */
function 扫硬编码色(文本: string, file: string): 违规[] {
  const out: 违规[] = []
  文本.split('\n').forEach((行, i) => {
    // 注释与 token 定义（`--x: #hex`，可在一行里多处）合法；剩下的 hex 就是写死在规则里的色
    const 去注释 = 行.replace(/\/\*.*?\*\//gu, '')
    if (/^\s*(\*|\/\*)/u.test(去注释)) return
    const 去token = 去注释.replace(/--[\w-]+\s*:\s*#[0-9a-fA-F]{3,8}\b/gu, '')
    if (/#[0-9a-fA-F]{3,8}\b/u.test(去token)) out.push({ file, line: i + 1, text: 行.trim() })
  })
  return out
}

const 全部 = 文件s.map((file) => ({ file, 文本: readFileSync(new URL(file, 目录), 'utf8') }))

describe('[AC-68] 配色归一（token 化）', () => {
  it('★ 组件规则里零硬编码色（只允许 token 定义与注释）', () => {
    const 违规 = 全部.flatMap(({ file, 文本 }) => 扫硬编码色(文本, file))
    expect(违规, `这些行还在写死颜色：\n${违规.map((v) => `${v.file}:${v.line} ${v.text}`).join('\n')}`).toEqual([])
  })

  it('★ 不再引用不存在的 token（`--fg-dim`/`--fg-link`/`--ok`/`--bad` 从来就没定义过）', () => {
    const 源 = 全部.map((x) => x.文本).join('\n')
    for (const 坏 of ['--fg-dim', '--fg-link', '--ok', '--bad']) {
      expect(源, `★ var(${坏}) 会一直吃回退值——看起来用了 token，其实没生效`).not.toContain(坏)
    }
  })

  it('★ 同一套语义 token 在浅色与深色主题各定义一次', () => {
    const 全部文本 = 全部.map((x) => x.文本).join('\n')
    for (const token of ['--on-accent', '--avatar-from', '--avatar-to', '--brand-from', '--brand-to']) {
      const 次数 = 全部文本.split(`${token}:`).length - 1
      expect(次数, `★ ${token} 必须浅/深各一份（实际 ${String(次数)}）`).toBe(2)
    }
  })

  it('★ 自检：故意塞一处违规样本 ⇒ 扫得出来（闸不许在空集上恒真）', () => {
    expect(扫硬编码色('.x { color: #8a8f98; }', '样本.css')).toHaveLength(1)
    expect(扫硬编码色(':root { --text: #8a8f98; }', '样本.css')).toHaveLength(0)
    expect(扫硬编码色('/* 冷灰 #8a8f98 */', '样本.css')).toHaveLength(0)
  })
})
