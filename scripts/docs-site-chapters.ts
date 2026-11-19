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
