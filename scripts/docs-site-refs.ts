/**
 * 站点引用面检查（第 7/8 类）——从 `scripts/check-docs-site.ts` 拆出（`G10-05` 源码预算：
 * 那道闸已在自己的 ceiling 上，只降不升；新两类 60+ 行拆到这里，闸本体保持原体积）。
 *
 * 纯函数：**只返回违规列表，不碰外层 `problems` 数组**——这样两类判定能被闸内自检单独调用，
 * 也不会出现「helper 偷偷往调用方数组里塞东西」的隐式耦合。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** 一条问题（与 `check-docs-site.ts` 的 `Problem` 同形；这里是**唯一定义处**）。 */
export interface Problem {
  file: string
  kind: string
  detail: string
}

/** 唯一允许不包链接的 `spec/*.md`：它是讲解「仓库相对路径」写法的占位示例，不是真文件。 */
export const SPEC_PLACEHOLDER = 'spec/xxx.md'

/**
 * 第 7 类：`spec/x.md` 必须是可点链接（`P0-10`）。
 *
 * 为什么：设计记录在 `spec/` 里，但页面此前只写 `<code>spec/x.md</code>` 纯文本 —— 读者要自己
 * 拼路径去仓库找，等于没有入口。这里只判「有没有包成 `<a>`」；链接**指向的文件是否存在**由第 3 类
 * 统一判（同一个解析器：`../spec/x.md` 相对页面目录 resolve），不重复造第二套判定。
 */
export function checkSpecLinks(html: string, file: string): Problem[] {
  const 出: Problem[] = []
  // 先把已有 `<a>…</a>` 整段抹成等长空白（保偏移），剩下的 `<code>spec/…</code>` 就是没链接的。
  const 去锚 = html.replace(/<a\b[^>]*>[\s\S]*?<\/a>/g, (m) => ' '.repeat(m.length))
  for (const m of 去锚.matchAll(/<code>(spec\/[a-z0-9-]+\.md)<\/code>/g)) {
    const 名 = m[1]!
    if (名 === SPEC_PLACEHOLDER) continue
    出.push({
      file,
      kind: 'spec 名不可点',
      detail: `${名} 是纯文本 —— 包成 <a href="…"> 读者才能从正文点进设计记录`,
    })
  }
  return 出
}

/**
 * 第 8 类：根 `README.md` 必须链文档站（`P0-10`）。
 *
 * 只在「当前工作目录就是仓根」时判（夹具运行时 `--root` 指向临时站点，但 cwd 仍是仓根，读真 README）。
 * README 不存在时**不报**（子目录/夹具场景）：这不是「通过」，而是「不在受检面」。
 */
export function checkReadmeLinked(cwd: string = process.cwd()): Problem[] {
  const 出: Problem[] = []
  const 文件 = join(cwd, 'README.md')
  if (!existsSync(文件)) return []
  const 文本 = readFileSync(文件, 'utf8')
  if (!文本.includes('docs/index.html')) {
    出.push({
      file: 'README.md',
      kind: 'README 未链文档站',
      detail: 'README 里没有 docs/index.html —— 文档站与 spec 记录从首屏走不到',
    })
  }
  return 出
}


/**
 * 第 3 类：本地链接/资源必须真实存在（从 `check-docs-site.ts` 拆出，体积原因）。
 *
 * 例外只有一条、且是**页面自己声明**的：所在条目里写着「编写中」（尚未产出的章节页，形如
 * `<li><a href="…">第一章…</a><span class="upcoming">编写中</span></li>`）→ 降级为提醒。
 * 不用 CLI 白名单，是因为那种开关会留在 CI 里没人摘；页面文字改了，检查就自动收紧。
 */
export function checkLocalLinks(
  html: string,
  file: string,
  allowMissing: readonly string[] = [],
): { problems: Problem[]; warnings: string[] } {
  const problems: Problem[] = []
  const warnings: string[] = []
  const declaredRanges: Array<[number, number]> = []
  for (const m of html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)) {
    if (/编写中/.test(m[0])) declaredRanges.push([m.index, m.index + m[0].length])
  }
  const declaredAt = (i: number): boolean => declaredRanges.some(([a, b]) => i >= a && i < b)

  const targets: Array<{ target: string; declared: boolean }> = []
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const target = /href="([^"]+)"/.exec(m[1] ?? '')?.[1]
    if (target) targets.push({ target, declared: declaredAt(m.index ?? 0) })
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
      warnings.push(`${file}: 链接 ${target} 尚未产出，但页面已标注「编写中」——按提醒处理`)
      continue
    }
    problems.push({ file, kind: '链接不存在', detail: `${target} → 磁盘上没有这个文件` })
  }
  return { problems, warnings }
}

// 章节教学闭环检查（`P1-p`）从 refs 转出：`check-docs-site.ts` 顶在 ceiling 上，合并一条 import。
export { checkChapterTeaching, checkStaleBaselineDisclaimer, 自测章节检查 } from './docs-site-chapters.ts'
