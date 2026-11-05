/**
 * `@` 引用的纯函数（模块 15）：呈现形态、发送时并回正文、用户气泡里的高亮切分。
 *
 * 口径来自服务端 `spec/file-reference.md`：`@path` 是**留在提示词里的提及**，不是「把文件内容附进消息」——
 * 候选只做补全、模型自己去 read。所以这里没有新的会话事件，真相仍然只是那条 `message/user` 的文本。
 */

export interface MentionRef {
  readonly path: string
  readonly kind: 'file' | 'directory'
}

/**
 * 菜单与芯片上的形态：目录补尾斜杠。
 * 服务端候选是**裸路径**（`packages/web`），尾斜杠是「呈现与插入」的事（`refs.ts` 注释里写明的分工）。
 */
export function refLabel(ref: MentionRef): string {
  return ref.kind === 'directory' ? `${ref.path}/` : ref.path
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 正文里是否已经出现这条提及（按完整 token 判，别把 `@src/a.ts` 当成已包含 `@src/a.tsx`）。 */
function 已有提及(body: string, label: string): boolean {
  return new RegExp(`(^|\\s)@${escapeRegExp(label)}(?=\\s|$)`).test(body)
}

/**
 * 发送时的正文：用户打的字 + 引用行（`@path` 空格分隔，另起一段）。
 * - 只发引用、没打字：正文就是那行提及（`canSend` 允许这种发送）。
 * - 正文里已经手打过同一条提及：不重复追加（避免一条消息里出现两遍）。
 */
export function composePrompt(text: string, refs: readonly MentionRef[]): string {
  const body = text.trim()
  const seen = new Set<string>()
  const missing = refs.filter((ref) => {
    const label = refLabel(ref)
    if (seen.has(label) || 已有提及(body, label)) return false
    seen.add(label)
    return true
  })
  const mentions = missing.map((ref) => `@${refLabel(ref)}`).join(' ')
  if (mentions === '') return body
  return body === '' ? mentions : `${body}\n\n${mentions}`
}

export type MentionSegment =
  | { readonly text: string; readonly mention: false }
  | { readonly text: string; readonly mention: true }

/**
 * 用户气泡里的高亮切分：`@` + 一段非空白字符算提及。
 * 引用路径不含空格（服务端候选来自工作区路径），沿空白切即可；不猜「哪些才是路径」。
 */
export function splitMentions(text: string): readonly MentionSegment[] {
  const segments: MentionSegment[] = []
  const pattern = /(@[^\s@]+)/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index
    if (index > last) segments.push({ text: text.slice(last, index), mention: false })
    segments.push({ text: match[0], mention: true })
    last = index + match[0].length
  }
  if (last < text.length) segments.push({ text: text.slice(last), mention: false })
  return segments
}
