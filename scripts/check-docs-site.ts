/**
 * `docs/` 静态站自检 —— 模型产出 HTML 的验收闸。
 *
 * 为什么需要它：这个站是**模型手写**的（含手写内联 SVG）。已经踩过一次真实缺陷——
 * 图里的居中注记比它所在空档还宽，压住了两侧盒子的文字（肉眼扫过去不容易发现，
 * 但拿几何一量就现形）。所以把「会出错的东西」变成可判定的检查，而不是靠人再看一遍。
 *
 * 八类检查：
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
 *  6. **摘录正文与出处相符**（精确，2026-09-15 补）：`.code-src` 指的那几行必须**就是**页面上
 *     摘录的那段（首行落在起始行、其余按序在内）。补它的原因：老检查只验「文件在、行号在界内」，
 *     抓不到「**正文对、位置错**」——真跑产出的第 1 章就有一条出处偏 3 行、四个检查全绿。
 *  7. **spec 名必须可点**（精确，2026-11-19 补，若存对比吸收 `P0-10`）：页面里的 `<code>spec/x.md</code>`
 *     必须包在 `<a href="…">` 里（读者能从正文点进设计记录）；唯一例外是 `spec/xxx.md`（讲解
 *     「仓库相对路径」写法的占位示例，不是真文件）。
 *  8. **README 必须链文档站**（精确，2026-11-19 补）：根 `README.md` 里必须出现 `docs/index.html`
 *     —— 否则 8000 行站点 + 254 份 spec 从首屏走不到（研究里实测 README 0 次提 docs）。
 *
 * **基准感知**：第 5/6 类对着**页面声明的基准 commit**（页脚「commit X」——取页面**最后一次**声明，
 * 正文先提到的别的 commit 不劫持）判，不是对着工作树——页面承诺的是「基于 X 的解读」，代码后来
 * 移动不算页面说谎。取不到该版本（副本无 `.git`）时才退回工作树，且不一致降级为**提醒**
 * （可能是版本漂移，不该拦下正在产出的人）。**被引文件不在基准里**（基准之后新增）是错误——
 * 否则「超出基准的引用」被静默洗成「引用真实」。声明了却**在历史里找不到**的 hash 也是错误
 * （防止用假基准绕过检查）。摘录块的配对允许带属性（`<pre class>…<code class>`），但配不上
 * （间隔超 400 字符）按错误处理，不静默跳过。
 *
 * 用法：
 *   node scripts/check-docs-site.ts [--root=docs] [--verbose]
 * 退出码：0 通过；1 有错；2 闸坏了（自测失败或扫到的文件数低于下限——防止「空扫永远绿」）。
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { checkChapterTeaching, checkLocalLinks, checkReadmeLinked, checkSpecLinks, checkStaleBaselineDisclaimer, 自测章节检查, type Problem } from './docs-site-refs.ts'

const EXPECTED_CHARTS = 5
const MIN_PAGES = 1
/** 图内文字几何的保守阈值：两个方向都超过它才算重叠（像素，估算量） */
const CLEARANCE = 2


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

  // 本页基准版本（页脚声明）：引用/摘录的真实性对着它判。声明了却取不到 → 只能对工作树，降级提醒。
  pageCommit = undefined
  pageDriftPossible = false
  currentRel = rel
  missingAtBaseline.clear()
  const declared = declaredBaseline(html)
  if (declared) {
    if (!hasGit()) {
      pageDriftPossible = true
      warnings.push(`${rel}: 页面声明基准 commit ${declared}，但本副本没有 .git——摘录只能与**工作树**比对，不一致时按提醒处理`)
    } else if (readAtCommit(declared, 'package.json') === null) {
      problems.push({ file: rel, kind: '基准 commit 不存在', detail: `页脚写的 ${declared} 在仓库历史里找不到` })
    } else {
      pageCommit = declared
    }
  }
  problems.push(...checkStaleBaselineDisclaimer(html, { baselineVerified: pageCommit !== undefined }))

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
  checkExcerptBodies(html, rel)
  checkCodeEscaping(html, rel)
  problems.push(...checkSpecLinks(html, rel))
  svgs.forEach((svg, i) => {
    const label = `svg#${i + 1}`
    checkWellFormed(svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>')), rel, label)
    checkSvgGeometry(svg, rel, label, fontSizes)
  })

  const 链接 = checkLocalLinks(html, rel, allowMissing)
  problems.push(...链接.problems)
  warnings.push(...链接.warnings)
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

/**
 * 本页声明的**基准 commit**（页脚「本次解读基于 commit X」）+ 该版本能否取到。
 *
 * 为什么需要它：页面承诺的是「**基于 X 的解读**」，所以引用的真伪要对着 X 判，不是对着工作树判。
 * （真实事例：第 1 章 的摘录在它的基准 `82cdc53` 里逐字相符；之后另一笔提交在它上方插入 3 行，
 *  同一段正文在工作树里移到了 137-144。对着工作树判会把「页面没错、代码移动了」报成假错。）
 *
 * 取不到基准版本时（副本里没有 `.git`）**只能**与工作树比对——此时不一致有可能是版本漂移，
 * 故降级为**提醒**，不当作错误拦下正在产出的人。
 */
let pageCommit: string | undefined
let pageDriftPossible = false
/** 当前页（相对路径）——「引用不在基准」时的错误归属。 */
let currentRel = 'self-test'
/** 本页已报过「引用不在基准」的**引用串**（同一处引用只报一次）。 */
const missingAtBaseline = new Set<string>()

function hasGit(): boolean {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { stdio: ['ignore', 'pipe', 'ignore'] })
    return true
  } catch {
    return false
  }
}

const atCommitCache = new Map<string, string[] | null>()

function readAtCommit(commit: string, path: string): string[] | null {
  const key = `${commit}:${path}`
  const hit = atCommitCache.get(key)
  if (hit !== undefined) return hit
  let out: string[] | null = null
  try {
    out = execFileSync('git', ['show', `${commit}:${path}`], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\n')
  } catch {
    out = null
  }
  atCommitCache.set(key, out)
  return out
}

/**
 * 文件搬迁登记表（2026-11-05 加，内核边界收敛①-⑤ 的正规军机制）：老路径 → 新路径。
 *
 * **为什么需要它**：docs 章节页基于历史 commit 写成（页脚声明基准），仓库整目录搬家后
 * 页面引用的老路径在**基准里还在**、在**工作树里没了**——不登记的话闸不知道「这两条是
 * 同一个文件」，要么误报「引用不在基准」，要么把行号核对落到不存在的文件上。
 * **登记是显式的**：每次 git mv 整目录/整文件跨包，同 commit 在这里加一行——
 * 搬了不登记 ⇒ 闸红；登记了但老路径在工作树还在（搬了个寂寞）⇒ 自测红。
 */
const RENAMES: Readonly<Record<string, string>> = {
  'packages/core/src/eval/harness.ts': 'scripts/eval/harness.ts',
  'packages/core/src/eval/case.ts': 'scripts/eval/case.ts',
  'packages/core/src/computer-use/cua-driver.ts': 'packages/computer-use/src/cua-driver.ts',
  'packages/core/src/terminal/': 'packages/terminal/src/',
  'packages/core/src/agent/tools/terminal.ts': 'packages/terminal/src/tool.ts',
  'packages/core/src/memory/': 'packages/memory/src/',
  'packages/core/src/agent/auto-memory.ts': 'packages/memory/src/auto-memory.ts',
  'packages/core/src/agent/tools/memory.ts': 'packages/memory/src/tools.ts',
  'packages/core/test/memory/': 'packages/memory/test/',
  'packages/core/test/agent/memory-tools.test.ts': 'packages/memory/test/memory-tools.test.ts',
  'packages/core/test/agent/auto-memory.test.ts': 'packages/memory/test/auto-memory.test.ts',
  'packages/core/src/lsp/': 'packages/lsp/src/',
  'packages/core/test/lsp/': 'packages/lsp/test/',
  // 第 7 刀（team+council 拆出 core → @daluo/team）——**全部单文件条目**，不用目录映射：
  // ① `core/test/agent/` 是**部分搬迁**（task-list/permission-provenance 等测试留守 core），
  //    目录映射会把留守文件的引用也改写到 team 包（读错文件）；② council 四文件是
  //    **改名搬迁**（plan.ts → council-plan.ts），目录映射投出的别名 basename 对不上页面引用。
  'packages/core/src/agent/team/service.ts': 'packages/team/src/service.ts',
  'packages/core/src/agent/team/tools.ts': 'packages/team/src/tools.ts',
  'packages/core/src/agent/team/peer.ts': 'packages/team/src/peer.ts',
  'packages/core/src/agent/team/names.ts': 'packages/team/src/names.ts',
  'packages/core/src/agent/council/plan.ts': 'packages/team/src/council-plan.ts',
  'packages/core/src/agent/council/names.ts': 'packages/team/src/council-names.ts',
  'packages/core/src/agent/council/limits.ts': 'packages/team/src/council-limits.ts',
  'packages/core/src/agent/council/tools.ts': 'packages/team/src/council-tools.ts',
  'packages/core/test/agent/team-e2e.test.ts': 'packages/team/test/team-e2e.test.ts',
  'packages/core/test/agent/team.smoke.test.ts': 'packages/team/test/team.smoke.test.ts',
  'packages/core/test/agent/team-harness.ts': 'packages/team/test/team-harness.ts',
  'packages/core/test/agent/team-peer.test.ts': 'packages/team/test/team-peer.test.ts',
  'packages/core/test/agent/team-service.test.ts': 'packages/team/test/team-service.test.ts',
  'packages/core/test/agent/team-service-members.test.ts': 'packages/team/test/team-service-members.test.ts',
  'packages/core/test/agent/team-service-tasks.test.ts': 'packages/team/test/team-service-tasks.test.ts',
  'packages/core/test/agent/team-tools.test.ts': 'packages/team/test/team-tools.test.ts',
  'packages/core/test/agent/council-debate.test.ts': 'packages/team/test/council-debate.test.ts',
  'packages/core/test/agent/council-e2e.test.ts': 'packages/team/test/council-e2e.test.ts',
  'packages/core/test/agent/council-plan.test.ts': 'packages/team/test/council-plan.test.ts',
  'packages/core/test/agent/council-tools.test.ts': 'packages/team/test/council-tools.test.ts',
}

/** 引用路径按搬迁表归一：老路径（基准时代的）→ 当前工作树路径。前缀条目（目录搬）也认。 */
function 归一搬迁(rel: string): string {
  for (const [old, now] of Object.entries(RENAMES)) {
    if (rel === old || rel.startsWith(old)) return now + rel.slice(old.length)
  }
  return rel
}

/** 读源文件内容：有可解析基准就查那版，否则查工作树。**纯读，不报错**。 */
function sourceLines(rel: string): string[] {
  if (pageCommit) {
    const atCommit = readAtCommit(pageCommit, rel)
    if (atCommit) return atCommit
    // 搬迁归一（2026-11-05）：老路径在基准里、工作树里已搬走——按新路径读工作树；
    // 「引用不在基准」的裁决仍走老路径（`在基准里` 判的是页面写的那串），不因搬迁而洗掉。
    const moved = 归一搬迁(rel)
    if (moved !== rel) return readFileSync(resolve(process.cwd(), moved), 'utf8').split('\n')
    // 第三种情形（2026-09-15 补）：**文件不在声明的基准里**（基准之后新增的源文件）。
    // 此前静默退回工作树——页面自称「基于 X」却引用 X 之后才有的文件，被洗成「引用真实」，
    // 与本文件头的策略（只有副本无 .git 才退工作树）不符。⇒ 这里退回工作树，**报警交给
    // `报缺基准` 统一做**（它看的是「页面写的那串路径」，不是「某个重名文件」）；
    // 行号核对仍按工作树进行（不因为基准缺失而连锁误报越界）。
  }
  return readFileSync(resolve(process.cwd(), rel), 'utf8').split('\n')
}

/** 该文件在**页面声明的基准**里能不能找到（没声明基准 / 副本无 .git ⇒ 视为能找到）。 */
function 在基准里(rel: string): boolean {
  return pageCommit === undefined || readAtCommit(pageCommit, rel) !== null
}

/**
 * 页面写的那串路径，在**声明基准**里有没有与之相符的文件。
 *
 * 口径与正文一致（见 `checkSourceCitations` 头注释：**任一条候选成立即通过**）：
 * 只有**一个候选都不在基准里**，才算「引用超出了基准范围」。
 *
 * 为什么不能按「被选中的那条在不在」（2026-10-08，G9-15 修）：裸 basename 引用
 * （页面写 `index.ts:17` / `client.ts:160`，不带目录）在仓库里有多个同名候选，而「选中」用的
 * 启发式是**行数最多者**——它与基准无关，于是**新加的文件**只要够长就会被选中，页面立刻被扣上
 * 「引用不在基准」的帽子（G9-15 实见 3 条：`packages/protocol/src/{index,client}.ts` 被挂到两个
 * 与它毫不相关的页面名下）。重名不该误报，这是本闸头注释本来就说好的口径。
 */
function 报缺基准(cited: string, pool: string[]): void {
  if (pageCommit === undefined || pool.length === 0 || pool.some(在基准里)) return
  if (missingAtBaseline.has(cited)) return
  missingAtBaseline.add(cited)
  problems.push({
    file: currentRel,
    kind: '引用不在基准',
    detail: `${cited} 在页面声明的基准 commit ${pageCommit} 里找不到相符的文件（基准之后新增？）——页面自称基于该 commit，引用却超出其范围`,
  })
}

/**
 * 页脚声明的基准 commit（形如 `commit 82cdc53`；中间可能夹 `<code>` 之类标签）。
 * 取**最后一次**出现（2026-09-15 修）：页脚在页面末尾，正文先提到的别的 commit 不该劫持基准。
 */
function declaredBaseline(html: string): string | undefined {
  let last: string | undefined
  for (const m of html.matchAll(/\bcommit\s*(?:<[^>]*>\s*)*([0-9a-f]{7,40})\b/gi)) last = m[1]
  return last
}

function sources(): Map<string, string[]> {
  if (sourceIndex) return sourceIndex
  const byBase = new Map<string, string[]>()
  const add = (absPath: string): void => {
    const rel = relative(process.cwd(), absPath).replaceAll('\\', '/')
    const base = rel.split('/').pop() ?? rel
    byBase.set(base, [...(byBase.get(base) ?? []), rel])
  }
  const walkDir = (dir: string): void => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist') continue
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walkDir(p)
      else if (name.endsWith('.ts')) add(p)
    }
  }
  // 扫**整个** packages/：页面也会引用 `packages/core/test/*.ts` 这类路径，只扫 src 会误报
  walkDir('packages')
  walkDir('scripts')
  // 搬迁老路径也进候选池（2026-11-05，内核边界收敛①-⑤）：docs 页面基于历史 commit 写成，
  // 引用的是老路径——工作树里文件已搬走（候选池原本抓不到），页面立刻被扣「引用不实/不在基准」。
  // 老路径作为**别名**入池（物理读经 `sourceLines` 的归一指向新路径）；登记了但老路径在工作树
  // 还在 ⇒ 自测红（搬了个寂寞）。
  const 投别名 = (oldRel: string): void => {
    if (existsSync(resolve(process.cwd(), oldRel))) return // 老路径还在 = 没搬，别投
    const base = oldRel.split('/').pop() ?? oldRel
    if (!(byBase.get(base) ?? []).includes(oldRel)) byBase.set(base, [...(byBase.get(base) ?? []), oldRel])
  }
  for (const [old, now] of Object.entries(RENAMES)) {
    if (old.endsWith('.ts')) {
      if (existsSync(resolve(process.cwd(), now))) 投别名(old)
      continue
    }
    // 目录条目：枚举新目录里的 .ts，老前缀 + 相对路径 = 老路径（页面引用裸 basename 时靠它们命中）
    const walkNew = (dir: string): string[] => {
      if (!existsSync(dir)) return []
      const out: string[] = []
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) out.push(...walkNew(p))
        else if (name.endsWith('.ts')) out.push(p)
      }
      return out
    }
    const nowAbs = resolve(process.cwd(), now)
    for (const abs of walkNew(nowAbs)) {
      投别名(old + relative(nowAbs, abs).replaceAll('\\', '/'))
    }
  }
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
    const sized = pool.map((c) => ({ c, n: sourceLines(c).length }))
    sized.sort((a, b) => b.n - a.n)
    const best = sized[0]
    if (best) 报缺基准(cited, pool) // 只有**一个候选都不在基准里**才报（重名不误报）
    if (!best || line < 1 || line > best.n) {
      problems.push({ file, kind: '引用不实', detail: `${cited}:${line} 越界 —— ${best?.c ?? base} 只有 ${best?.n ?? 0} 行` })
    }
  }
}

// ---------------------------------------------------------------- 摘录正文（诚实性，2026-09-15 补）
/**
 * `.code-src` 出处**指对了行**吗：摘录正文必须与出处那几行逐字相符。
 *
 * 为什么补这条：上一版闸只验「文件存在 + 行号在界内」，抓不到「**正文对、位置错**」——
 * 真跑产出的第 1 章里就有一条 cite `packages/core/src/agent/request-step.ts:134-141`，
 * 而那段正文实际在 **137-144**（文字逐字正确、出处偏 3 行），四个检查全绿。
 *
 * 判据（对每个 `<span class="code-src">路径:N[-M]</span>` 后紧跟的 `<pre><code>`）：
 *   ① 正文**首行**必须落在出处的起始行 N（出处指向的起点即摘录的起点）；
 *   ② 其余各行须**按序**在 [N, M] 内找到。
 * 比对用 `trim()` 后逐字比较：**内容与顺序**是判据，首尾空白不算（页面重排不该误报）。
 * 页面用省略行（`…` / `// ...`）略去中间部分是允许的——那类行不参与比对。
 */
function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—').replace(/&amp;/g, '&')
}

const isElision = (line: string): boolean =>
  /^(?:…|\.{3,}|\/\/\s*\.{3,}|\/\*\s*\.{3,}\s*\*\/|（?略）?…)$/.test(line.trim())

function checkExcerptBodies(text: string, file: string): void {
  const byBase = sources()
  if (![...byBase.values()].some((v) => v.length)) return
  // 配对（2026-09-15 收口）：摘录块允许带属性（<pre class>…<code class>…——与转义检查同一口径），
  // 间隔窗口 400 仍在（出处与摘录块之间通常只隔一句话）。
  const blocks = text.matchAll(/<span class="code-src">([^<]*)<\/span>[\s\S]{0,400}?<pre[^>]*><code\b[^>]*>([\s\S]*?)<\/code><\/pre>/g)
  const paired = new Set<number>()
  for (const m of blocks) {
    paired.add(m.index)
    const cite = decodeEntities(m[1] ?? '').trim()
    const parsed = /^([A-Za-z0-9_./-]+\.ts):(\d+)(?:\s*-\s*(\d+))?(?:\s*[（(][^）)]*[）)])?$/.exec(cite)
    if (!parsed) continue // 非「路径:行」形态的出处（如符号名）本闸不管
    const cited = parsed[1] ?? ''
    const from = Number(parsed[2])
    const to = parsed[3] ? Number(parsed[3]) : from
    const base = cited.split('/').pop() ?? cited
    const candidates = byBase.get(base) ?? []
    const exact = candidates.filter((c) => c.endsWith(cited))
    const pool = exact.length ? exact : candidates
    const hit = pool
      .map((c) => ({ c, lines: sourceLines(c) }))
      .sort((a, b) => b.lines.length - a.lines.length)[0]
    if (!hit) continue
    报缺基准(cited, pool) // 同上：口径见它的注释（任一条候选成立即通过）
    if (from < 1 || to > hit.lines.length) continue // 越界由 checkSourceCitations 报，不重复
    const range = hit.lines.slice(from - 1, to)

    const body = decodeEntities((m[2] ?? '').replace(/<[^>]+>/g, ''))
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !isElision(l))
    if (body.length === 0) continue

    // 有可解析基准 → 不符即**错误**；只能对工作树（副本无 .git）→ 可能是版本漂移，降级**提醒**
    const report = pageDriftPossible
      ? (detail: string) => { warnings.push(`${file}: 摘录与工作树不符（本副本取不到页面声明的基准版本，可能是版本漂移）—— ${detail}`) }
      : (detail: string) => { problems.push({ file, kind: '摘录与出处不符', detail }) }

    if (body[0] !== (range[0] ?? '').trim()) {
      report(`${cite} —— 首行不在出处起始行（第 ${from} 行是 ${JSON.stringify((range[0] ?? '').trim().slice(0, 60))}）`)
      continue
    }
    const missing: string[] = []
    let cursor = 1
    for (const line of body.slice(1)) {
      let at = -1
      for (let i = cursor; i < range.length; i++) if (range[i]!.trim() === line) { at = i; break }
      if (at === -1) missing.push(line)
      else cursor = at + 1
    }
    if (missing.length > 0) {
      report(`${cite} —— ${missing.length} 行在出处区间内找不到，例：${JSON.stringify(missing[0]!.slice(0, 60))}`)
    }
  }
  // 配对审计（2026-09-15 收口）：能解析「路径:行」的出处必须配上紧邻的摘录块。
  // 此前配不上（如间隔超 400 字符）是**静默跳过**——整段摘录核对被绕过而闸面全绿。
  // 会报错而不是跳过（可行动：把出处挪到摘录块旁，或把中间的长说明移走）。
  for (const m of text.matchAll(/<span class="code-src">([^<]*)<\/span>/g)) {
    if (paired.has(m.index)) continue
    const cite = decodeEntities(m[1] ?? '').trim()
    if (!/^[A-Za-z0-9_./-]+\.ts:\d+/.test(cite)) continue // 非「路径:行」形态（如符号名）本闸不管
    problems.push({
      file,
      kind: '摘录块配不上',
      detail: `${cite} —— 后续 400 字符内没有紧邻的 <pre><code> 摘录块（静默跳过即绕过核对）`,
    })
  }
}

/**
 * `<code>` 里的裸 `<`：浏览器把它当标签开始 → 那段文字在页面上**直接消失**。
 *
 * 真跑里撞到过：`Promise<string>` / `Promise<StepOutcome>` 写在 `<pre><code>` 里没转义，
 * 四类老检查**全绿**（闸不做渲染），但人打开页面看到的是被吞掉一段的类型标注。
 * 判据：每个 `<code>…</code>` 区间内出现 `<` + 字母/`/`/`!`/`?` 即为漏转义
 * （这些区间里本就不该有标签；正文与代码块**都要查**——两处被吞字的效果一样）。
 */
function checkCodeEscaping(html: string, file: string): void {
  // 2026-09-15 修：`<code\b[^>]*>`——**带属性的形态（<code class="…">）同样要查**。
  // 旧正则只匹配裸 `<code>`，属性形态整段漏检（绕过面）。
  for (const m of html.matchAll(/<code\b[^>]*>([\s\S]*?)<\/code>/g)) {
    const inner = m[1] ?? ''
    const bad = /<[A-Za-z/!?]/.exec(inner)
    if (!bad) continue
    problems.push({
      file,
      kind: 'code 内漏转义',
      detail: `出现裸 \`<\`（渲染时这段文字会消失）：${JSON.stringify(inner.slice(Math.max(0, bad.index - 40), bad.index + 40).replace(/\n/g, '\\n'))}`,
    })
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
  // 摘录正文：**正文对、出处错**必须被抓住（这正是真跑里漏掉的那类：文字逐字正确、行号偏了 3 行）
  const sample = [...sources().values()].flat().find((c) => c.endsWith('session/event-log.ts'))
  if (sample) {
    const src = readFileSync(resolve(process.cwd(), sample), 'utf8').split('\n')
    const body = src.slice(4, 8).join('\n')
    const block = (cite: string) => `<span class="code-src">${cite}</span><pre><code>${body}</code></pre>`
    checkExcerptBodies(block(`${sample}:5-8`), 'self-test')
    if (problems.length !== mark) {
      console.error('闸自测失败：干净的摘录样例被误报 ——', problems.slice(mark).map((p) => p.detail).join(' / '))
      process.exit(2)
    }
    checkExcerptBodies(block(`${sample}:2-5`), 'self-test') // 同正文、出处偏 3 行
    if (!problems.slice(mark).some((p) => p.kind === '摘录与出处不符')) {
      console.error('闸自测失败：「正文对、出处错」没被报出来（这闸是假的）')
      process.exit(2)
    }
    problems.length = mark
  }
  // `<code>` 漏转义：转义正确不报；裸 `<` 必报（渲染时那段文字会消失）。正文与代码块都要查。
  checkCodeEscaping('<pre><code>const p: Promise&lt;string&gt; = f()</code></pre>', 'self-test')
  if (problems.length !== mark) {
    console.error('闸自测失败：转义正确的 <code> 被误报 ——', problems.slice(mark).map((p) => p.detail).join(' / '))
    process.exit(2)
  }
  checkCodeEscaping('<pre><code>const p: Promise<string> = f()</code></pre>', 'self-test')
  if (!problems.slice(mark).some((p) => p.kind === 'code 内漏转义')) {
    console.error('闸自测失败：`<code>` 里漏转义的裸 `<` 没被报出来（渲染会吞字，这闸是假的）')
    process.exit(2)
  }
  problems.length = mark

  // spec 名必须可点（P0-10）：裸文本必报；包成链接不报（占位示例 spec/xxx.md 豁免）。
  problems.push(...checkSpecLinks('<p>spec：<code>spec/scheduler.md</code></p>', 'self-test'))
  if (!problems.slice(mark).some((p) => p.kind === 'spec 名不可点')) {
    console.error('闸自测失败：纯文本 spec 名没被报出来（读者点不进设计记录，这闸是假的）')
    process.exit(2)
  }
  problems.length = mark
  problems.push(...checkSpecLinks('<p>spec：<a href="../spec/scheduler.md"><code>spec/scheduler.md</code></a>、<code>spec/xxx.md</code></p>', 'self-test'))
  if (problems.length !== mark) {
    console.error('闸自测失败：已链接的 spec 名 / 占位示例被误报 ——', problems.slice(mark).map((p) => p.detail).join(' / '))
    process.exit(2)
  }
  problems.length = mark

  // 章节教学闭环（`P1-p`）自检：合法样例过、三类违规各自被抓（缺要点/题不足/缺参考答案）。
  if (自测章节检查().length > 0) { console.error('闸自测失败：章节教学闭环（缺要点 / 题不足 / 缺参考答案）'); process.exit(2) }
  // ---------- 闸缺口（2026-09-15 同批收口）：四条都要「会红」 ----------
  // ① 带属性的 <code class="…"> 同样要查漏转义（旧正则只匹配裸 <code>，属性形态整段漏检）
  checkCodeEscaping('<pre><code class="language-ts">const p: Promise<string> = f()</code></pre>', 'self-test')
  if (!problems.slice(mark).some((p) => p.kind === 'code 内漏转义')) {
    console.error('闸自测失败：带属性的 <code class> 里漏转义没被报出来（绕过面）')
    process.exit(2)
  }
  problems.length = mark
  checkCodeEscaping('<p>正文 <code class="hl">a &lt; b</code> 转义正确</p>', 'self-test')
  if (problems.length !== mark) {
    console.error('闸自测失败：转义正确且带属性的 <code> 被误报 ——', problems.slice(mark).map((p) => p.detail).join(' / '))
    process.exit(2)
  }

  // ② 出处与摘录块的**配对**：间隔超窗（或摘录块带属性）不许静默跳过（跳过 = 核对被绕过）
  if (sample) {
    const excerpt = readFileSync(resolve(process.cwd(), sample), 'utf8').split('\n').slice(4, 8).join('\n')
    const blockCls = (cite: string) => `<span class="code-src">${cite}</span><pre><code class="ts">${excerpt}</code></pre>`
    checkExcerptBodies(blockCls(`${sample}:5-8`), 'self-test')
    if (problems.length !== mark) {
      console.error('闸自测失败：带属性的 <pre><code class> 摘录被误报或漏配 ——', problems.slice(mark).map((p) => p.detail).join(' / '))
      process.exit(2)
    }
    const far = `<span class="code-src">${sample}:5-8</span>${'<p>中间隔了很长的说明文字，远超配对窗口。</p>'.repeat(30)}<pre><code>${excerpt}</code></pre>`
    checkExcerptBodies(far, 'self-test')
    if (!problems.slice(mark).some((p) => p.kind === '摘录块配不上')) {
      console.error('闸自测失败：出处与摘录块间隔超窗没被报出来（静默跳过即绕过核对）')
      process.exit(2)
    }
    problems.length = mark
  }

  // ③ 基准 commit 取页面**最后一次**声明（页脚在末尾；正文先提到别的 commit 不该劫持基准）
  if (declaredBaseline('正文提到 commit aaa1111，页脚写 commit bbb2222') !== 'bbb2222') {
    console.error('闸自测失败：基准 commit 应取最后一次（页脚）声明，不能被正文先出现的 commit 劫持')
    process.exit(2)
  }
  if (declaredBaseline('这段没有声明') !== undefined) {
    console.error('闸自测失败：没有基准声明时应返回 undefined')
    process.exit(2)
  }

  // ④ 不在基准里的文件必须报错（此前静默退工作树 → 「超出基准的引用」被洗成「引用真实」）
  if (hasGit()) {
    const root = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { encoding: 'utf8' }).split('\n')[0]?.trim()
    if (root && readAtCommit(root, 'package.json') && readAtCommit(root, 'packages/core/src/agent/code-graph.ts') === null) {
      const saved = pageCommit
      pageCommit = root
      checkSourceCitations('packages/core/src/agent/code-graph.ts:10', 'self-test')
      pageCommit = saved
      if (!problems.slice(mark).some((p) => p.kind === '引用不在基准')) {
        console.error('闸自测失败：不在基准里的文件被静默按工作树核对（应报「引用不在基准」）')
        process.exit(2)
      }
      problems.length = mark

      // ⑤ 裸 basename 引用（不带目录）不该因为**某个同名文件**不在基准里就报错。
      //    页面写 `index.ts:17` 时闸要把同名候选都摆出来看；只要**有一条**在基准里，
      //    这条引用就站得住（本文件头注释的原话：任一条候选成立即通过，重名文件不误报）。
      //    此前按「行数最多的那条在不在基准里」判 ⇒ 新包一加 `src/index.ts` 就会被挂到
      //    与它无关的页面名下（2026-10-08 G9-15 实见 3 条）。
      //    基准取**根提交**：它在历史里永不变，故这条自测不会随时间变旧。
      pageCommit = root
      checkSourceCitations('index.ts:1', 'self-test')
      pageCommit = saved
      const 裸引用误报 = problems.slice(mark).some((p) => p.kind === '引用不在基准')
      problems.length = mark
      if (裸引用误报) {
        console.error('闸自测失败：裸 basename 引用因某个同名文件不在基准里被误报（重名不该误报）')
        process.exit(2)
      }
    }
  }
  console.log('闸自测通过：干净样例不报；重叠 / 未闭合 / 虚构引用 / 越界行号 / 摘录与出处不符 / code 内漏转义（含带属性）/ 摘录块配不上 / 引用不在基准 / spec 名纯文本 必报 / 裸 basename 重名与已链接 spec 名不误报')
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
problems.push(...checkReadmeLinked())
problems.push(...checkChapterTeaching(pages.map((file) => ({ file, html: readFileSync(file, 'utf8') }))))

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
