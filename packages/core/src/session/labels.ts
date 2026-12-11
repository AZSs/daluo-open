import { appendEventLocked } from './event-log.ts'
/**
 * 会话**标签**：读与写（R25 决策；spec/session-events.md）。
 *
 * 标签是"这条会话 / 这次 run 关联哪个业务实体"这类**关联标识**。它写在日志里（`session/labels` 事件，
 * 走既有的唯一真相那条路），但**不参与派生**：
 * - `fold` 对它显式 no-op（`fold.ts` 的 `case 'session/labels'`）——所以标签**进不了决策链**；
 * - 读它走这里这条**独立投影** `labelsOf(events)`，与 fold 无关。
 *
 * 为什么不让它进 fold：折叠态会流进 policy / 提示词 / 压缩的判定。领域事实一旦混进去，
 * 基座就在替产品做业务判断了——那是 R19 划的边界（业务库不得被 fold·决策链读）。
 * 对称地，标签也不许驱动 fold：两个只在标签上不同的日志，fold 出来的态必须逐字相同（判据钉着）。
 */
import type { SessionEvent as SessionEventType } from './event/schema.ts'
import { MAX_LABELS, MAX_LABEL_KEY_CHARS, MAX_LABEL_VALUE_CHARS } from './event/schema.ts'
import type { EventLog } from './event-log.ts'
import { requireSessionId } from './lifecycle.ts'

/** 标签字典（键值与事件里的那份同形）。 */
export type SessionLabelMap = Readonly<Record<string, string>>

/**
 * **独立投影**：从事件序列里取标签（**最后一条 `session/labels` 说了算**，与 `session/archived`
 * 那条 upsert 先例同语义）。没有标签事件 ⇒ 空对象。
 *
 * 为什么不做成 fold 的一部分：见文件头。这条投影**只读事件、不写任何状态**，可以安全地在任何
 * 装配方随时调用（会话列表、run 注册表、产品自己的面板）。
 */
export function labelsOf(events: readonly SessionEventType[]): SessionLabelMap {
  let 当前: SessionLabelMap = {}
  for (const e of events) {
    if (e.type === 'session/labels') 当前 = e.labels
  }
  return 当前
}

/** 标签形状不合法（附录：与 schema 里那三个上限同一份口径，调用方拿到的是可读的原话）。 */
export class SessionLabelError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionLabelError'
  }
}

/** 写前校验：**与 schema 同口径**（提前给出人话，而不是让 append 抛一句 zod issue）。 */
export function assertLabelsOk(labels: SessionLabelMap): void {
  const 条 = Object.keys(labels)
  if (条.length > MAX_LABELS) throw new SessionLabelError(`标签最多 ${MAX_LABELS} 条（收到 ${条.length} 条）`)
  for (const [k, v] of Object.entries(labels)) {
    if (k === '') throw new SessionLabelError('标签键不得为空字符串')
    if (k.length > MAX_LABEL_KEY_CHARS) throw new SessionLabelError(`标签键过长（${k.length} > ${MAX_LABEL_KEY_CHARS}）：${k.slice(0, 20)}…`)
    if (v.length > MAX_LABEL_VALUE_CHARS) throw new SessionLabelError(`标签值过长（${v.length} > ${MAX_LABEL_VALUE_CHARS}）：${k}`)
  }
}

/** 写标签（整体替换；`{}` = 清空）。形状归 `EventLog.append` 的 schema 校验兜底，这里只提前给人话。 */
export async function setLabels(log: EventLog, labels: SessionLabelMap): Promise<void> {
  assertLabelsOk(labels)
  await appendEventLocked(log, {
    // 身份与 seq 走 lifecycle 的同款取法（空会话没有身份 ⇒ fail loud）
    sessionId: requireSessionId(log, 'setLabels'),
    ts: new Date().toISOString(),
    type: 'session/labels',
    labels: { ...labels },
  })
}
