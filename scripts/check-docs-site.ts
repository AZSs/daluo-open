/**
 * `docs/` 静态站自检 —— 模型产出 HTML 的验收闸。
 *
 * 为什么需要它：这个站是**模型手写**的（含手写内联 SVG）。已经踩过一次真实缺陷——
 * 图里的居中注记比它所在空档还宽，压住了两侧盒子的文字（肉眼扫过去不容易发现，
 * 但拿几何一量就现形）。所以把「会出错的东西」变成可判定的检查，而不是靠人再看一遍。
 *
 * 四类检查：
 *  1. **结构**（精确）：`<html lang>`、`</html>` 收尾、`<svg>` 数量下限、`<figure>/<figcaption>` 配对。
 *  2. **SVG 良构**（精确）：对每个 `<svg>` 做标签配对扫描（未闭合/错配即报错）；
 *     文本里出现裸 `&`（不是合法实体）也算错——页面里那是真的会渲染错。
 *  3. **本地链接存在**（精确）：`href`/`src` 指向的相对路径必须真的在磁盘上。
 *     唯一例外是**页面自己声明**的：链接文字写着「编写中」的未产出章节页 → 降为提醒。
 *     （`--allow-missing=<子串>` 只是应急后门；别用它替代页面上的显式声明。）
 *  4. **图内文字几何**（**估算**，不是精确排版）：按字号与字符宽度估算每个 `<text>` 的包围盒，
 *     检查两两重叠与越出 `viewBox`。估算宽度必然有误差，所以阈值取得保守（重叠需在**两个方向**
 *     都超过 CLEARANCE 才报），目的是抓住「量级错误」（注记比空档宽一倍这种），不是像素级洁癖。
 *  5. **源码引用真实性**（精确）：页面里每条 `X.ts:NN` 必须找得到文件、行号在文件长度之内——
 *     「引用必须真实、不许编造」这条承诺由闸兜住，而不是靠人抽查（抽查只覆盖 5%）。
 *
 * 用法：
 *   node scripts/check-docs-site.ts [--root=docs] [--verbose]
 * 退出码：0 通过；1 有错；2 闸坏了（自测失败或扫到的文件数低于下限——防止「空扫永远绿」）。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const EXPECTED_CHARTS = 5
const MIN_PAGES = 1
/** 图内文字几何的保守阈值：两个方向都超过它才算重叠（像素，估算量） */
const CLEARANCE = 2

type Problem = { file: string; kind: string; detail: string }

const problems: Problem[] = []
const warnings: string[] = []

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : undefined
}
function argAll(name: string): string[] {
  return process.argv.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3))
}
const verbose = process.argv.includes('--verbose')

// ---------------------------------------------------------------- 文本宽度估算
/** 全角（CJK/全角标点）按 1em，其余按 0.6em —— 保守偏窄，宁可漏报也不误报 */
function estimateWidth(text: string, fontSize: number, bold: boolean): number {
  let em = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x20000 && code <= 0x3fffd)
    em += wide ? 1 : 0.6
  }
  return em * fontSize * (bold ? 1.05 : 1)
}

/** 从样式表里抽 `class -> font-size`（图里的文字大多靠 class 定字号） */
function loadCssFontSizes(cssPath: string): Map<string, number> {
  const sizes = new Map<string, number>()
  if (!existsSync(cssPath)) {
    warnings.push(`样式表不存在，图内字号将退化到默认值：${cssPath}`)
    return sizes
  }
  const css = readFileSync(cssPath, 'utf8')
  for (const m of css.matchAll(/\.([A-Za-z0-9_-]+)\s*\{([^}]*)\}/g)) {
    const size = /font-size:\s*([\d.]+)px/.exec(m[2] ?? '')
    if (size) sizes.set(m[1] ?? '', Number(size[1]))
  }
  return sizes
}

// ---------------------------------------------------------------- SVG 良构扫描
/** 标签配对扫描：够抓住未闭合/错配/属性未加引号这类错误，不追求完整 XML 语义 */
function checkWellFormed(svgInner: string, file: string, label: string): void {
  const stack: string[] = []
  const voidTags = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'use', 'image', 'stop'])
  const re = /<(\/?)([A-Za-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g
  let cursor = 0
  for (let m = re.exec(svgInner); m; m = re.exec(svgInner)) {
    const gap = svgInner.slice(cursor, m.index)
    if (/</.test(gap.replace(/<!--[\s\S]*?-->/g, ''))) {
      problems.push({ file, kind: 'svg-未转义', detail: `${label}: 出现裸 '<'（应写 &lt;）` })
    }
    cursor = m.index + m[0].length
    const closing = m[1] === '/'
    const tag = m[2] ?? ''
    const selfClosing = m[4] === '/'
    if (closing) {
      // 这些元素实测里既写成 `<rect/>` 也写成 `<rect></rect>`，两种都合法：
      // 遇到它们的闭合标签不弹栈，否则会把正常页面误判成标签错配。
      if (voidTags.has(tag)) continue
      const open = stack.pop()
      if (open !== tag) {
        problems.push({ file, kind: 'svg-标签错配', detail: `${label}: </${tag}> 对不上 <${open ?? '空'}>` })
        return
      }
    } else if (!selfClosing && !voidTags.has(tag)) {
      stack.push(tag)
    }
  }
  if (stack.length) problems.push({ file, kind: 'svg-未闭合', detail: `${label}: <${stack.join('>, <')}> 未闭合` })
}

function checkBareAmpersand(html: string, file: string): void {
  for (const m of html.matchAll(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g)) {
    const line = html.slice(0, m.index).split('\n').length
    problems.push({ file, kind: '未转义&', detail: `第 ${line} 行出现裸 '&'（应写 &amp;）` })
  }
}

// ---------------------------------------------------------------- 图内文字几何
type Box = { text: string; x0: number; x1: number; y0: number; y1: number }

function textBoxes(svg: string, fontSizes: Map<string, number>): Box[] {
  const boxes: Box[] = []
  for (const m of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
    const attrs = m[1] ?? ''
    const raw = (m[2] ?? '').replace(/<[^>]+>/g, '')
    const text = raw.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const num = (n: string, d?: number) => {
      const v = new RegExp(`\\b${n}="([-\\d.]+)"`).exec(attrs)
      return v ? Number(v[1]) : d
    }
    const x = num('x')
    const y = num('y')
    if (x === undefined || y === undefined) continue
    const anchor = /text-anchor="(\w+)"/.exec(attrs)?.[1] ?? 'start'
    const classList = (/class="([^"]*)"/.exec(attrs)?.[1] ?? '').split(/\s+/).filter(Boolean)
    let fontSize = num('font-size') ?? 0
    if (!fontSize) {
      for (const c of classList) {
        const s = fontSizes.get(c)
        if (s) fontSize = Math.max(fontSize, s)
      }
    }
    if (!fontSize) fontSize = 12
    const bold = /font-weight="(?:bold|[6-9]00)"/.test(attrs) || classList.some((c) => /title|bold/.test(c))
    const w = estimateWidth(text, fontSize, bold)
    const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x
    boxes.push({ text, x0, x1: x0 + w, y0: y - fontSize * 0.82, y1: y + fontSize * 0.24 })
  }
  return boxes
}

function checkSvgGeometry(svg: string, file: string, label: string, fontSizes: Map<string, number>): void {
  const vb = /viewBox="([-\d.]+)\s+([-\d.]+)\s+([\d.]+)\s+([\d.]+)"/.exec(svg)
  const boxes = textBoxes(svg, fontSizes)
  if (!boxes.length) {
    warnings.push(`${file} ${label}: 没识别到 <text>（若是纯图形可忽略）`)
  }
  if (vb) {
    const [minX, minY, w, h] = [Number(vb[1]), Number(vb[2]), Number(vb[3]), Number(vb[4])]
    for (const b of boxes) {
      if (b.x0 < minX - 1 || b.x1 > minX + w + 1 || b.y0 < minY - 1 || b.y1 > minY + h + 1) {
        problems.push({
          file,
          kind: 'svg-文字越界',
          detail: `${label}: 「${b.text.slice(0, 24)}」估算超出 viewBox（x ${b.x0.toFixed(0)}..${b.x1.toFixed(0)}, y ${b.y0.toFixed(0)}..${b.y1.toFixed(0)}；画布 ${minX}..${minX + w} × ${minY}..${minY + h}）`,
        })
      }
    }
  } else {
    warnings.push(`${file} ${label}: 没有 viewBox，跳过越界检查`)
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i] as Box
      const b = boxes[j] as Box
      const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
      const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
      if (ix > CLEARANCE && iy > CLEARANCE) {
        problems.push({
          file,
          kind: 'svg-文字重叠',
          detail: `${label}: 「${a.text.slice(0, 20)}」✕「${b.text.slice(0, 20)}」估算重叠 ${ix.toFixed(0)}×${iy.toFixed(0)}px`,
        })
      }
    }
  }
}

// ---------------------------------------------------------------- 单页检查
function checkPage(file: string, fontSizes: Map<string, number>, allowMissing: string[]): void {
  const html = readFileSync(file, 'utf8')
  const rel = relative(process.cwd(), file).replaceAll('\\', '/')

  if (!/<html[^>]*\blang="/.test(html)) problems.push({ file: rel, kind: '缺 lang', detail: '<html> 上没有 lang 属性' })
  if (!/<\/html>\s*$/.test(html.trimEnd())) problems.push({ file: rel, kind: '截断', detail: '结尾没有 </html>（疑似写一半）' })
  if (!/<h1[\s>]/.test(html)) problems.push({ file: rel, kind: '缺 h1', detail: '没有 <h1>' })

  const svgs = [...html.matchAll(/<svg\b[\s\S]*?<\/svg>/g)].map((m) => m[0])
  if (svgs.length < 3) problems.push({ file: rel, kind: 'svg 不足', detail: `只有 ${svgs.length} 个 <svg>，要求 ≥3` })

  const figures = (html.match(/<figure\b/g) ?? []).length
  const captions = (html.match(/<figcaption\b/g) ?? []).length
  if (figures < 3) problems.push({ file: rel, kind: 'figure 不足', detail: `只有 ${figures} 个 <figure>` })
  if (captions < figures) problems.push({ file: rel, kind: 'figcaption 缺失', detail: `${figures} 个 figure 只有 ${captions} 个 figcaption` })

  checkBareAmpersand(html, rel)
  checkSourceCitations(html.replace(/<[^>]+>/g, ' '), rel)
  svgs.forEach((svg, i) => {
    const label = `svg#${i + 1}`
    checkWellFormed(svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>')), rel, label)
    checkSvgGeometry(svg, rel, label, fontSizes)
  })

  // 本地链接/资源必须真实存在。
  // 例外只有一条、且是**页面自己声明**的：所在条目里写着「编写中」（尚未产出的章节页，形如
  // `<li><a href="…">第一章…</a><span class="upcoming">编写中</span></li>`）→ 降级为提醒。
  // 不用 CLI 白名单，是因为那种开关会留在 CI 里没人摘；页面文字改了，检查就自动收紧。
  const declaredRanges: Array<[number, number]> = []
  for (const m of html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)) {
    if (/编写中/.test(m[0])) declaredRanges.push([m.index, m.index + m[0].length])
  }
  const declaredAt = (i: number) => declaredRanges.some(([a, b]) => i >= a && i < b)

  const targets: Array<{ target: string; declared: boolean }> = []
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const target = /href="([^"]+)"/.exec(m[1] ?? '')?.[1]
    if (target) targets.push({ target, declared: declaredAt(m.index) })
  }
  for (const m of html.matchAll(/<(?:img|script|link|source)\b[^>]*\bsrc="([^"]+)"/g)) {
    targets.push({ target: m[1] ?? '', declared: false })
  }
  for (const { target, declared } of targets) {
    if (/^(?:[a-z]+:|#|\/\/)/i.test(target)) continue
    if (allowMissing.some((s) => target.includes(s))) continue
    const path = target.split('#')[0] ?? ''
    if (!path) continue
    const abs = resolve(dirname(file), path)
    if (existsSync(abs)) continue
    if (declared) {
      warnings.push(`${rel}: 链接 ${target} 尚未产出，但页面已标注「编写中」——按提醒处理`)
      continue
    }
    problems.push({ file: rel, kind: '链接不存在', detail: `${target} → 磁盘上没有这个文件` })
  }
  if (verbose) console.log(`  扫过 ${rel}：svg ${svgs.length}、figure ${figures}`)
}

// ---------------------------------------------------------------- 源码引用（诚实性）
/**
 * 页面里每条 `<文件>.ts:<行号>` 都必须**真的存在**：文件找得到、行号在文件长度之内。
 *
 * 为什么把它变成闸：站点的核心承诺是「引用必须真实、不许编造」，而后面几章同样由模型产出——
 * 靠人抽查 3 条挡不住编造（抽查只覆盖 5%）。归属规则按页面实际写法（所在目录 + 文件名，
 * 如 `memory/memory.ts:195`、`registry.ts:26`）：先按**路径后缀**匹配，退化到同名文件，
 * 任一条候选成立即通过——重名文件不误报，编造的文件名/行号必被抓住。
 */
let sourceIndex: Map<string, string[]> | undefined

function sources(): Map<string, string[]> {
  if (sourceIndex) return sourceIndex
  const byBase = new Map<string, string[]>()
  const walkDir = (dir: string): void => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist') continue
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walkDir(p)
      else if (name.endsWith('.ts')) {
        const rel = relative(process.cwd(), p).replaceAll('\\', '/')
        byBase.set(name, [...(byBase.get(name) ?? []), rel])
      }
    }
  }
  // 扫**整个** packages/：页面也会引用 `packages/core/test/*.ts` 这类路径，只扫 src 会误报
  walkDir('packages')
  walkDir('scripts')
  sourceIndex = byBase
  return byBase
}

function checkSourceCitations(text: string, file: string): void {
  const byBase = sources()
  if (![...byBase.values()].some((v) => v.length)) return // 无源码可核对时由 main 统一提醒
  for (const m of text.matchAll(/([A-Za-z0-9_./-]+\.ts):(\d+)/g)) {
    const cited = m[1] ?? ''
    const line = Number(m[2])
    const base = cited.split('/').pop() ?? cited
    const candidates = byBase.get(base) ?? []
    if (!candidates.length) {
      problems.push({ file, kind: '引用不实', detail: `${cited}:${line} → 仓库里找不到这个 .ts 文件` })
      continue
    }
    const exact = candidates.filter((c) => c.endsWith(cited))
    const pool = exact.length ? exact : candidates
    const sized = pool.map((c) => ({ c, n: readFileSync(resolve(process.cwd(), c), 'utf8').split('\n').length }))
    sized.sort((a, b) => b.n - a.n)
    const best = sized[0]
    if (!best || line < 1 || line > best.n) {
      problems.push({ file, kind: '引用不实', detail: `${cited}:${line} 越界 —— ${best?.c ?? base} 只有 ${best?.n ?? 0} 行` })
    }
  }
}

// ---------------------------------------------------------------- 自测：闸必须会红
function selfTest(): void {
  const clean = `<svg viewBox="0 0 200 60"><text class="n" x="10" y="30">左</text><text class="n" x="150" y="30">右</text></svg>`
  const overlapping = `<svg viewBox="0 0 200 60"><text class="n" x="100" y="30" text-anchor="middle">这是一条很长很长很长的居中注记会把两边都压住</text><text class="n" x="100" y="30">中点</text></svg>`
  const broken = `<svg viewBox="0 0 200 60"><text x="10" y="30">a</text></svg>`
  const sizes = new Map([['n', 12]])

  const before = problems.length
  checkSvgGeometry(clean, 'self-test', 'clean', sizes)
  checkWellFormed('<text x="1">a</text>', 'self-test', 'clean')
  if (problems.length !== before) {
    console.error('闸自测失败：干净样例被误报 ——', problems.slice(before).map((p) => `${p.kind}: ${p.detail}`).join(' / '))
    process.exit(2)
  }
  const mark = problems.length
  checkSvgGeometry(overlapping, 'self-test', 'overlap', sizes)
  if (problems.length === mark) {
    console.error('闸自测失败：重叠样例没被报出来（估算器太松，这闸是假的）')
    process.exit(2)
  }
  problems.length = mark
  checkWellFormed('<g><text x="1">a</text>', 'self-test', 'broken')
  if (problems.length === mark) {
    console.error('闸自测失败：未闭合样例没被报出来')
    process.exit(2)
  }
  problems.length = mark

  // 引用真实性：虚构文件 + 越界行号都必须被抓住
  if (![...sources().values()].some((v) => v.length)) {
    console.error('闸自测失败：找不到 packages/*/src 源码，无法核对引用真实性（本闸要求与源码同 checkout 运行）')
    process.exit(2)
  }
  checkSourceCitations('虚构引用 src/nope-not-real.ts:3 与越界 event-log.ts:999999', 'self-test')
  const caught = problems.slice(mark).map((p) => p.kind)
  if (caught.length < 2) {
    console.error('闸自测失败：虚构文件/越界行号没被全部报出来 ——', JSON.stringify(caught))
    process.exit(2)
  }
  problems.length = mark
  console.log('闸自测通过：干净样例不报；重叠 / 未闭合 / 虚构引用 / 越界行号必报')
}

// ---------------------------------------------------------------- main
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (name.endsWith('.html')) out.push(p)
  }
  return out
}

const root = resolve(arg('root') ?? 'docs')
const allowMissing = argAll('allow-missing')

selfTest()

if (!existsSync(root)) {
  console.error(`闸坏了：找不到站点目录 ${root}（不是「通过」，是没扫到东西）`)
  process.exit(2)
}
const fontSizes = loadCssFontSizes(join(root, 'assets', 'style.css'))
const pages = walk(root)
console.log(`扫描 ${relative(process.cwd(), root).replaceAll('\\', '/')}：${pages.length} 个页面，样式表字号 ${fontSizes.size} 条`)
if (pages.length < MIN_PAGES) {
  console.error(`闸坏了：只扫到 ${pages.length} 个页面（下限 ${MIN_PAGES}）——防止空扫永远绿`)
  process.exit(2)
}
for (const page of pages) checkPage(page, fontSizes, allowMissing)

const charts = pages.filter((p) => p.replaceAll('\\', '/').includes('/chapters/')).length
if (charts < EXPECTED_CHARTS) {
  warnings.push(`章节页 ${charts}/${EXPECTED_CHARTS} 已产出（其余条目在页面上标注「编写中」，其链接按提醒处理）`)
}

for (const w of warnings) console.warn(`  提醒：${w}`)
if (problems.length) {
  console.error(`\n站点自检失败（${problems.length} 条）：`)
  for (const p of problems) console.error(`  ✗ [${p.kind}] ${p.file} —— ${p.detail}`)
  process.exit(1)
}
console.log(`站点自检通过（${pages.length} 个页面，含 ${charts} 个章节页）。`)
