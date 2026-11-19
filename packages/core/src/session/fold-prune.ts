/**
 * `compaction/prune` 的投影应用（`P0-4`）——从 `fold.ts` 拆出（源码预算：fold 顶在红线附近，
 * 这块是纯函数且只依赖类型，拆出去不改变重放语义）。
 *
 * 语义：裁剪是**投影层**的有损视图，`tool/result` 原文不动；把裁剪参数挂到 `toolCalls` 上，
 * 由 `to-llm` 渲染时应用。id 找不到 ⇒ fail loud（事件写错了，不能静默吞）。
 */
import type { FoldedSession } from './fold.ts'

export function 应用裁剪(
  state: FoldedSession,
  items: readonly { toolCallId: string; headChars: number; tailChars: number; originalChars: number }[],
): FoldedSession {
  for (const item of items) {
    const target = state.toolCalls.get(item.toolCallId)
    if (target === undefined) {
      throw new Error(`fold: compaction/prune 找不到对应 tool-call '${item.toolCallId}'（裁剪只能指向当前存活的调用）`)
    }
    target.clipped = { headChars: item.headChars, tailChars: item.tailChars, originalChars: item.originalChars }
  }
  return state
}
