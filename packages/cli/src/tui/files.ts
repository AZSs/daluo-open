/**
 * TUI `@` 文件提及（spec/tui.md 刀10）：**纯函数**——定位光标处的提及片段、给候选排序。
 * 不读盘（索引在 `file-index.ts`，成串的路径由装配方传进来），于是「输入 `@ 后命中什么」可单测。
 *
 * 与刀9 的补全**共用一套列表 UI**（`▸`/`Tab` 采纳/`↑↓` 选择）：候选源不同、交互不分叉。
 */

/** 光标处正在输入的提及片段。`start` 指向 `@` 本身（采纳时从这里替换掉整段）。 */
export interface Mention {
  /** `@` 在文本里的下标（包含 `@`）。 */
  start: number
  /** `@` 与光标之间的内容（可能是空串——刚敲下 `@`）。 */
  query: string
}

/**
 * 提及里不允许出现的字符：空白断句，`@` 自身另起一段，引号/括号是常见收尾。
 * 中文标点一并算收尾——中文不打空格，`@app.ts，` 里的逗号就是提及的终点。
 */
const MENTION_STOP = /[\s@'"`()[\],;，。、；：！？（）【】「」《》〈〉“”‘’…]/

/**
 * 从 `text` 的 `col` 位置往前找提及片段。
 *
 * 判据（三条，缺一条就会误触发）：
 * 1. 从光标往前扫到最近一个 `@`，**中间不能有空白/引号/括号**（否则那是上一句话里提到的文件）；
 * 2. `@` 前面若是**拉丁词字符**（`[A-Za-z0-9_]`），那它属于邮箱/装饰符一类（`a@b`）——**不当提及**。
 *    这里只看拉丁、**不看 CJK**：`foo@bar` 是邮箱，但 `看下@a` 必须是提及——中文写字不打空格，
 *    若把 `\p{L}` 一律当词字符，中文用户就永远敲不出提及（实测踩到的坑，见 e2e 刀10）；
 * 3. `@` 与光标之间不能换行（提及只在当前行内）。
 *
 * 返回 null = 光标处没有正在输入的提及（补全列表就不该弹）。
 */
export function mentionAt(text: string, col: number): Mention | null {
  const at = Math.max(0, Math.min(col, text.length))
  let i = at
  while (i > 0) {
    const ch = text[i - 1] ?? ''
    if (ch === '@') break
    if (MENTION_STOP.test(ch)) return null // 先撞到分隔符：这段不是提及
    i--
  }
  if (i === 0) return null // 扫到头也没见到 `@`
  const start = i - 1 // `@` 的下标
  const before = start === 0 ? '' : (text[start - 1] ?? '')
  if (before && /[A-Za-z0-9_]/.test(before)) return null // `a@b`：不是提及（中文另论，见上）
  return { start, query: text.slice(start + 1, at) }
}

/** 打分用的名字（路径最后一段）。 */
function basename(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? p : p.slice(i + 1)
}

/**
 * 候选排序（同类一致的三档）：**文件名前缀** > **路径前缀** > **路径里含**。
 * 同档内短路径优先（浅层文件比深层文件更可能是想要的那个），再按字典序——保证结果稳定可测。
 */
export function rankPaths(paths: readonly string[], query: string, limit: number): string[] {
  const q = query.toLowerCase()
  const scored: { p: string; tier: number }[] = []
  for (const p of paths) {
    const lower = p.toLowerCase()
    let tier: number
    if (!q) tier = 0 // 空查询（刚敲 `@`）：全算命中，交给下面的「短路径优先」排序
    else if (basename(lower).startsWith(q)) tier = 0
    else if (lower.startsWith(q)) tier = 1
    else if (lower.includes(q)) tier = 2
    else continue
    scored.push({ p, tier })
  }
  scored.sort((a, b) => a.tier - b.tier || a.p.length - b.p.length || (a.p < b.p ? -1 : a.p > b.p ? 1 : 0))
  return scored.slice(0, limit).map((s) => s.p)
}

/** 采纳候选项：把 `@query` 整段换成 `@<path>`（末尾留一个空格好接着打字）。 */
export function applyMention(text: string, mention: Mention, path: string): { text: string; col: number } {
  const 前 = text.slice(0, mention.start)
  const 后 = text.slice(mention.start + 1 + mention.query.length)
  const 插入 = `@${path} `
  return { text: 前 + 插入 + 后, col: 前.length + 插入.length }
}
