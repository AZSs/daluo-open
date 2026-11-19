/**
 * **沉淀前的成本闸**（`P1-f`，spec/a4-memory.md 演进「沉淀成本」）。
 *
 * 缺陷对象：自动提取是**每个 run 一次旁路 LLM 调用**，而绝大多数 run 里没有任何「值得学」的证据——
 * 闲聊、按部就班的实现、只读探索，提取器只能回 `[]`。这一次调用既花钱、又要把整段会话发出去，
 * 却几乎不产出记忆（真日志实测：74 次提取里大量空数组）。若存的做法是**先判有没有学习证据**，
 * 没有就连 LLM 都不发。
 *
 * 本仓的「学习证据」按会话事件**确定性**判（不请模型，避免为省钱再加一次调用）：
 * - **纠错/偏好线索**（`correction`）：用户这轮说了「不要/以后/记住/应该…」这类话——最值得学的来源；
 * - **验证结果**（`verification`）：本轮有 `verify/verdict`（verified/falsified 都算——结论本身可学）；
 * - **工具失败**（`tool-failure`）：本轮有失败的 tool result（`{error}` 或 `exitSemantics.code ≠ 0`）——
 *   失败原因与修法正是经验。
 *
 * **方向**：这是**成本优化**，不是安全门——判宽了只是回到「每个 run 一次调用」的旧成本，判窄了才丢学习机会。
 * 所以线索表取宽（宁可多跑一次），并把命中理由写进 `memory/extract.gate.detail` 供事后调参。
 *
 * **边界**：只看「本轮事件」（`log` 是本次 run 的日志，续跑时含历史——线索可能来自历史轮次，
 * 那是可接受的放宽）；助手自己的话不算证据（与「用户依据」闸同一条纪律）。
 */
/** 每进程最多做几次自动沉淀分析（对齐若存 6 次）。**上限不是安全门，是成本可预测性**。 */
export const DEFAULT_MAX_ANALYSES_PER_PROCESS = 6

/** 纠错/偏好线索（宽口径：中文为主 + 少量英文；命中即算有学习证据）。 */
export const CORRECTION_CUES: readonly string[] = [
  '记住', '记下', '记一下', '记录下来', '以后', '今后', '下次', '不要', '别再', '别用', '不准', '不能',
  '应该', '改为', '改成', '错了', '不对', '不正确', '注意', '务必', '必须', '一律', '约定',
  '规则', '偏好', '习惯', '纠正',
  // 英文（大小写不敏感）
  'remember', 'always', 'never', "don't", 'do not', 'instead', 'must', 'should',
]

export type LearningSignalKind = 'correction' | 'verification' | 'tool-failure'

/** 一条「值得学」的证据（`detail` 会原样进 `memory/extract.gate.detail`，可复盘为何允许这次调用）。 */
export interface LearningSignal {
  kind: LearningSignalKind
  detail: string
}

/** 消息正文 → 纯文本（user 的 content 可能是串或分片）。 */
function 文本(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((p) => (p !== null && typeof p === 'object' && (p as { type?: string }).type === 'text' ? String((p as { text?: unknown }).text ?? '') : ''))
      .join('')
  }
  return ''
}

/** 一个会话事件的**最小结构面**（不 import 事件契约：本模块只读不写，判据可直接喂形状）。 */
export interface LearningEventShape {
  type: string
  output?: unknown
  exitSemantics?: { code?: number }
}

/**
 * 判本轮有没有学习证据。顺序固定（correction → verification → tool-failure）：
 * 多条同时成立时给「来源最强」的那条，保证同输入同结论（判据可重放）。
 */
export function detectLearningSignal(input: {
  /** 结构面：只要 role/content/source（`SessionMessage` 可直接传；判据也能喂构造形状）。 */
  messages: readonly { role: string; content: unknown; source?: string }[]
  events: readonly LearningEventShape[]
}): LearningSignal | undefined {
  // ① 用户纠错/偏好线索（排除动态上下文块：那是系统注入的，不是用户说的）
  for (const m of input.messages) {
    if (m.role !== 'user') continue
    if ((m as { source?: string }).source === 'context') continue
    const 正文 = 文本(m.content)
    if (正文.trim() === '') continue
    const 小写 = 正文.toLowerCase()
    const 命中 = CORRECTION_CUES.find((cue) => (cue.length > 2 && /^[a-z]/.test(cue) ? 小写.includes(cue) : 正文.includes(cue)))
    if (命中 !== undefined) return { kind: 'correction', detail: `用户出现纠错/偏好线索「${命中}」` }
  }
  // ② 验证结果（verified / falsified / inconclusive 都算：结论本身就是可学的证据）
  if (input.events.some((e) => e.type === 'verify/verdict')) {
    return { kind: 'verification', detail: '本轮有验证结论（verify/verdict）' }
  }
  // ③ 工具失败（`{error}` 或退出码非 0）
  for (const e of input.events) {
    if (e.type !== 'tool/result') continue
    const 失败 = (e.output !== null && typeof e.output === 'object' && 'error' in (e.output as Record<string, unknown>))
      || (e.exitSemantics?.code !== undefined && e.exitSemantics.code !== 0)
    if (失败) return { kind: 'tool-failure', detail: '本轮有工具失败结果（失败原因/修法是可学的经验）' }
  }
  return undefined
}
