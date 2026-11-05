/**
 * `/goal` 指令的解析（模块 18）：输入卡发送时**先在客户端拦截**，不把命令当聊天发给模型。
 *
 * 规则（与 `spec/goal-ops.md` / 原型一致）：
 * - 恰好 `/goal`（可带空白）⇒ 只回用法，**不写事件**（不记空目标）；
 * - `/goal <目标…>` ⇒ `POST /goal { op:'set', objective }`，objective 就是用户输入的那句话
 *   （没有 criteria——用户 2026-11-05 裁定「以用户提示词为准」）；
 * - 其他以 `/goal` 开头但形状不对的（例如 `/goals`）**不算命令**，照常当聊天发出去。
 */
export interface GoalCommand {
  readonly kind: 'set' | 'usage'
  readonly objective?: string
}

export function 解析目标命令(text: string): GoalCommand | null {
  const matched = /^\/goal(?:\s+([\s\S]*))?$/u.exec(text.trim())
  if (matched === null) return null
  const objective = (matched[1] ?? '').trim()
  if (objective === '') return { kind: 'usage' }
  return { kind: 'set', objective }
}
