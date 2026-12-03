/**
 * **跨 harness 的工具名别名**（`T-05` 大小写归一的第二层）。
 *
 * 为什么需要：模型带着别的 harness 的先验写工具名。纯大小写差异（`Read`/`read`、`Bash`/`bash`）
 * 由 `ToolRegistry.resolveName` 的**唯一不敏感匹配**兜住；这里只收**词形也不同**的那批
 * （`TodoWrite` → `todo_write`、`Task` → `subagent`）。与规范名完全相同的键**不收**（那是第 4 层的事）。
 *
 * 键一律**小写**（查表时 `raw.toLowerCase()`），所以同一张表同时覆盖 `WebFetch`/`webfetch`/
 * `web_fetch` 三种写法。值必须是 `names.ts` 里真实存在的规范名。
 *
 * 三条纪律：
 * 1. **只在注册表里真有目标工具时生效**（`resolveName` 会再 `get` 一次）——别名表不制造工具。
 * 2. **不做模糊匹配**：没有编辑距离、没有前缀猜测。猜错会静默执行另一把工具，比报错糟。
 * 3. **歧义不猜**：同层同时注册了 `read` 与 `Read` 时，大小写不敏感那层直接放弃（见 `resolveName`）。
 */
import {
  ASK_USER_QUESTION,
  ENTER_PLAN_MODE,
  EXIT_PLAN_MODE,
  SUBAGENT,
  TASK_STOP,
  TODO_WRITE,
  WEB_FETCH,
  WEB_SEARCH,
  规范工具名,
} from './tools/names.ts'

/** 外名（小写）→ 本仓规范名。 */
export const TOOL_ALIASES: Readonly<Record<string, string>> = {
  // ── Claude Code ────────────────────────────────────────────────
  task: SUBAGENT, // `Task`（派子代理）
  agent: SUBAGENT, // `Agent`（cc 现行名）
  todowrite: TODO_WRITE,
  webfetch: WEB_FETCH,
  websearch: WEB_SEARCH,
  askuserquestion: ASK_USER_QUESTION,
  enterplanmode: ENTER_PLAN_MODE,
  exitplanmode: EXIT_PLAN_MODE,
  taskstop: TASK_STOP,
  killshell: TASK_STOP, // cc 的旧别名
  // **不映射 `SendMessage`**：本仓同时可能有团队工具 `send_message`（语义是「给队友发消息」），
  // 映射到 `subagent_send` 会在两者共存时静默派错工具——宁可按未知名报错。
}

/**
 * 在一份**可见名清单**上做归一（与 `ToolRegistry.resolveName` 同一套规则）。
 *
 * 给没有注册表的地方用：`subagent({tools})` 这类「模型给一组名字」的过滤。
 * 找不到返回 `undefined`——调用方按「这个名字不在清单里」处理，**不要**拿原名硬塞。
 */
export function resolveToolName(raw: string, names: readonly string[]): string | undefined {
  if (raw === '') return undefined
  if (names.includes(raw)) return raw
  const 旧名 = 规范工具名(raw)
  if (旧名 !== raw && names.includes(旧名)) return 旧名
  // **大小写变体优先于别名**：`Task` 在真有 `task` 工具时该指 `task`（名字字面如此），
  // 不能因为别名表里有 `task`→`subagent` 就把它抢走——那是「猜错另一把真实工具」。
  const 小写 = raw.toLowerCase()
  const 命中 = names.filter((n) => n.toLowerCase() === 小写)
  if (命中.length > 1) return undefined // 歧义：不猜（也不再用别名兜底）
  if (命中.length === 1) return 命中[0]
  const 别名 = TOOL_ALIASES[小写]
  if (别名 !== undefined && names.includes(别名)) return 别名
  return undefined
}
