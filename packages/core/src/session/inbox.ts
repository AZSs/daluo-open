/**
 * 输入队列 core 助手（spec/input-queue.md 决策 3）：队列是**日志里的事实**，这里是唯一的写入与校验入口。
 *
 * CLI/宿主只是薄壳（解析 + 可读报错 + exit code）；校验全在这——与 `lifecycle.ts`（rename/fork/archive）
 * 同一分工。**两层校验**（同 `spec/workspace.md` 决策 4）：这里在**落盘前**按 fold 态判（不合法即抛，
 * 不留「落盘了却没生效」的事件）；fold 层的拒应用 + `inbox.failures` 仍保留，防的是**绕过本模块**的写入
 * （手写日志 / 别的进程 / 类型断言）。
 *
 * 队列是持久的：**进程停掉也不丢**（事件在 JSONL 里），下次 `--resume` 继续消费。
 */
import { randomBytes } from 'node:crypto'

import { LifecycleUserError, nextSeq, requireSessionId } from './lifecycle.ts'
import type { EventLog } from './event-log.ts'
import type { InboxItem } from './fold.ts'

/** 待发项的去向：`steering` 下一轮 request 就带上；`queued` 这一轮跑完当下一回合的输入。 */
export type InboxPlacement = 'queued' | 'steering'

/**
 * 运行中续写消息（`messageInbox` 的返回值）：`inboxId` 是**投递回执**——
 * request-step 把它写进那条 `message/user`，折叠据此把待发项从 pending 收敛掉（否则每轮重复送上）。
 */
export interface InboxMessage {
  content: string
  inboxId?: string
}

/** 当前待发项（只读；直接读 fold 态——单一真相，不另存一份）。 */
export function pendingInputs(log: EventLog): readonly InboxItem[] {
  return log.state.inbox.pending
}

/** 待发项 id（调用方可给；缺省随机——重复 id 会被 fold 拒，故不用可预测的计数器）。 */
function newItemId(): string {
  return `in-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

/** 按 id 找**待发项**；不在 pending（未知 / 已投递 / 已移除）→ fail loud（不静默）。 */
function requirePending(log: EventLog, id: string, who: string): InboxItem {
  const item = log.state.inbox.pending.find((i) => i.id === id)
  if (item === undefined) {
    throw new LifecycleUserError(`${who}: 待发项 ${id} 不在队列里（未知 / 已投递 / 已移除）`)
  }
  return item
}

/** 入队（**接受即落盘**：UI 据此显示待发项）。返回该待发项的 id。 */
export async function enqueueInput(
  log: EventLog,
  input: { content: string; placement?: InboxPlacement; id?: string },
): Promise<string> {
  if (input.content.trim() === '') {
    throw new LifecycleUserError('enqueueInput: 内容不能为空（空入队是用户错误，fail loud 不静默）')
  }
  const id = input.id ?? newItemId()
  if (log.state.inbox.pending.some((item) => item.id === id)) {
    throw new LifecycleUserError(`enqueueInput: 待发项 id 已存在：${id}`)
  }
  await log.append({
    sessionId: requireSessionId(log, 'enqueueInput'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
    type: 'inbox/queued',
    id,
    content: input.content,
    placement: input.placement ?? 'queued',
  })
  return id
}

/** 改内容（dsh `QueueAction` 的 `{kind:'edit'}`）。只对**待发项**有效。 */
export async function editInput(log: EventLog, id: string, content: string): Promise<void> {
  if (content.trim() === '') throw new LifecycleUserError('editInput: 内容不能为空')
  requirePending(log, id, 'editInput')
  await log.append({
    sessionId: requireSessionId(log, 'editInput'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
    type: 'inbox/edited',
    id,
    content,
  })
}

/** 移出队列（dsh 的 `{kind:'remove'}`）：**不删历史**，只标记不再待发。 */
export async function removeInput(log: EventLog, id: string): Promise<void> {
  requirePending(log, id, 'removeInput')
  await log.append({
    sessionId: requireSessionId(log, 'removeInput'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
    type: 'inbox/removed',
    id,
  })
}

/** 改档（`queued ⇄ steering`）——dsh 只有单向 `{kind:'steer'}`，反向是我们补的（spec 决策 1）。 */
export async function requeueInput(log: EventLog, id: string, placement: InboxPlacement): Promise<void> {
  const item = requirePending(log, id, 'requeueInput')
  if (item.placement === placement) return // 已是该档：不写冗余事件（幂等）
  await log.append({
    sessionId: requireSessionId(log, 'requeueInput'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
    type: 'inbox/requeued',
    id,
    placement,
  })
}

/**
 * **下一条**该投递的待发项（按队列序，只取指定 placement）；**纯读，不消费**——
 * 消费发生在 `deliverInput`（投递回执是那条 `message/user`，fold 据此收敛）。
 * 命名刻意避开 `take`：它不取走任何东西（叫 take 会让调用方以为取过就不用投递了）。
 */
export function nextPendingInput(log: EventLog, placement: InboxPlacement): InboxItem | undefined {
  return log.state.inbox.pending.find((item) => item.placement === placement)
}

/**
 * 投递一条待发项：append 一条带 `inboxId` 的 `message/user`——**投递回执与消息同一条事件**，
 * 于是「已投递」与「说了什么」不可能不一致（fold 据此把它从 pending 收敛掉）。
 */
export async function deliverInput(log: EventLog, item: InboxItem): Promise<void> {
  requirePending(log, item.id, 'deliverInput') // 防重复投递（已投递/已移除的 id 会被拒）
  await log.append({
    sessionId: requireSessionId(log, 'deliverInput'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
    type: 'message/user',
    content: item.content,
    inboxId: item.id,
  })
}
