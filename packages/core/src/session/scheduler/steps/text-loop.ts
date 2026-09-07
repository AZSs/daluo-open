/**
 * textLoop 检测纯函数（spec/scheduler.md 决策 4）。
 * 读 fold 态里最近的 assistant 文本段，判连续重复——不靠真 LLM。
 * 归一化后比较：去首尾空白、折叠内部空白，避免「只差标点/空格」的假循环漏报。
 */
import type { SessionMessage } from '../../fold.ts'

/** 一次 assistant 文本输出（从 fold 态提取的轻量视图）。 */
export interface FoldedTextRun {
  /** assistant 文本内容。 */
  text: string
  /** 该次输出的步号（仅用于稳定去重/追踪，不参与比较）。 */
  step: number
}

function normalize(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

/**
 * 检测最近 `triggerCount` 条 assistant 文本是否连续重复。
 * 只取尾部连续相同的窗口：若最近 N 条全等则命中，否则未命中。
 * triggerCount 须 >= 2（1 无循环语义：任意单条恒自等）；runs 不足则未命中。
 */
export function detectTextLoop(runs: readonly FoldedTextRun[], triggerCount: number): boolean {
  if (triggerCount < 2) return false
  if (runs.length < triggerCount) return false
  const tail = runs.slice(-triggerCount)
  const first = normalize(tail[0]!.text)
  return tail.every((r) => normalize(r.text) === first)
}

/**
 * 从 fold 态的 assistant 消息提取 text 段。
 * 供 detect-text-loop step 读 EventLog.state.messages 真实消息用。
 */
export function extractTextRuns(messages: readonly SessionMessage[]): FoldedTextRun[] {
  const runs: FoldedTextRun[] = []
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    const text = message.content
      .filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('')
    if (text.trim() !== '') runs.push({ text, step: runs.length + 1 })
  }
  return runs
}
