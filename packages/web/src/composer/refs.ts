/**
 * `@` 引用弹层（旧 `page.js:4430-4500` 的 refs 段）的纯逻辑：**当前插入符处是不是一个 @ token**、
 * 服务端候选怎么映射、选中后往输入框里插什么。
 *
 * 三条交互约定（旧页注释原话）必须一起搬：
 * ① 弹层开着时 Enter 是「选中这一条」而不是发送（本文件不管按键，见 `keyboard.ts`）；
 * ② ↑↓ 在候选间移动、Esc 收起、Tab 也选中；
 * ③ 选中后把光标放在插入文本之后（继续打斜杠就往里走）。
 *
 * 插入文本一律走 `core/ref.ts` 的 `formatMention`：它返回 undefined 表示**语法表示不了**
 * （控制字符/引号等）——那时宁可不插，也别写一个读不回的提及。
 */
import { activeAtToken, formatMention } from '../core/ref.ts'

/** 一个候选：服务端只回裸路径 + 类型（目录不带尾斜杠；尾斜杠是呈现/插入时补的）。 */
export interface RefCandidate {
  path: string
  kind: 'file' | 'directory'
}

/** 一个 `@` token（`prefix` 含 `@` 与可能的开头引号；`query` 是光标前那段）。 */
export interface RefToken {
  prefix: string
  query: string
  quoted: boolean
}

/** 光标所在行（多行输入里 `@` 只认当前行；旧页 `slice(0, caret).split(NL).pop()`）。 */
export function lineBeforeCaret(value: string, caret: number): string {
  const head = value.slice(0, Math.max(0, Math.min(caret, value.length)))
  return head.split('\n').pop() ?? ''
}

/** 光标处是一个 `@` token 吗（是则给出 token，否则 undefined）。 */
export function refTokenAt(value: string, caret: number): RefToken | undefined {
  const line = lineBeforeCaret(value, caret)
  const token = activeAtToken(line, line.length) as RefToken | undefined
  return token ?? undefined
}

/**
 * 服务端 `/refs` 回包 → 候选表。
 *
 * 真实回包是 `{candidates, truncated}`（`packages/server/src/refs.ts:125-188`），
 * 而 `store.searchRefs` 目前读的是 `refs`/`hits`（两份都对不上就都是空）——这里三种键都认，
 * 但**只认数组**：形状不对宁可空列表，也不制造假候选。
 * 类型同时接受 `directory`/`dir`（`RefHit` 的投影写的是 `dir`，服务端给的是 `directory`）。
 */
export function mapRefCandidates(payload: unknown): RefCandidate[] {
  if (typeof payload !== 'object' || payload === null) return []
  const box = payload as { candidates?: unknown; refs?: unknown; hits?: unknown }
  const raw = Array.isArray(box.candidates) ? box.candidates : Array.isArray(box.refs) ? box.refs : Array.isArray(box.hits) ? box.hits : []
  const out: RefCandidate[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue // 坏条目跳过（不读 null 上的字段）
    const item = entry as { path?: unknown; kind?: unknown }
    if (typeof item.path !== 'string' || item.path === '') continue
    out.push({ path: item.path, kind: item.kind === 'directory' || item.kind === 'dir' ? 'directory' : 'file' })
  }
  return out
}

/** ↑↓ 在候选间循环（长度 0 或非正长度都回到 -1，菜单不会假装有选中项）。 */
export function cycleIndex(index: number, delta: number, length: number): number {
  if (length <= 0) return -1
  if (index < 0) return delta >= 0 ? 0 : length - 1
  return (((index + delta) % length) + length) % length
}

export interface InsertResult {
  value: string
  caret: number
}

/**
 * 选中候选 → 新的输入值与光标位置：把光标前的 `token.prefix` 换成 `formatMention` 的结果。
 * 语法表示不了 ⇒ undefined（调用方据此收起弹层，不插入）。
 */
export function insertMention(
  value: string,
  caret: number,
  token: RefToken,
  candidate: RefCandidate,
): InsertResult | undefined {
  const text = formatMention(candidate, token.quoted) as string | undefined
  if (text === undefined) return undefined
  const pos = Math.max(0, Math.min(caret, value.length))
  const start = Math.max(0, pos - token.prefix.length)
  return {
    value: value.slice(0, start) + text + value.slice(pos),
    caret: start + text.length,
  }
}
