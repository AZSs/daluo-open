/**
 * 空会话投影（从 `fold.ts` 拆出：那边 800 行红线，issue #67 加 `toolFailures` 后 811）。
 *
 * **单一来源不变**：`fold.ts` 以 `export { emptySession } from './fold-empty.ts'` 转出，
 * 既有导入面（`@daluo/core/internal` 的 `export *`）一个字不改。
 * 只 type-only 依赖 `FoldedSession`（编译期擦除）⇒ 与 `fold.ts` 不构成运行时循环。
 */
import type { FoldedSession } from './fold.ts'

export function emptySession(): FoldedSession {
  return {
    messages: [],
    activatedToolGroups: [],
    toolCalls: new Map(),
    toolFailures: [],
    todos: [],
    planMode: false,
    archived: false,
    inbox: { pending: [], failures: [] },
    asks: { pending: [], failures: [] },
    feedback: { entries: [], failures: [] },
    team: { members: [], messages: [], tasks: [], results: [], delivered: new Set(), failures: [] },
  }
}
