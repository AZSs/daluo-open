/**
 * 品牌标记（大罗祥云）的判据。
 *
 * 为什么单独一片：这个标记的几何是**描摹**来的（`.scratch/brand-mark/trace.py`，见 `src/brand.ts` 头注）。
 * P6 之后它仍要出现在**三处**，只是渲染面从旧页换成了 React（旧页由服务端 `ui/html.ts` 拼、
 * 页内 `createElementNS` 建；两处都已随旧页删除）：
 *   ① 侧栏 logo 行 —— `packages/web/src/components/Sidebar.tsx` 的 `.logoRow .brand`（`brandMarkSvg(20)`，
 *      旧页 `ui/html.ts:34` 同尺寸）；
 *   ② 空态 hero —— `packages/web/src/components/Stream.tsx` 的 `.hero`（`brandMarkSvg(48)`，旧页
 *      `page.js:5105` 的 `brandMark(48)`）；
 *   ③ 浏览器 favicon —— `packages/web/src/main.tsx` 的 `installFavicon()`（`brandFaviconHref()`，旧页
 *      `ui/html.ts:26` 的 `<link rel="icon">`）。
 * 三处共用 `packages/web/src/brand.ts` 一份几何；该文件是 `packages/server/src/brand.ts` 的**逐字副本**
 * （服务端副本是旧页遗留，P6 后只剩本判据在用）⇒ 本文件同时钉「三处都在用」与「两份 path 逐字相等」。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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

/** 品牌色/形状的样式面 = web 侧逐字搬过来的 page.css；`main.tsx` 直接 import 它。 */
const PAGE_CSS = readFileSync(
  join(import.meta.dirname, '..', '..', 'web', 'src', 'styles', 'page.css'),
  'utf8',
)

/** web 侧几何源（逐字副本）与三个消费面：判据按源码文本钉「谁在用它」。 */
const WEB_SRC = join(import.meta.dirname, '..', '..', 'web', 'src')
const WEB_BRAND = readFileSync(join(WEB_SRC, 'brand.ts'), 'utf8')
const SERVER_BRAND = readFileSync(join(import.meta.dirname, '..', 'src', 'brand.ts'), 'utf8')
const SIDEBAR = readFileSync(join(WEB_SRC, 'components', 'Sidebar.tsx'), 'utf8')
const STREAM = readFileSync(join(WEB_SRC, 'components', 'Stream.tsx'), 'utf8')
const MAIN = readFileSync(join(WEB_SRC, 'main.tsx'), 'utf8')

/** 从源码里取一个字符串字面量常量（`NAME = '…'`）；取不到就抛——别让对账静默变成空真命题。 */
function literalOf(source: string, name: string): string {
  const match = new RegExp(`${name} = '([^']*)'`).exec(source)
  if (match === null) throw new Error(`源码里没找到 ${name} 的字符串字面量`)
  return match[1] as string
}

/** 同上，取数字字面量常量。 */
function numberLiteralOf(source: string, name: string): number {
  const match = new RegExp(`${name} = (\\d+)`).exec(source)
  if (match === null) throw new Error(`源码里没找到 ${name} 的数字字面量`)
  return Number(match[1])
}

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

  it('路径里不许出现反引号或 ${ ——它可能被嵌进模板字面量（服务端拼字符串/客户端脚本），一个就能让整段失效', () => {
    // 这条闸对应一类真栽过的 bug：注释/字符串里的反引号会**提前闭合**外层的模板字面量，
    // 而下游判据（断言子串）全绿。P6 旧页的注入点（`ui/page.js`）已删，但 `brandMarkSvg()` 仍在
    // 公开导出里、将来接回渲染层时同一个坑还在，所以闸留着（几何进入任何模板字面量的第一道）。
    expect(BRAND_MARK_PATH).not.toContain('`')
    expect(BRAND_MARK_PATH).not.toContain('${')
    expect(BRAND_MARK_PATH).not.toContain('\\')
  })
})

describe('品牌标记：形态与取色（旧页三处同源里的两处已随 P6 退役，见下）', () => {
  it('页内标记走 currentColor，且**不带 xmlns**（内联 SVG 不需要；独立文档才要）', () => {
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
    // P6：对账面从「旧 `uiHtml()` 吐的 <style>」改成 web 侧同一个样式表（逐字同源）。
    // 页内标记的色走 --daluo-alias-brand-primary（亮 → neutral-bluish-1000、暗 → neutral-bluish-50）
    expect(PAGE_CSS).toContain('.brandMark{')
    expect(PAGE_CSS).toContain('color:var(--daluo-alias-brand-primary)')
    expect(PAGE_CSS, '亮档 favicon 色 = 亮色主题文字色').toContain(
      `--daluo-static-neutral-bluish-1000:${hexToRgb(BRAND_FAVICON_LIGHT)}`,
    )
    expect(PAGE_CSS, '暗档 favicon 色 = 暗色主题文字色').toContain(
      `--daluo-static-neutral-bluish-50:${hexToRgb(BRAND_FAVICON_DARK)}`,
    )
    expect(PAGE_CSS, '亮档品牌色指向 1000').toContain('--daluo-alias-brand-primary:var(--daluo-static-neutral-bluish-1000)')
    expect(PAGE_CSS, '暗档品牌色指向 50').toContain('--daluo-alias-brand-primary:var(--daluo-static-neutral-bluish-50)')
  })

})

describe('几何单源：web 侧副本与服务端遗留副本逐字相等（改一处必须改另一处）', () => {
  it('BRAND_MARK_PATH：web/src/brand.ts 与 server/src/brand.ts 逐字相等，且等于导出值', () => {
    const webPath = literalOf(WEB_BRAND, 'BRAND_MARK_PATH')
    const serverPath = literalOf(SERVER_BRAND, 'BRAND_MARK_PATH')
    expect(webPath).toBe(serverPath)
    expect(webPath).toBe(BRAND_MARK_PATH)
  })

  it('画板与两个 favicon 色也逐字相等（不只钉 path：色漂移同样是品牌漂移）', () => {
    expect(numberLiteralOf(WEB_BRAND, 'BRAND_MARK_BOX')).toBe(numberLiteralOf(SERVER_BRAND, 'BRAND_MARK_BOX'))
    expect(literalOf(WEB_BRAND, 'BRAND_FAVICON_LIGHT')).toBe(literalOf(SERVER_BRAND, 'BRAND_FAVICON_LIGHT'))
    expect(literalOf(WEB_BRAND, 'BRAND_FAVICON_DARK')).toBe(literalOf(SERVER_BRAND, 'BRAND_FAVICON_DARK'))
  })

  it('web 副本导出三件套（消费面拿得到：内联标记 / favicon 文档 / data URI）', () => {
    expect(WEB_BRAND).toContain('export const BRAND_MARK_PATH')
    expect(WEB_BRAND).toContain('export function brandMarkSvg')
    expect(WEB_BRAND).toContain('export function brandFaviconSvg')
    expect(WEB_BRAND).toContain('export function brandFaviconHref')
  })
})

describe('三处消费面（React 侧，取代旧页的服务端拼字符串 / createElementNS）', () => {
  it('① 侧栏 logo 行：`brandMarkSvg(20)` 与文字 `daluo` 在同一个 `.brand` 里（旧 `ui/html.ts:34` 同尺寸）', () => {
    expect(SIDEBAR).toContain('brandMarkSvg(20)')
    expect(SIDEBAR).toMatch(/className="brand"[\s\S]{0,400}brandMarkSvg\(20\)[\s\S]{0,200}<b>daluo<\/b>/)
  })

  it('② 空态 hero：`brandMark(48)` 的 React 等价物（`brandMarkSvg(48)` 在 `.hero` 里，旧 `page.js:5105`）', () => {
    expect(STREAM).toContain('brandMarkSvg(48)')
    expect(STREAM).toMatch(/className="hero"[\s\S]{0,300}brandMarkSvg\(48\)/)
  })

  it('③ favicon：`main.tsx` 用 `brandFaviconHref()` 建/更新 `<link rel="icon">`（旧 `ui/html.ts:26`）', () => {
    expect(MAIN).toContain('brandFaviconHref()')
    expect(MAIN).toContain('link[rel="icon"]')
    expect(MAIN).toContain("link.rel = 'icon'")
  })
})
