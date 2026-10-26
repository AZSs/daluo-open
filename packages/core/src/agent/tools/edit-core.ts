import { READ_FILE } from './names.ts'
/**
 * 编辑核心纯函数（spec/multiedit.md）：edit 与 multiedit 共享的精确替换引擎。
 * applyEdits(content, edits) 对一段文本顺序应用多处精确替换——不感知文件/read-first 门（门在 dispatch 层）。
 * 返回 {ok:true, text, count} 或 {ok:false, message}；message 不带工具名前缀（调用方 edit/multiedit 各自加）。
 */
export interface EditOp {
  old_string: string
  new_string: string
  replace_all?: boolean
}

export type EditResult =
  /** `降级`：本次替换用过哪几级放宽（**如实说**：模型下次该把上下文抄准一点）。 */
  | { ok: true; text: string; count: number; 降级?: readonly 匹配级别[] }
  | { ok: false; message: string }

/**
 * 顺序应用多处精确替换（同一内容多次替换）。任一 op 失败 → 整体失败（返回 message，不返回半成品 text）。
 * 语义与 edit 单点替换一致：old==new 拒、0 次 not found、>1 次非 replace_all ambiguous。
 */
export function applyEdits(content: string, edits: readonly EditOp[]): EditResult {
  let text = content
  let totalCount = 0
  const 用过 = new Set<匹配级别>()
  for (const op of edits) {
    if (op.old_string === op.new_string) {
      return { ok: false, message: 'old_string 与 new_string 相同（无改动），检查是否忘了改 new_string' }
    }
    // ① **精确**（子串级，与加降级之前逐字相同的行为）
    const 精确数 = text.split(op.old_string).length - 1
    if (精确数 > 0) {
      if (精确数 > 1 && !op.replace_all) {
        return { ok: false, message: `old_string 出现 ${精确数} 次（ambiguous）——位置：${位置文案(全部下标(text, op.old_string).map((i) => 行号Of(text, i)))}；用 replace_all 全换，或加更多上下文让它唯一` }
      }
      text = op.replace_all ? text.split(op.old_string).join(op.new_string) : text.replace(op.old_string, op.new_string)
      totalCount += op.replace_all ? 精确数 : 1
      continue
    }
    // ② **逐级放宽**（`G2-07`）：整行序列匹配，先在**最严的那一级**上找
    const 命中 = 按级找行段(text, op.old_string)
    if (命中 !== undefined) {
      if (命中.行号们.length > 1 && !op.replace_all) {
        return { ok: false, message: `old_string 在「${命中.级}」这一级上出现 ${命中.行号们.length} 次（ambiguous）——位置：${位置文案(命中.行号们.map((i) => i + 1))}；用 replace_all 全换，或加更多上下文让它唯一` }
      }
      const 行们 = text.split('\n')
      const n = op.old_string.split('\n').length
      const 用哪几处 = op.replace_all ? 命中.行号们 : [命中.行号们[0]!]
      // 从后往前替换：前面的行号才不会被后面的替换挪位
      for (const i of [...用哪几处].sort((a, b) => b - a)) {
        行们.splice(i, n, ...op.new_string.split('\n'))
      }
      text = 行们.join('\n')
      totalCount += 用哪几处.length
      用过.add(命中.级)
      continue
    }
    // ③ 全都对不上 ⇒ **如实报「找不到」+ 指路**（不说假话、也不猜着改）
    return { ok: false, message: 找不到的话(text, op.old_string) }
  }
  return { ok: true, text, count: totalCount, ...(用过.size > 0 ? { 降级: [...用过] } : {}) }
}

/** 逐级找「整行序列」：返回**第一个有命中的级别**（顺序即优先级：先用最严的）。 */
function 按级找行段(text: string, old_string: string): { 级: 匹配级别; 行号们: number[] } | undefined {
  const 文件行 = text.split('\n')
  // **末尾那个换行不算一行**（去掉一个）：不去的话 `old_string` 结尾的 `\n` 会变成一个空行，
  // 而空行在「缩进归一」下与文件末尾那个空元素对得上 ⇒ 会在莫名其妙的位置命中（实测踩到：
  // 两处本该判 ambiguous 的匹配被判成「唯一命中一次」）。
  const 目标行 = (old_string.endsWith('\n') ? old_string.slice(0, -1) : old_string).split('\n')
  for (const 级 of 匹配级别们) {
    if (级 === '精确') continue // 精确那一路走的是**子串**语义，在上面单独处理（别把行级匹配混进来）
    const 行号们 = 找行段(文件行, 目标行, 级)
    if (行号们.length > 0) return { 级, 行号们 }
  }
  return undefined
}

/**
 * 「未命中」**不是**「文件变了」的情形：文件是一份 JSON（内容被转义进字符串里），而 `old_string` 是多行
 * 自然文本。来由见 `spec/edit-tool.md` 演进（2026-10-23）：`.ipynb` 的一格代码在盘上是 `"print(x + y)\n",`
 * ——按屏上那样写多行 `old_string` **必然**找不到，而旧文案说「文件可能已变」，那是**假话**（一个字节没变），
 * 模型会去重读、重试同一个形状。判定只在**失败路径**上做，且给体积上限（别为一个报错去 parse 100MB）。
 */
function 是JSON文件(text: string): boolean {
  if (text.length > 2 * 1024 * 1024) return false
  const 首 = text.trimStart().charAt(0)
  if (首 !== '{' && 首 !== '[') return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** 全失败时的错误文案（`G2-08` 的指路那一半）：点名最像的那一段，并把**第一处差异**摆出来。 */
function 找不到的话(text: string, old_string: string): string {
  const 头 =
    old_string.includes('\n') && 是JSON文件(text)
      ? `old_string not found（**先别怀疑文件变了** —— 这个文件是 JSON：内容里的换行被转义成 \`\\n\`、多行文本按行拆成一项一项，形如 \`"print(x + y)\\n"\`，所以按屏上那样写的多行 old_string 在盘上找不到）。改法：① 先 ${READ_FILE}，**照抄盘上的形态**（引号、逗号、\`\\n\` 转义都要带上）再改；② 或只改**单行片段** —— 单行文本在 JSON 里逐字存在，能直接命中`
      : `old_string not found（文件可能已变，先 ${READ_FILE}）`
  const 最像 = 找最像的段(text, old_string)
  if (最像 === undefined) return 头
  const 文件行 = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
  const 目标行 = (old_string.endsWith('\n') ? old_string.slice(0, -1) : old_string).split('\n')
  const 尾巴 = '。相似度再高也不替你改（差一个字符可能是另一个分支）——照着上面那行把 old_string 抄准。'
  const n = Math.max(目标行.length, 文件行.length)
  for (let j = 0; j < n; j += 1) {
    const 期 = 归一化行(目标行[j] ?? '', '标点归一')
    const 实 = 归一化行(文件行[最像.起始行 - 1 + j] ?? '', '标点归一')
    if (期 === 实) continue
    return `${头}。**最像的是第 ${最像.起始行}-${最像.结束行} 行**（相似度 ${最像.相似度.toFixed(2)}）。差在第 ${最像.起始行 + j} 行：期望 \`${(目标行[j] ?? '(少了这一行)').trim().slice(0, 80)}\`，实际 \`${(文件行[最像.起始行 - 1 + j] ?? '(没有这一行)').trim().slice(0, 80)}\`` + 尾巴
  }
  return `${头}。**最像的是第 ${最像.起始行}-${最像.结束行} 行**（相似度 ${最像.相似度.toFixed(2)}）：逐行归一之后完全一致 —— 差异只在空白/标点，把那几行原样抄一遍即可` + 尾巴
}
/**
 * **匹配级别**（`G2-07`，spec/edit-tool.md 演进）。**只放宽「对不齐」，不放宽「改哪儿」**：
 * 每一级都必须在文件里找到**唯一**（或 `replace_all` 下的全部）位置，找到才用。
 */
export type 匹配级别 = '精确' | '行尾空白' | '两侧空白' | '缩进归一' | '标点归一'

/** 一级比一级松：先精确；对不齐再逐级放宽（顺序即优先级，**先用最严的那一级**）。 */
export const 匹配级别们: readonly 匹配级别[] = ['精确', '行尾空白', '两侧空白', '缩进归一', '标点归一']

/** Unicode 标点归一（**只用于比较**，替换进文件的仍是 new_string 原文）。 */
function 标点归一(s: string): string {
  return s.replace(/[\u2018\u2019\u201B]/g, "'").replace(/[\u201C\u201D\u201F]/g, '"').replace(/[\u2013\u2014]/g, '-')
}

/** 一行按级别归一（比较用）。 */
function 归一化行(行: string, 级: 匹配级别): string {
  if (级 === '行尾空白' || 级 === '两侧空白') return 行.replace(/[ \t\r]+$/u, '')
  // `缩进归一`：左侧空白也忽略 —— **这是本仓比上游多走的一级**，理由：缩进对不齐是模型抄上下文
  // 最常犯的错（上游只做「整段首行的左侧 + 每行右侧」）。它仍然只放宽**空白**，不放宽标记；
  // 而且照样要求唯一命中 —— 松到「标记也不同」那一级就纯粹是猜了。
  if (级 === '缩进归一') return 行.trimStart().replace(/[ \t\r]+$/u, '')
  if (级 === '标点归一') return 标点归一(行.trimStart().replace(/[ \t\r]+$/u, ''))
  return 行
}

/** 在**整行序列**里找与 `oldLines` 对得上的连续行（行级降级只走这条路）。返回命中的起始行号。 */
function 找行段(文件行: readonly string[], oldLines: readonly string[], 级: 匹配级别): number[] {
  const 命中: number[] = []
  const n = oldLines.length
  if (n === 0 || 文件行.length < n) return 命中
  for (let i = 0; i + n <= 文件行.length; i += 1) {
    let 全对 = true
    for (let j = 0; j < n; j += 1) {
      let 左 = 归一化行(文件行[i + j]!, 级)
      let 右 = 归一化行(oldLines[j]!, 级)
      // 「两侧空白」那一级：整段**首行**允许左侧空白不同（末行的右侧空白已在行尾归一里处理）
      if (j === 0 && 级 === '两侧空白') { 左 = 左.trimStart(); 右 = 右.trimStart() }
      if (左 !== 右) { 全对 = false; break }
    }
    if (全对) 命中.push(i)
  }
  return 命中
}

/** 字符级相似度（0~1）：编辑距离 / 较长者。相等的串直接短路（最常见的一档）。 */
function 字符相似度(a: string, b: string): number {
  if (a === b) return 1
  const 长 = Math.max(a.length, b.length)
  if (长 === 0) return 1
  return 1 - 编辑距离(a, b) / 长
}

/** 经典 DP 编辑距离（两行滚动数组：行长几十字符，够快）。 */
function 编辑距离(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  let 上 = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    const 本 = [i, ...Array<number>(b.length).fill(0)]
    for (let j = 1; j <= b.length; j += 1) {
      本[j] = Math.min(上[j]! + 1, 本[j - 1]! + 1, 上[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    上 = 本
  }
  return 上[b.length]!
}

/**
 * **最像的那一段在哪儿**（`G2-08` 的「指路」那一半）：所有级别都失败时找出最像的等长窗口
 * （相似度 ≥ 阈值才给出来）。
 *
 * **为什么只指路、不自动改**：相似度高不等于「就是这里」—— 差一个字符的两段代码在语义上可能是
 * 两个完全不同的分支，**静默改错位置**是编辑工具最坏的失效模式（比报「找不到」坏得多）。
 * 上游（claude-code 的 Replacer）在 0.65 阈值处**直接应用**；本仓取同一个阈值，但只用来**指路**。
 */
export function 找最像的段(
  content: string,
  old_string: string,
  阈值 = 0.65,
): { 起始行: number; 结束行: number; 相似度: number } | undefined {
  // 末尾那个换行不算一行（否则每份文件都凭空多一行空行，行号全偏 1）
  const 文件行 = (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n')
  const 目标行 = (old_string.endsWith('\n') ? old_string.slice(0, -1) : old_string).split('\n')
  if (目标行.length === 0 || 目标行.length > 文件行.length) return undefined
  const n = 目标行.length
  let 最好: { 起始行: number; 结束行: number; 相似度: number } | undefined
  for (let i = 0; i + n <= 文件行.length; i += 1) {
    // **提前退出**：逐行算，剩下的行就算全满也追不上当前最好分就丢掉这个窗口
    //（绝大多数窗口在第一行就被淘汰 —— 否则大文件上「逐字符比」会变成一场全表扫描）
    let 和 = 0
    let 追不上 = false
    for (let j = 0; j < n; j += 1) {
      if (最好 !== undefined && (和 + (n - j)) / n < 最好.相似度) { 追不上 = true; break }
      和 += 字符相似度(归一化行(文件行[i + j]!, '标点归一'), 归一化行(目标行[j]!, '标点归一'))
    }
    if (追不上) continue
    const 分 = 和 / n
    if (最好 === undefined || 分 > 最好.相似度) 最好 = { 起始行: i + 1, 结束行: i + n, 相似度: 分 }
  }
  return 最好 !== undefined && 最好.相似度 >= 阈值 ? 最好 : undefined
}

/**
 * 歧义消息里的**位置清单**（`G2-13` 顺手加的）：歧义时模型最需要的是「那几处在哪」——
 * 只说「出现 3 次」它只能把整个文件再读一遍去数。最多列 10 处（再多也没用，它该用 `replace_all`）。
 */
function 位置文案(行号们: readonly number[]): string {
  const 前 = 行号们.slice(0, 10).map((n) => `第 ${n} 行`).join('、')
  return 行号们.length > 10 ? `${前} 等 ${行号们.length} 处` : 前
}

/** 字符下标 → 1 基行号。 */
function 行号Of(text: string, 下标: number): number {
  let 行 = 1
  for (let i = 0; i < 下标 && i < text.length; i += 1) if (text[i] === '\n') 行 += 1
  return 行
}

/** 子串在文本里的全部起点下标（判据要「出现在哪几行」，空子串除外）。 */
function 全部下标(text: string, 子串: string): number[] {
  const 出: number[] = []
  if (子串 === '') return 出
  let 从 = 0
  for (;;) {
    const i = text.indexOf(子串, 从)
    if (i < 0) return 出
    出.push(i)
    从 = i + 1
  }
}
