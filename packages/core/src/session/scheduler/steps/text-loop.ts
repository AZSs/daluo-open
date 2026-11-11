/**
 * textLoop 检测纯函数（spec/scheduler.md 决策 4 + 演进节）。
 * 读 fold 态里最近的 assistant 文本段，判连续重复——不靠真 LLM。
 * 归一化后比较：去首尾空白、折叠内部空白，避免「只差标点/空格」的假循环漏报。
 *
 * **回合边界（2026-09-14 接主链时补）**：只比较**当前用户回合内**的文本段
 * （见 `extractTextRuns`）——跨回合的逐字相同回答是合法的（用户把同一件事问两遍，
 * 答复当然一样），不该被判成循环。
 */
import type { SessionMessage } from '../../fold.ts'

/** 一次 assistant 文本输出（从 fold 态提取的轻量视图）。 */
export interface FoldedTextRun {
  /** assistant 文本内容。 */
  text: string
  /** 该次输出的步号（仅用于稳定去重/追踪，不参与比较）。 */
  step: number
}

// harness 注入的纠正消息前缀（它不开新回合）——**单一来源在 session/trajectory.ts**（同值常量曾有三处）。
import { CORRECTION_PREFIX } from '../../trajectory.ts'

function normalize(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

/**
 * 检测最近 `triggerCount` 条 assistant 文本是否连续重复。
 * 只取尾部连续相同的窗口：若最近 N 条全等则命中，否则未命中。
 * triggerCount 须 >= 2（1 无循环语义：任意单条恒自等）；runs 不足则未命中。
 *
 * 传入的 runs 应已限定在**当前用户回合内**（`extractTextRuns` 负责切）——
 * 否则「用户把同一问题问两遍 → 同一段答复」会被误判成循环。
 */
export function detectTextLoop(runs: readonly FoldedTextRun[], triggerCount: number): boolean {
  if (triggerCount < 2) return false
  if (runs.length < triggerCount) return false
  const tail = runs.slice(-triggerCount)
  const first = normalize(tail[0]!.text)
  return tail.every((r) => normalize(r.text) === first)
}

/**
 * 从 fold 态的 assistant 消息提取 **当前用户回合** 的 text 段。
 * 供 detect-text-loop step 读 EventLog.state.messages 真实消息用。
 *
 * **回合起点 = 最近一条真实 user 消息之后**：`[system 纠正]` 是 harness 在同一回合内继续
 * （它正是用来打破循环的），不算用户开新回合——否则「用户提问 → 纠正 → 纠正」这条链上每段
 * 各成一回合，textLoop 永远看不到连续重复，恰好漏掉它要管的那一种。
 * 反过来，真正的用户消息是**重复许可**：同一问题问两遍、逐字同样的答复是合法的。
 *
 * **动态上下文块（`source === 'context'`）不算用户消息**（2026-11-11，与 `auto-recall-query.ts`
 * 同一根因）：`fold` 把 `context/injected` 也投影成 `role: 'user'` 的字符串消息。自动召回在某一轮
 * 的**中间**注入一条记忆时，块就夹在 assistant 段之间；把它当成「用户开了新回合」，回合窗口就被
 * 截到块之后 —— 块之前那几段重复看不见了，`triggerCount` 越大越不可能命中。也就是说：
 * **召回越活跃，循环检测越哑**，而且哑得毫无声息。
 */
export function extractTextRuns(messages: readonly SessionMessage[]): FoldedTextRun[] {
  let turnStart = 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!
    if (message.role !== 'user') continue
    if (message.source === 'context') continue // 系统注入的块，不是人说的话
    if (!message.content.startsWith(CORRECTION_PREFIX)) {
      turnStart = i + 1
      break
    }
  }
  const runs: FoldedTextRun[] = []
  for (const message of messages.slice(turnStart)) {
    if (message.role !== 'assistant') continue
    const text = message.content
      .filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('')
    if (text.trim() !== '') runs.push({ text, step: runs.length + 1 })
  }
  return runs
}
