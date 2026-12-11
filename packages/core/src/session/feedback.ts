import { appendEventLocked } from './event-log.ts'
/**
 * 消息/会话反馈（spec/message-feedback.md）：批阅结论落进会话真相，唯一校验源（CLI/端点都是薄壳）。
 *
 * 对应 dsh 那句：「Recording appends one **authoritative log-only event** and **does not start model work**」
 * （`feedback/command-feedback/src/index.ts:4-7`）。这里的「不启动模型工作」由**元数据事件**保证：
 * 不进 `messages`，fold 只投影状态，`buildMessages` 看不见。
 *
 * 两层校验（同 inbox/ask）：这里**落盘前**按 fold 态拒；fold 层的拒应用 + `feedback.failures`
 * 防的是绕过本模块的写入。
 */
import { randomBytes } from 'node:crypto'

import { LifecycleUserError, requireSessionId } from './lifecycle.ts'
import type { EventLog } from './event-log.ts'
import type { FeedbackEntry } from './fold.ts'

export interface RecordFeedbackInput {
  /** `message` = 针对某一条消息（要 `messageSeq` + `rating`）；`session` = 针对整会话（要 note 或 category）。 */
  kind: 'message' | 'session'
  rating?: 'positive' | 'negative'
  /** 指向 `message/user|assistant` 的 seq。 */
  messageSeq?: number
  category?: string
  note?: string
  /** 调用方可给（幂等重放/测试）；缺省随机。 */
  id?: string
}

/** 当前反馈（只读；直接读 fold 态——单一真相，不另存一份）。 */
export function feedbackEntries(log: EventLog): readonly FeedbackEntry[] {
  return log.state.feedback.entries
}

/** 空白按**未提供**处理（dsh 原文：blank text is recorded as **absent**）。 */
function orAbsent(text: string | undefined): string | undefined {
  const trimmed = (text ?? '').trim()
  return trimmed === '' ? undefined : trimmed
}

/** 记一条反馈（返回 id）。不合规即抛——不留「落盘了却没生效」的事件。 */
export async function recordFeedback(log: EventLog, input: RecordFeedbackInput): Promise<string> {
  const note = orAbsent(input.note)
  const category = orAbsent(input.category)
  if (input.kind === 'message') {
    if (!Number.isInteger(input.messageSeq) || (input.messageSeq ?? 0) < 1) {
      throw new LifecycleUserError('recordFeedback: kind=message 需要 messageSeq（正整数，指向那条消息的 seq）')
    }
    if (input.rating === undefined) {
      throw new LifecycleUserError('recordFeedback: kind=message 需要 rating（positive / negative）')
    }
  } else if (note === undefined && category === undefined) {
    // dsh 允许两者都空也记一条（其命令本身即意图）；我们要求其一 —— 理由见 spec 决策 1（不假装对齐）
    throw new LifecycleUserError('recordFeedback: kind=session 需要 note 或 category 之一（空反馈不携带信息）')
  }
  const id = input.id ?? `fb-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
  if (log.state.feedback.entries.some((entry) => entry.id === id)) {
    throw new LifecycleUserError(`recordFeedback: 反馈 id 已存在：${id}`)
  }
  await appendEventLocked(log, {
    sessionId: requireSessionId(log, 'recordFeedback'),
    ts: new Date().toISOString(),
    type: 'feedback/recorded',
    id,
    kind: input.kind,
    ...(input.rating !== undefined ? { rating: input.rating } : {}),
    ...(input.messageSeq !== undefined ? { messageSeq: input.messageSeq } : {}),
    ...(category !== undefined ? { category } : {}),
    ...(note !== undefined ? { note } : {}),
  })
  return id
}

/** 撤回一条反馈（**只标记不再计入，不删历史**——dsh 同语义）。 */
export async function retractFeedback(log: EventLog, id: string): Promise<void> {
  if (!log.state.feedback.entries.some((entry) => entry.id === id)) {
    throw new LifecycleUserError(`retractFeedback: 反馈 ${id} 不在列表里（未知 / 已撤回）`)
  }
  await appendEventLocked(log, {
    sessionId: requireSessionId(log, 'retractFeedback'),
    ts: new Date().toISOString(),
    type: 'feedback/retracted',
    id,
  })
}
