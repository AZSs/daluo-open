/**
 * 品牌标记（大罗祥云）的判据。
 *
 * 为什么单独一片：这个标记的几何是**描摹**来的（`.scratch/brand-mark/trace.py`，见 `src/brand.ts` 头注），
 * 它要同时出现在**三处**（侧栏 logo 行 / 空态 hero / 浏览器 favicon），而三处的**取数路径不同**——
 * 侧栏是服务端拼的字符串、hero 是页内 createElementNS、favicon 是 data URI 里的独立文档。
 * 三处各写一份（或只改一个数）肉眼看不出来，所以判据在这里钉「逐字同源」，不钉「长得像」。
 */
import { describe, expect, it } from 'vitest'

import {
  BRAND_FAVICON_DARK,
  BRAND_FAVICON_LIGHT,
  BRAND_MARK_BOX,
  BRAND_MARK_PATH,
  brandFaviconHref,
  brandFaviconSvg,
  brandMarkSvg,
} from '../src/brand.ts'
import { UI_JS, uiHtml } from '../src/ui.ts'

/** #rrggbb → `rgb(r, g, b)`（页面 token 就是这种写法，用来把 favicon 的色对回主题 token）。 */
function hexToRgb(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16)
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`
}

describe('品牌标记：几何本身', () => {
  it('是描摹产物：三段闭合轮廓，全部落在画板内且居中', () => {
    expect(BRAND_MARK_BOX).toBe(32)
    expect(BRAND_MARK_PATH.startsWith('M')).toBe(true)
    // 三段 = 云体 + 两段飘带（描摹时按 alpha 掩膜分开的轮廓）
    expect(BRAND_MARK_PATH.match(/M/g)?.length, '三段轮廓').toBe(3)
    expect(BRAND_MARK_PATH.endsWith('Z')).toBe(true)
    expect(BRAND_MARK_PATH, '不许有 NaN').not.toContain('NaN')

    const nums = BRAND_MARK_PATH.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
    expect(nums.length, '点数下限：太少的路径不可能是这个形').toBeGreaterThan(200)
    const xs = nums.filter((_, i) => i % 2 === 0)
    const ys = nums.filter((_, i) => i % 2 === 1)
    const min = (a: number[]) => Math.min(...a)
    const max = (a: number[]) => Math.max(...a)
    for (const v of nums) expect(Math.abs(v), '坐标不该跑出画板').toBeLessThanOrEqual(BRAND_MARK_BOX + 1)
    // 居中：描摹器按「长边占满 [1.6, 30.4]、短边按差值一半居中」落位（贝塞尔控制点会略微外扩）
    expect(min(xs), '左边距').toBeGreaterThan(1.0)
    expect(max(xs), '右边距').toBeLessThan(31.5)
    expect(min(ys), '上边距').toBeGreaterThan(4.0)
    expect(max(ys), '下边距').toBeLessThan(28.0)
    expect(Math.abs((min(xs) - 1.6) - (31.5 - max(xs))), '左右留白应大致对称').toBeLessThan(1.2)
  })

  it('路径里不许出现反引号或 ${ ——它要被注入 UI_JS（模板字面量），一个就能让整段脚本失效', () => {
    // 这条闸对应一类真栽过的 bug：注释/字符串里的反引号会**提前闭合** UI_JS 的模板字面量，
    // 而下游判据（断言子串）全绿。这里是几何进入注入点的第一道。
    expect(BRAND_MARK_PATH).not.toContain('`')
    expect(BRAND_MARK_PATH).not.toContain('${')
    expect(BRAND_MARK_PATH).not.toContain('\\')
  })
})

describe('品牌标记：三处同源与取色', () => {
  it('页内标记走 currentColor，且**不带 xmlns**（页面有条结构门限制命名空间字面量出现次数）', () => {
    const svg = brandMarkSvg(20)
    expect(svg).toContain('class="brandMark"')
    expect(svg).toContain(`viewBox="0 0 ${BRAND_MARK_BOX} ${BRAND_MARK_BOX}"`)
    expect(svg).toContain('width="20" height="20"')
    expect(svg).toContain('fill="currentColor"')
    expect(svg).toContain('fill-rule="evenodd"')
    expect(svg).toContain('aria-hidden="true"')
    expect(svg, '内联 SVG 不需要 xmlns').not.toContain('xmlns')
    expect(svg).toContain(BRAND_MARK_PATH)
  })

  it('favicon 是独立文档：带 xmlns、自带暗档、与页内同一份几何', () => {
    const svg = brandFaviconSvg()
    expect(svg.startsWith('<svg xmlns=')).toBe(true)
    expect(svg).toContain('@media (prefers-color-scheme:dark)')
    expect(svg).toContain(BRAND_FAVICON_LIGHT)
    expect(svg).toContain(BRAND_FAVICON_DARK)
    expect(svg, 'favicon 与页内同源').toContain(BRAND_MARK_PATH)
    expect(svg, 'favicon 不许引外部资源').not.toContain('<image')
  })

  it('favicon href 是 data URI：零请求，且编码后不含裸 http(s)（页面另有「无外部地址」门）', () => {
    const href = brandFaviconHref()
    expect(href.startsWith('data:image/svg+xml,')).toBe(true)
    expect(href).not.toMatch(/https?:\/\//)
    expect(decodeURIComponent(href.slice('data:image/svg+xml,'.length))).toBe(brandFaviconSvg())
  })

  it('favicon 的两个色 = 主题里品牌色那两档（改 token 不改这里就会红）', () => {
    const html = uiHtml('/tmp/x', '')
    // 页内标记的色走 --daluo-alias-brand-primary（亮 → neutral-bluish-1000、暗 → neutral-bluish-50）
    expect(html).toContain('.brandMark{')
    expect(html).toContain('color:var(--daluo-alias-brand-primary)')
    expect(html, '亮档 favicon 色 = 亮色主题文字色').toContain(
      `--daluo-static-neutral-bluish-1000:${hexToRgb(BRAND_FAVICON_LIGHT)}`,
    )
    expect(html, '暗档 favicon 色 = 暗色主题文字色').toContain(
      `--daluo-static-neutral-bluish-50:${hexToRgb(BRAND_FAVICON_DARK)}`,
    )
    expect(html, '亮档品牌色指向 1000').toContain('--daluo-alias-brand-primary:var(--daluo-static-neutral-bluish-1000)')
    expect(html, '暗档品牌色指向 50').toContain('--daluo-alias-brand-primary:var(--daluo-static-neutral-bluish-50)')
  })

  it('三处（侧栏 html / hero 的 ui.js / favicon）拿到的是同一份 path', () => {
    const html = uiHtml('/tmp/x', '')
    expect(html, '侧栏').toContain(brandMarkSvg(20))
    expect(UI_JS, 'hero：注入的 path 与 brand.ts 同源').toContain(`path: '${BRAND_MARK_PATH}'`)
    expect(UI_JS, 'hero：走同一个建法（createElementNS，不拼 HTML 字符串）').toContain('hero.appendChild(brandMark(48))')
    expect(decodeURIComponent(brandFaviconHref()), 'favicon').toContain(BRAND_MARK_PATH)
  })
})
