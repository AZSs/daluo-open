/**
 * 把消息流切成「视觉块」：**连续的多条助手消息属于同一轮**，合并成一个块。
 *
 * 为什么需要：一轮请求里助手会产出多条消息（思考 → 工具调用 → 再思考 → 再工具 → 最终回复），
 * 投影给的是逐条 turn；如果每条都画一个「大罗」气泡，用户会看到一串重复的头像/名字/时间，
 * 还会误以为它们是不同的回复（2026-11-04 用户反馈：「他们这不属于同一批调用吗」）。
 * 用户消息**不合并**（连发两条就是两条，各自是独立输入）。
 */
export interface 用户块<T> {
  readonly kind: 'user'
  readonly turn: T
}

export interface 助手块<T> {
  readonly kind: 'assistant'
  /** 同一轮的助手消息，按时间顺序。 */
  readonly parts: readonly T[]
}

export type 回合块<T> = 用户块<T> | 助手块<T>

export function 分块<T extends { readonly role: 'user' | 'assistant' }>(turns: readonly T[]): readonly 回合块<T>[] {
  const blocks: 回合块<T>[] = []
  for (const turn of turns) {
    if (turn.role === 'user') {
      blocks.push({ kind: 'user', turn })
      continue
    }
    const 上一块 = blocks.at(-1)
    if (上一块 !== undefined && 上一块.kind === 'assistant') {
      blocks[blocks.length - 1] = { kind: 'assistant', parts: [...上一块.parts, turn] }
      continue
    }
    blocks.push({ kind: 'assistant', parts: [turn] })
  }
  return blocks
}
