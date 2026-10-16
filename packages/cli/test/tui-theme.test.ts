/**
 * 主题判据（spec/tui.md 刀19）。
 *
 * 三条主线：
 * ① **浅色主题必须真的可读**：白底上 `yellow` 约 1.1:1、`white` 等于没画——所以浅色预设里
 *    **每个槽都必须是 hex，且对白底 ≥ 4.5:1**（WCAG AA 正文）。这条只有 hex 才算得出来
 *    （色名没有确定颜色），也是「浅色主题不是换个色名了事」的机械化表达。
 * ② **缺省外观不许漂**：深色预设逐条钉住刀19 之前散在各文件里的那些字面量。
 * ③ **探测与判定**：`COLORFGBG` 的各种形状（含探不到的那几种）与三态的归宿。
 */
import chalk from 'chalk'
import { describe, expect, it } from 'vitest'
import {
  DARK, LIGHT, THEMES, THEME_CHOICES, resolveTheme, 染色, 主题名, 探测终端底色, type Theme, type ThemeSlots,
} from '../src/tui/theme.ts'
import { bodyLines, emptyTui, lineColor, type TuiEntry } from '../src/tui/screen.ts'
import { renderMarkdownToAnsi } from '../src/tui/markdown.ts'

/** chalk 在非 TTY 下自动关色；本组要断言「颜色真的打出来了」，所以显式开、用完还原。 */
const 原级别 = chalk.level
function 在色深<T>(level: 1 | 3, f: () => T): T {
  chalk.level = level
  try { return f() } finally { chalk.level = 原级别 }
}

/* --- WCAG 对比度（判据自己的算法，不进产品代码）------------------------------------- */

const 线性 = (c: number): number => {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
/** 相对亮度（hex 形如 `#rrggbb`）。 */
function 相对亮度(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return 0.2126 * 线性(r) + 0.7152 * 线性(g) + 0.0722 * 线性(b)
}
/** 对比度（WCAG 2.1）：`(L1+0.05)/(L2+0.05)`，亮的那份在上。 */
function 对比度(a: string, b: string): number {
  const [x, y] = [相对亮度(a), 相对亮度(b)].sort((p, q) => q - p)
  return ((x ?? 0) + 0.05) / ((y ?? 0) + 0.05)
}

const 槽 = Object.keys(DARK.色) as (keyof ThemeSlots)[]

describe('主题预设自洽（刀19）', () => {
  it('两套主题的槽键集**完全相同**、每槽都有色值（缺一个槽就是渲染时 undefined）', () => {
    expect(Object.keys(LIGHT.色).sort()).toEqual(Object.keys(DARK.色).sort())
    for (const s of 槽) {
      expect(DARK.色[s], `深色缺槽 ${s}`).toBeTruthy()
      expect(LIGHT.色[s], `浅色缺槽 ${s}`).toBeTruthy()
    }
    expect(槽.length).toBeGreaterThanOrEqual(16)
  })

  it('★ 深色预设 = 刀19 之前的那些字面量（逐条钉住：改它就是改所有用户的缺省外观，必须是有意的）', () => {
    expect(DARK.色).toEqual({
      用户: 'green',
      工具进行中: 'yellow',
      工具成功: 'green',
      工具失败: 'red',
      系统: 'gray',
      次要: 'gray',
      强调: 'cyan',
      忙碌: 'yellow',
      行内代码: 'yellow',
      链接: 'blue',
      语法关键字: 'blue',
      语法类型: 'cyan',
      语法字面量: 'magenta',
      语法属性: 'yellow',
      语法字符串: 'green',
      语法标点: 'white',
    })
    expect(THEMES.dark).toBe(DARK)
    expect(THEMES.light).toBe(LIGHT)
  })

  it('★ 浅色预设：每槽都是 hex，且**对白底 ≥ 4.5:1**（WCAG AA；白底上 yellow/white 那种色名不可读）', () => {
    for (const s of 槽) {
      const 色 = LIGHT.色[s]
      expect(色, `${s} 必须是 hex（色名在白底上没有确定对比度可算）`).toMatch(/^#[0-9a-f]{6}$/u)
      const 比 = 对比度(色, '#ffffff')
      expect(比, `${s}=${色} 对白底只有 ${比.toFixed(2)}:1，低于 4.5:1`).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('色值 → 染色函数（刀19）', () => {
  it('色名 → 对应 ANSI（16 色下逐字节可断）', () => {
    在色深(1, () => {
      expect(染色('green')('x')).toBe('\x1b[32mx\x1b[39m')
      expect(染色('gray')('x')).toBe('\x1b[90mx\x1b[39m')
      expect(染色('red')('x')).toBe('\x1b[31mx\x1b[39m')
    })
  })

  it('hex → 真彩色（降级那件事由 chalk 负责，这里只钉「传对了」）', () => {
    在色深(3, () => {
      expect(染色(LIGHT.色.用户)('x')).toBe('\x1b[38;2;26;79;191mx\x1b[39m') // #1a4fbf
    })
  })

  it('未知色名 → **原样返回不染**（一个错字不该让整屏渲染崩掉，也不许悄悄套个洋红顶上）', () => {
    expect(染色('这不是色名')('x')).toBe('x')
    expect(染色('grayish')('x')).toBe('x')
  })
})

describe('终端底色探测与主题判定（刀19）', () => {
  it('COLORFGBG：0–6 深 / 8–15 亮；7（中灰）与解析不出的一律「探不到」', () => {
    expect(探测终端底色({ COLORFGBG: '15;0' })?.底).toBe('dark')
    expect(探测终端底色({ COLORFGBG: '0;4' })?.底).toBe('dark')
    expect(探测终端底色({ COLORFGBG: '0;15' })?.底).toBe('light')
    expect(探测终端底色({ COLORFGBG: '0;default;9' })?.底).toBe('light')
    // 7 = #808080 中灰：白底黑底上都说得过去 ⇒ 不猜（宁可说探不到）
    expect(探测终端底色({ COLORFGBG: '0;7' })).toBeUndefined()
    expect(探测终端底色({ COLORFGBG: '0;default' })).toBeUndefined()
    expect(探测终端底色({ COLORFGBG: '   ' })).toBeUndefined()
    expect(探测终端底色({})).toBeUndefined()
  })

  it('依据里带上原始值与色号（回执要能让人自己复核，不是一句「按终端」）', () => {
    const 依据 = 探测终端底色({ COLORFGBG: '15;0' })?.依据 ?? ''
    expect(依据).toContain('COLORFGBG=15;0')
    expect(依据).toContain('0')
    expect(依据).toContain('深色')
  })

  it('resolveTheme 三态：钉的档**不探**；system 探到就跟随、探不到按深色并如实说', () => {
    const 亮环境 = { COLORFGBG: '0;15' }
    // ① 钉的档：来源是设置，环境再亮也不动它
    expect(resolveTheme('light', 亮环境)).toMatchObject({ 来源: 'setting' })
    expect(resolveTheme('light', 亮环境).theme).toBe(LIGHT)
    expect(resolveTheme('dark', 亮环境).theme).toBe(DARK)
    expect(resolveTheme('dark', 亮环境).依据).toContain('设置里钉的是深色')
    // ② system + 探到
    const 跟 = resolveTheme('system', 亮环境)
    expect(跟).toMatchObject({ 来源: 'detected' })
    expect(跟.theme).toBe(LIGHT)
    expect(跟.依据).toContain('COLORFGBG=0;15')
    // ③ system + 探不到：按深色，**但必须说出来**（不假装那是「跟随终端」的结果）
    const 兜底 = resolveTheme('system', {})
    expect(兜底).toMatchObject({ 来源: 'fallback' })
    expect(兜底.theme).toBe(DARK)
    expect(兜底.依据).toContain('没读到 COLORFGBG')
    expect(兜底.依据).toContain('按深色')
    // ④ 坏值（手改坏设置）归一到 system，与 ③ 同路——不崩、不静默换一个别的档
    expect(resolveTheme('purple', {})).toMatchObject({ 来源: 'fallback' })
    expect(resolveTheme(undefined, 亮环境).theme).toBe(LIGHT)
  })

  it('三档的显示名是同一份（面板与回执共用）', () => {
    expect([...THEME_CHOICES]).toEqual(['system', 'dark', 'light'])
    expect([主题名('system'), 主题名('dark'), 主题名('light')]).toEqual(['跟随终端', '深色', '浅色'])
  })
})

describe('主题真的走到了渲染层（刀19）', () => {
  /** 一段带色可言的正文：markdown 行内代码（走 `渲染`/LRU）+ 思维链（走 `染色`）。 */
  const 段: TuiEntry[] = [
    { role: 'assistant', text: '就这一处 `代码`' },
    { role: 'reasoning', text: '想一下' },
  ]
  const 一段 = (主题: Theme): string => bodyLines({ ...emptyTui(), entries: [...段] }, 主题).join('\n')

  it('行首标记的颜色按主题取（缺省 = 深色，故不传主题的老调用方一个字节不变）', () => {
    expect(lineColor('❯ x')).toBe(lineColor('❯ x', DARK))
    expect(lineColor('❯ x', DARK)).toBe('green')
    expect(lineColor('❯ x', LIGHT)).toBe(LIGHT.色.用户)
    expect(lineColor('· 系统提示', LIGHT)).toBe(LIGHT.色.系统)
    expect(lineColor('● 助手正文', LIGHT), '助手正文自带 markdown 的 ANSI，不加外层色').toBeUndefined()
  })

  it('★ 同一段正文换主题后**真的重渲**（markdown 缓存键含主题名——否则会把上一套颜色的 ANSI 端上屏）', () => {
    在色深(3, () => {
      const 深 = 一段(DARK)
      const 浅 = 一段(LIGHT)
      expect(深).not.toBe(浅)
      expect(深).toContain('\x1b[33m') // 行内代码：yellow
      expect(浅, '浅色下不许再出现 yellow（白底上读不出来）').not.toContain('\x1b[33m')
      expect(浅).toContain('38;2;138;75;0') // #8a4b00
      // 再各渲一次（第二次命中 LRU）：两套主题各自稳定，且不许互相串色
      expect(一段(DARK)).toBe(深)
      expect(一段(LIGHT)).toBe(浅)
    })
  })
})
