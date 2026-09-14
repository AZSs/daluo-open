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
  | { ok: true; text: string; count: number }
  | { ok: false; message: string }

/**
 * 顺序应用多处精确替换（同一内容多次替换）。任一 op 失败 → 整体失败（返回 message，不返回半成品 text）。
 * 语义与 edit 单点替换一致：old==new 拒、0 次 not found、>1 次非 replace_all ambiguous。
 */
export function applyEdits(content: string, edits: readonly EditOp[]): EditResult {
  let text = content
  let totalCount = 0
  for (const op of edits) {
    if (op.old_string === op.new_string) {
      return { ok: false, message: 'old_string 与 new_string 相同（无改动），检查是否忘了改 new_string' }
    }
    const count = text.split(op.old_string).length - 1
    if (count === 0) {
      return { ok: false, message: `old_string not found（文件可能已变，先 ${READ_FILE}）` }
    }
    if (count > 1 && !op.replace_all) {
      return { ok: false, message: `old_string 出现 ${count} 次（ambiguous）——用 replace_all 或加更多上下文` }
    }
    text = op.replace_all ? text.split(op.old_string).join(op.new_string) : text.replace(op.old_string, op.new_string)
    totalCount += op.replace_all ? count : 1
  }
  return { ok: true, text, count: totalCount }
}
