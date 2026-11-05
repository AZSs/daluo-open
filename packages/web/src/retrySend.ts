/**
 * 模块 20：失败重试的**去向判定**（纯函数）。
 *
 * 重试可能遇到两种现场：
 * - 失败发生在 `message/user` 落盘之前 ⇒ 直接重发同一 payload（`resend`）；
 * - 失败发生在 user 消息已落、回答没落之后 ⇒ 直接重发会得到同一问题两条 user 消息，
 *   必须改走「重答」（从这条问题之前分叉 + 重发，`reanswer`）。
 *
 * 判据只认**最后一条真实用户消息**（`source !== 'context'`、非空）且它后面**没有任何回答**。
 */
import type { ThreadTurnData } from './api.ts'

export type 重试去向 = 'reanswer' | 'resend'

export function 重试去向(turns: readonly ThreadTurnData[], text: string): 重试去向 {
  const 目标 = text.trim()
  if (目标 === '') return 'resend'
  const lastUser = [...turns].reverse().find((turn) => turn.role === 'user' && turn.source !== 'context' && turn.text.trim() !== '')
  if (lastUser === undefined || lastUser.text.trim() !== 目标) return 'resend'
  const index = turns.lastIndexOf(lastUser)
  const 后面有回答 = turns.slice(index + 1).some((turn) => turn.role === 'assistant')
  return 后面有回答 ? 'resend' : 'reanswer'
}

/** 分叉锚点：`seq` 之前最近一条事件的 seq（没有更早的就从 session/created=1 起）。 */
export function 分叉锚在之前(turns: readonly { readonly seq: number }[], seq: number): number {
  const before = turns.filter((turn) => turn.seq < seq).map((turn) => turn.seq)
  return before.length === 0 ? 1 : Math.max(...before)
}
