/**
 * 附件（旧 `page.js:3386-3422` 的 `uploadFile` 上半 + 7579-7590 的拖拽接线）的纯逻辑：
 * 上传前的**本地体检**，以及上传成功后把服务端落盘路径插成 `@` 提及。
 *
 * 三条如实（旧页注释原话）：
 * ① 超上限时给另一条路（大文件直接放进工作区再 @ 引用），不只说「失败了」；
 * ② 非文本**明说模型拿不到内容**（那条 note 由服务端回执带，见 `Composer` 的拼接）；
 * ③ 失败按服务端 code/措辞显示，不吞（错误文案在 `store.uploadFile`）。
 */
import { formatMention } from '../core/ref.ts'

/** 上传大小上限：与请求体上限同源（1MB），不另开特例。 */
export const MAX_ATTACHMENT_BYTES = 1_048_576

export type AttachmentCheck =
  | { ok: true }
  | { ok: false; reason: 'empty' | 'too-large'; message: string }

/** 上传前的本地体检：空文件跳过、超上限指路（两条文案逐字照旧页）。 */
export function checkAttachment(file: { name: string; size: number }): AttachmentCheck {
  if (file.size === 0) return { ok: false, reason: 'empty', message: `附件：${file.name} 是空文件，跳过` }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      reason: 'too-large',
      message:
        `附件：${file.name} 超过 1MB 上限（与请求体上限同源，不另开特例）——` +
        '大文件请直接放进工作区，再用 @ 引用它（本机 cp 一次，没有中间层）',
    }
  }
  return { ok: true }
}

export interface PathInsertion {
  value: string
  caret: number
  text: string
}

/**
 * 把落盘路径插到光标处（旧页 `insertAtCaret`）：前面不是空白就补一个空格、后面补一个空格，
 * 光标落在插入文本之后。
 *
 * 与旧页的唯一差别（有意）：旧页直接拼 `'@' + path`；文件名带空格时那个提及**读不回来**
 * （`activeAtToken` 遇空白就结束）。这里走 `formatMention`（必要时加引号），
 * 与 `core/ref.ts` 自己的契约「不写读不回的提及」一致。
 */
export function insertUploadPath(value: string, caret: number, path: string): PathInsertion | undefined {
  const text = formatMention({ path, kind: 'file' }, false) as string | undefined
  if (text === undefined) return undefined
  const pos = Math.max(0, Math.min(caret, value.length))
  const previous = pos > 0 ? value.charAt(pos - 1) : ''
  const need = previous !== '' && previous !== ' ' && previous !== '\n' ? ' ' : ''
  const inserted = `${need}${text} `
  return {
    value: value.slice(0, pos) + inserted + value.slice(pos),
    caret: pos + inserted.length,
    text,
  }
}

/** 上传成功后的回执文案（旧页同一句；非文本再补服务端的 note）。 */
export function uploadNote(receipt: { path: string; bytes: number; textLike?: boolean; note?: string }): string {
  const base = `已落盘 ${receipt.path}（${receipt.bytes} 字节）并插入提及`
  if (receipt.textLike === true) return base
  return `${base}——**非文本**：${receipt.note ?? '模型拿不到内容'}`
}
