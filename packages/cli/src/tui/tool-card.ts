/**
 * 工具卡片正文（spec/tui.md 刀13）：**折叠**与**diff 分类**，纯函数。着色在 `screen.ts`（那里才碰 chalk）。
 * 折叠规则（`foldRows`）与归一行（`contentLines`）自刀15 起**也给思维链用**（spec/tui.md 刀15）——
 * 同一份「留头留尾 + 如实报出还剩几行」的规矩，不抄第二份。
 *
 * 为什么先要「分类」再上色：统一 diff 的行首 `+`/`-` 与**普通输出的**行首很撞（markdown 列表、表格横线、
 * 命令行参数 `--flag`、负数）。只按行首上色会把一大片无关输出染红。故先判**整段像不像 diff**，
 * 不像就一律不上色（`codex`/`opencode` 同一条路子：先识别 diff 块，再逐行着色）。
 * 判据取**只认 `@@` 块头**：统一 diff 一定有它，而列表/表格/参数不会有——这一条把误染率压到几乎零。
 *
 * 折叠阈值 5 行（对齐 `codex` `exec_cell` 的 `TOOL_CALL_MAX_LINES=5`），但**头尾都留**（刀91）：
 * 这一层原来只留头，理由是「正文本身（`tool-result-budget.ts` 的 `previewOf`）已经是头+省略+尾，
 * 再留尾就重复」——那条推理只在**展开**时成立。折叠态只画头 5 行，`previewOf` 特意留下的尾巴
 * （`FAIL` / `AssertionError` / `N failed`）一个字都看不见，而 core 留尾的整条理由正是
 * 「工具的结论与报错几乎总在输出末尾」。118×37 实帧（`npm test` 失败那张卡）折叠态是
 * `RUN v3.2.7 / 1 / 2 / 3 / … 还有 22 行`——最该看的两行恰好落在那 22 行里。
 */

/** 折叠后显示几行（对齐 `codex` `TOOL_CALL_MAX_LINES`）。 */
export const TOOL_FOLD_LINES = 5

/** 折叠提示行的前缀（刀13 定的措辞：**如实报出还有多少行**）。`screen.ts` 与判据都认这一段。 */
export const FOLD_MORE_PREFIX = '… 还有 '

/** 一行的着色类别。`more` = 折叠提示行（灰色，不属于 diff 也不属于正文）。 */
export type ToolLineKind = 'add' | 'del' | 'hunk' | 'more' | 'plain'

export interface ToolCardRow {
  text: string
  kind: ToolLineKind
}

/**
 * 整段预览像不像一段统一 diff：**只认 `@@` 块头**。
 *
 * 不认 `+++`/`---` 单独出现：文件头两行在「diff 正文」与「普通文本里的分隔线」两种情况下都出现，
 * 单看它们判不准（表格横线 `---` 就会被误判）；只有 `@@ -1,2 +1,3 @@` 这种块头是 diff 独有的。
 */
export function looksLikeDiff(lines: readonly string[]): boolean {
  return lines.some((l) => l.startsWith('@@ '))
}

/** 单行的类别。`是diff` 为假时一律 `plain`——这是「不误染」的那道闸。 */
export function diffKindOf(line: string, 是diff: boolean): ToolLineKind {
  if (!是diff) return 'plain'
  if (line.startsWith('@@ ')) return 'hunk'
  if (line.startsWith('+++') || line.startsWith('---')) return 'plain' // 文件头，不是增删行
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'plain'
}

/**
 * 正文归一：CRLF → LF、裁掉**末尾**空行（`\n` 结尾是命令输出的常态）；空正文 ⇒ 零行。
 * 中间的空行是内容（代码块、段落分隔），一律留着。
 */
export function contentLines(text: string): string[] {
  const 文本 = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  return 文本.trim() === '' ? [] : 文本.split('\n')
}

/**
 * **折叠规则**（刀13 定的，刀15 的思维链共用；刀91 改成头尾都留）：留下头 `⌊foldLines/2⌋` 行与
 * 尾 `⌈foldLines/2⌉` 行，中间夹一行提示「… 还有 N 行（Ctrl+O 展开）」——**如实**报出被折掉的
 * 行数（默默截断才是藏事实）。**头少尾多**：结论/报错在末尾（与 core `truncateMiddle` 同一条理由），
 * 头部只要「知道它从哪儿开始」。`expanded` 或本来就不超 ⇒ 原样。
 *
 * 折叠态的总行数仍是 `foldLines + 1`（与只留头那版一样）——消息区的高度算式不为它变。
 */
export function foldRows(lines: readonly string[], expanded: boolean, foldLines: number): string[] {
  if (expanded || lines.length <= foldLines) return [...lines]
  const 头 = Math.floor(foldLines / 2)
  const 尾 = foldLines - 头
  return [
    ...lines.slice(0, 头),
    `${FOLD_MORE_PREFIX}${lines.length - foldLines} 行（Ctrl+O 展开）`,
    ...lines.slice(lines.length - 尾),
  ]
}

/**
 * 卡片正文行：折叠到 `TOOL_FOLD_LINES` 行；超出的部分折成一行提示。
 * 空预览 ⇒ **零行**（不是一行空串）：调用方按行数算布局，多出来的一行会把消息区挤歪。
 */
export function toolCardRows(preview: string, expanded: boolean, 摘要?: string): ToolCardRow[] {
  const 全行 = contentLines(preview)
  const 是diff = looksLikeDiff(全行)
  /**
   * **结构化摘要行**（`X-01`）：有它就先铺它（`kind: 'plain'`，不参与 diff 着色），再铺正文。
   * 没有就**什么都不变**——这是「给新工具加 data 是加号」的落点。
   */
  if (摘要 !== undefined && 摘要 !== '') {
    return [
      { text: `· ${摘要}`, kind: 'plain' },
      ...foldRows(全行, expanded, TOOL_FOLD_LINES).map((text) => ({
        text,
        kind: text.startsWith(FOLD_MORE_PREFIX) ? 'more' as const : diffKindOf(text, 是diff),
      })),
    ]
  }
  return foldRows(全行, expanded, TOOL_FOLD_LINES).map((text) => ({
    text,
    // 提示行不是正文：`diffKindOf` 判它 `plain`，但它该是灰的，故单列一类
    kind: text.startsWith(FOLD_MORE_PREFIX) ? 'more' : diffKindOf(text, 是diff),
  }))
}
