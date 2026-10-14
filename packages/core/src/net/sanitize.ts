/**
 * **不可见字符清洗**（`G6-61`）：不可信内容进模型前的防注入走私（ASCII smuggling）。
 *
 * **为什么必须做**：`Cf`（格式字符，如零宽空格/双向控制/标签区 `U+E0000–E007F`）、`Co`（私用区）、
 * `Cn`（未分配）以及变体选择符，在终端与编辑器里**看不见**，却能承载**完整指令** —— 一份网页、
 * 一个 MCP 工具返回、一段被 curl 回来的文本，就能把「人类看不见、模型看得见」的指令带进上下文。
 * 上游（claudecode / codex）都对不可信输出做这一道；本仓此前只做了**环境脱敏**与 SSRF，
 * 这一面是缺的。
 *
 * **口径（三条）**：
 * ① NFKC **归一**：兼容字符（全角、连字、上标…）折叠成常规形态 —— 走私常用它们伪装关键字；
 * ② **剥离** `Cf`/`Co`/`Cn` + 两个已知走私区间（变体选择符 `U+FE00–FE0F`、`U+E0100–E01EF`）；
 *    `\n`/`\r`/`\t` 属 `Cc`，**不在剥离面**（排版靠它们）；
 * ③ **如实报数**：剥离了多少、哪几类 —— 静默改字节是本仓最忌讳的失败形态（调用方要能说出
 *    「这份内容和原文不一样」）。
 */

/** 已知走私区间（都不在 Cf/Co/Cn 里，得单列）：变体选择符与其补充区。 */
const SMUGGLING_RANGES: readonly (readonly [number, number])[] = [
  [0xfe00, 0xfe0f],
  [0xe0100, 0xe01ef],
]

/** 不可见/走私字符的类别判定（纯函数，导出给判据直接钉）。 */
export function isHiddenChar(cp: number): boolean {
  if (SMUGGLING_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)) return true
  const ch = String.fromCodePoint(cp)
  return /\p{Cf}|\p{Co}|\p{Cn}/u.test(ch)
}

export interface StripResult {
  /** 归一 + 剥离后的文本。 */
  text: string
  /** 被剥掉的字符数（0 = 原样）。 */
  removed: number
  /** 被剥掉的类别（去重、稳定序；给人话用）。 */
  kinds: string[]
}

function 类别(cp: number): string {
  if (SMUGGLING_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)) return '变体选择符'
  const ch = String.fromCodePoint(cp)
  if (/\p{Cf}/u.test(ch)) return '格式字符'
  if (/\p{Co}/u.test(ch)) return '私用区'
  return '未分配'
}

/** 清洗：NFKC 归一 → 逐码点剥离不可见字符 → 如实报数。 */
export function stripHiddenChars(input: string): StripResult {
  const 归一 = input.normalize('NFKC')
  let out = ''
  let removed = 0
  const kinds = new Set<string>()
  for (const ch of 归一) {
    const cp = ch.codePointAt(0)!
    if (isHiddenChar(cp)) {
      removed += 1
      kinds.add(类别(cp))
      continue
    }
    out += ch
  }
  return { text: out, removed, kinds: [...kinds].sort() }
}
