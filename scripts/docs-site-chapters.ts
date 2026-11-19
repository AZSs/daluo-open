/**
 * **章节教学闭环检查**（`P1-p`，spec/docs-site.md 演进）：每章必须有「带走要点 + 自测题」。
 *
 * 缺口（研究结论）：本仓 5 章是写给**实现者**的（反直觉清单/关键决策/为什么不是另一种写法），
 * 但没有练习/自测/面试题——学习者读完无法自查。若存 22 章每章都有「检测题/双岗面试/带走要点」。
 * 本仓不照抄它的题量（那是课程产品），只补**最小闭环 + 闸**：每章 ≥1 个「带走要点」块（≥3 条）、
 * ≥3 道**折叠**自测题（`<details>` 带 `<summary>` 与参考答案），`check:site` 断言 5/5 通过。
 *
 * 为什么用 `<details>`：零 JS、可离线、读者先想再展开——与本仓「静态页零外部依赖」一致。
 * 纯函数：只返回违规列表（与 `docs-site-refs.ts` 同一形态，闸内自检可单独调用）。
 */
import type { Problem } from './docs-site-refs.ts'

/** 每章最少带走要点条数。 */
export const MIN_TAKEAWAY_ITEMS = 3
/** 每章最少折叠自测题数。 */
export const MIN_QUIZ_ITEMS = 3
/** 期望的章节数（章节页少于它不报错——「编写中」是既有语义；但**已产出的每章**都要过本检查）。 */
export const EXPECTED_TEACHING_CHAPTERS = 5

/** 一个页面（相对路径 + 正文）。 */
export interface ChapterPage {
  file: string
  html: string
}

/** 抽出一个 `<section class="takeaways">…</section>` 的内容（非贪婪，够用：块内不嵌套 section）。 */
function takeawaysBlock(html: string): string | undefined {
  const m = /<section[^>]*class="[^"]*\btakeaways\b[^"]*"[^>]*>([\s\S]*?)<\/section>/i.exec(html)
  return m?.[1]
}

/** 校验一页；返回问题（空 = 合格）。非章节页原样通过（只查已产出的章节）。 */
export function checkChapterTeachingPage(page: ChapterPage): Problem[] {
  const 出: Problem[] = []
  const block = takeawaysBlock(page.html)
  if (block === undefined) {
    出.push({
      file: page.file,
      kind: '章节缺带走要点',
      detail: '没有 <section class="takeaways">——读者读完拿不走「该记住什么」',
    })
    return 出
  }
  const 要点数 = (block.match(/<li\b/gi) ?? []).length
  if (要点数 < MIN_TAKEAWAY_ITEMS) {
    出.push({
      file: page.file,
      kind: '带走要点太少',
      detail: `带走要点只有 ${要点数} 条（下限 ${MIN_TAKEAWAY_ITEMS}）——至少三条才配得上「带走」`,
    })
  }
  const 题们 = [...block.matchAll(/<details\b([^>]*)>([\s\S]*?)<\/details>/gi)]
  if (题们.length < MIN_QUIZ_ITEMS) {
    出.push({
      file: page.file,
      kind: '自测题不足',
      detail: `折叠自测题只有 ${题们.length} 道（下限 ${MIN_QUIZ_ITEMS}）——一章三问是「读完能自查」的最低线`,
    })
  }
  出.push(...checkReproCommands(page.html))
  for (const [i, m] of 题们.entries()) {
    const 内 = m[2] ?? ''
    if (!/<summary\b/i.test(内)) {
      出.push({ file: page.file, kind: '自测题缺问题', detail: `第 ${i + 1} 道 <details> 没有 <summary>（读者看不到问的是什么）` })
    } else if (!/<p\b/i.test(内)) {
      出.push({ file: page.file, kind: '自测题缺参考答案', detail: `第 ${i + 1} 道 <details> 展开后没有 <p> 参考答案（只有问题不算闭环）` })
    }
  }
  return 出
}

/** 全站校验：只对「章节页」生效；返回问题清单。 */
export function checkChapterTeaching(pages: readonly ChapterPage[]): Problem[] {
  const 章节 = pages.filter((p) => p.file.replaceAll('\\', '/').includes('/chapters/'))
  return 章节.flatMap((p) => checkChapterTeachingPage(p))
}

/** 闸内自检：合法样例必须通过、三类违规各必须被抓住（返回失败原因；空 = 自检通过）。 */
export function 自测章节检查(): string[] {
  const 问题s: string[] = []
  const 样 = (块: string): string => `<html><body>${块}</body></html>`
  const 合格 = 样(`
  <section class="repro"><code>git cat-file -t 82cdc53</code><code>ls</code><code>npm run check:site</code></section>
  <section class="takeaways" id="takeaways">
    <h2>带走要点与自测</h2>
    <ul><li>a</li><li>b</li><li>c</li></ul>
    <details class="quiz"><summary>q1</summary><p>a1</p></details>
    <details class="quiz"><summary>q2</summary><p>a2</p></details>
    <details class="quiz"><summary>q3</summary><p>a3</p></details>
  </section>`)
  if (checkChapterTeachingPage({ file: 'docs/chapters/x.html', html: 合格 }).length > 0) 问题s.push('合格样例被误报')
  if (!checkChapterTeachingPage({ file: 'docs/chapters/x.html', html: 样('<p>无</p>') }).some((p) => p.kind === '章节缺带走要点')) 问题s.push('缺带走要点没被报出来')
  const 少题 = 合格.replace(/<details[\s\S]*?<\/details>/, '')
  if (!checkChapterTeachingPage({ file: 'docs/chapters/x.html', html: 少题 }).some((p) => p.kind === '自测题不足')) 问题s.push('自测题不足没被报出来')
  const 无答案 = 合格.replace('<summary>q1</summary><p>a1</p>', '<summary>q1</summary>')
  if (!checkChapterTeachingPage({ file: 'docs/chapters/x.html', html: 无答案 }).some((p) => p.kind === '自测题缺参考答案')) 问题s.push('自测题缺参考答案没被报出来')
  const 无命令 = 合格.replace(/<section class="repro">[\s\S]*?<\/section>/, '')
  if (!checkReproCommands(无命令).some((p) => p.kind === '章节缺可复现命令')) 问题s.push('缺可复现命令没被报出来')
  const 少命令 = '<section class="repro"><code>git log --oneline -1</code><code>npm run check:site</code></section>'
  if (!checkReproCommands(少命令).some((p) => p.kind === '可复现命令不足')) 问题s.push('可复现命令不足没被报出来')
  const 危险 = '<section class="repro"><code>git log</code><code>ls</code><code>rm -rf /</code></section>'
  if (!checkReproCommands(危险).some((p) => p.kind === '可复现命令不安全')) 问题s.push('危险命令没被报出来')
  return 问题s
}

/** 「本副本没有 .git / 无法本地核对」这类**过期自述**的模式（历史：产出章节的副本确无 .git）。 */
export const 过期基准自述模式: readonly RegExp[] = [
  /本副本无\s*<code>\.git<\/code>/,
  /没有\s*<code>\.git<\/code>\s*目录/,
  /没有\s*<code>\.git<\/code><\/strong>/,
  /无法在本地核对/,
  /未能本地核对/,
  /未本地核对/,
  /not a git repository/,
]

/**
 * **页脚基准自述诚实性**（`P2`，spec/docs-site.md 演进「页脚基准 commit 可核」）：
 * 当站点闸**已能核对**声明基准（仓库有 `.git`、该 commit 解析得到，即 `baselineVerified`）时，
 * 页面就不能再写「本副本没有 .git / 无法核对」——那是**过期的自述**，读者会以为这份解读没被核过。
 * 反过来，`baselineVerified=false`（副本真没有 git）时不判：那时自述是诚实的。
 */
export function checkStaleBaselineDisclaimer(html: string, opts: { baselineVerified: boolean }): Problem[] {
  if (!opts.baselineVerified) return []
  const 命中 = 过期基准自述模式.find((re) => re.test(html))
  if (命中 === undefined) return []
  return [{
    file: '(页面)',
    kind: '页脚基准自述过期',
    detail: '声明基准 commit 已被本地核对（仓库有 .git，站点闸对着它查过引用/摘录），但页面仍写「没有 .git / 无法核对」——改成核对结论（这是过期自述）',
  }]
}

/** 每章最少「可复现命令」条数（`P2`：用命令替代复制源码快照）。 */
export const MIN_REPRO_COMMANDS = 3
/** 允许出现在可复现命令里的程序（只读、本仓已具备；不引网络/安装/写操作）。 */
export const 允许命令程序: readonly string[] = ['git', 'grep', 'ls', 'wc', 'node', 'npm', 'cat', 'sed', 'head', 'tail', 'find']
/** 危险片段：写/删/装/联网/shell 注入——命中即红（课程页不该教这些）。 */
export const 禁止命令片段: readonly RegExp[] = [
  /\brm\b/, /\bmv\b/, /\bsudo\b/, /npm\s+(i|install|ci)\b/, /\bcurl\b/, /\bwget\b/,
  />/, /\$\(/, /\|\s*(sh|bash|zsh)\b/, /chmod\s+[0-7]*7/,
]

function 去标签(html: string): string {
  return html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim()
}

/** 抽出「可复现命令」段里的命令（`<section class="repro">` 内的 `<code>` 文本，按出现顺序）。 */
export function 可复现命令(html: string): string[] {
  const 段 = /<section[^>]*class="[^"]*\brepro\b[^"]*"[^>]*>([\s\S]*?)<\/section>/.exec(html)
  if (段 === null) return []
  return [...段[1]!.matchAll(/<code>([\s\S]*?)<\/code>/g)].map((m) => 去标签(m[1]!)).filter((c) => c !== '')
}

/**
 * **可复现命令检查**（`P2`，spec/docs-site.md 演进「每章可复现命令替代源码快照」）：
 * 每章必须有 1 个 `<section class="repro">`，里面 **≥ `MIN_REPRO_COMMANDS`(3) 条** `<code>` 命令；
 * 每条命令必须以**只读程序**开头、且不含写/删/装/联网/shell 注入片段（课程页不该教危险操作）。
 */
export function checkReproCommands(html: string): Problem[] {
  const 出: Problem[] = []
  const 段存在 = /<section[^>]*class="[^"]*\brepro\b[^"]*"[^>]*>[\s\S]*?<\/section>/.test(html)
  if (!段存在) {
    出.push({ file: '(页面)', kind: '章节缺可复现命令', detail: '没有 <section class="repro">——读者无法在本仓现场复算结论（复制源码快照会成为第二真相源）' })
    return 出
  }
  const 命令s = 可复现命令(html)
  if (命令s.length < MIN_REPRO_COMMANDS) {
    出.push({ file: '(页面)', kind: '可复现命令不足', detail: `可复现命令只有 ${命令s.length} 条（下限 ${MIN_REPRO_COMMANDS}）` })
  }
  for (const 命令 of 命令s) {
    const 首 = 命令.split(/\s+/)[0] ?? ''
    if (!允许命令程序.includes(首)) {
      出.push({ file: '(页面)', kind: '可复现命令不合法', detail: `「${命令.slice(0, 60)}」不是允许的只读程序（可复现命令只允许安全程序）` })
    }
    if (禁止命令片段.some((re) => re.test(命令))) {
      出.push({ file: '(页面)', kind: '可复现命令不安全', detail: `「${命令.slice(0, 60)}」含写/删/装/联网片段——课程页不该教危险操作` })
    }
  }
  return 出
}
