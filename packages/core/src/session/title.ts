/**
 * 会话显示名（spec/session-lifecycle.md 决策 4 + 演进「显示层兜底」）。
 *
 * **真相只有一个**：用户改名写的 `session/renamed`（fold 投影进 `state.title`）。这里补的是**兜底**——
 * 从日志里首条用户消息派生一个人话标题，好让侧栏/列表不再只剩 `s-1789534717731.jsonl` 这种文件名
 * （dsh 的侧栏正是这样：没起过名的会话也显示首条消息截断）。
 *
 * 三条纪律：
 * ① **兜底不落日志**：它是**读时派生**的显示值，不是第二条真相——列表多出名字，但日志里一个事件都没多。
 *    删掉这段代码，只是列表重新显示文件名而已（判据把这条钉住：派生之后日志字节不变）。
 * ② **从原始事件取，不从 fold 的 messages 取**：`state.messages` 会被 compaction 重写成
 *    「[摘要] + 最近若干条」（spec/compaction.md），压缩过的老会话在那里已经**没有**首条用户消息了。
 * ③ 归一化口径照 dsh `packages/session/session-title/src/normalize.ts`：先洗掉终端转义/控制字符/
 *    不可见方向符（它们能把标题**显示成假的**），压空白取首行，再按 UTF-8 字节截断——**不切断码点**
 *    （中文一字 3 字节：按字符截会超预算，按字节硬切会出乱码）。
 */
import type { SessionEvent } from './event/schema.ts'

/** 终端转义序列：OSC（含未闭合尾巴）、CSI（颜色等）、其余两字节 ESC。 */
const OSC_SEQUENCE = /\u001B\][\s\S]*?(?:\u0007|\u001B\\|$)/gu
const CSI_SEQUENCE = /\u001B\[[0-?]*[ -/]*[@-~]/gu
const ESC_SEQUENCE = /\u001B[@-_]/gu
/** 非空白 C0/C1 控制字符。 */
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu
/** 不可见的方向/零宽控制符（可让显示的标题与实际内容不一致）。 */
const INVISIBLE_CONTROL = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu

/** 兜底标题的字节预算（够读一眼，不占满整行）。 */
export const TITLE_MAX_BYTES = 96
/** 兜底标题的字符上限（英文标题不该长到半屏）。 */
export const TITLE_MAX_CHARS = 40

/** 洗成一行：去转义/控制/不可见字符，压空白，取首行。 */
export function cleanTitleText(input: string): string {
  return input
    .replace(OSC_SEQUENCE, '')
    .replace(CSI_SEQUENCE, '')
    .replace(ESC_SEQUENCE, '')
    .replace(CONTROL_CHARACTER, '')
    .replace(INVISIBLE_CONTROL, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** 按 UTF-8 字节预算截断，**不切断码点**（逐码点累加，超预算即停）。 */
export function truncateTitleUtf8(input: string, maxBytes: number): string {
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input
  let used = 0
  let out = ''
  for (const ch of input) {
    const bytes = Buffer.byteLength(ch, 'utf8')
    if (used + bytes > maxBytes) break
    out += ch
    used += bytes
  }
  return out
}

/**
 * 从一段文本派生兜底标题；洗完为空（纯控制字符/空白）→ `undefined`（**不造空标题**：
 * 列表显示文件名，比显示一个空串诚实）。
 */
export function fallbackSessionTitle(
  input: string | undefined,
  maxBytes = TITLE_MAX_BYTES,
  maxChars = TITLE_MAX_CHARS,
): string | undefined {
  if (typeof input !== 'string') return undefined
  const one = cleanTitleText(input)
  if (one === '') return undefined
  let chars = ''
  let count = 0
  for (const ch of one) {
    if (count >= maxChars) break
    chars += ch
    count += 1
  }
  const cut = truncateTitleUtf8(chars, maxBytes).trimEnd()
  return cut === '' ? undefined : cut
}

/**
 * 一条会话的显示名：**用户起的名字优先**（`session/renamed` 的投影），否则从**原始事件**里首条
 * `message/user` 派生。两样都取不到 → `undefined`（调用方显示文件名）。
 */
export function sessionTitleOf(
  state: { readonly title?: string },
  events: readonly SessionEvent[],
): string | undefined {
  if (state.title !== undefined && state.title !== '') return state.title
  for (const event of events) {
    if (event.type === 'message/user') {
      const derived = fallbackSessionTitle(event.content)
      if (derived !== undefined) return derived
    }
  }
  return undefined
}
