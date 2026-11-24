/**
 * **一次性提醒块**（从 `request-step` 抽出）：重复工具调用提醒 + 承诺账本。
 *
 * 为什么抽出来：`request-step.ts` 贴着 800 行硬线，而这两块都是「每轮最多一次、拼进动态上下文」的
 * 自包含逻辑。外部文件改动提醒（issue #90）也要接在同一条通道上，先把这两块搬出来腾出预算。
 */
import type { EventLog } from '../session/event-log.ts'
import type { StepContext } from '../session/scheduler/scheduler.ts'
import { advanceCommitments, commitmentsFromEvents, DEFAULT_BROKEN_TURNS, describeBroken, type CommitmentOp } from '../session/commitment-ledger.ts'
import type { SessionEvent } from '../session/event/schema.ts'
import type { ContextPart } from './context-block.ts'

export function 提醒块(ctx: StepContext, log: EventLog): ContextPart[] {
  const out: ContextPart[] = []
  // 重复工具调用提醒（advisory，对齐 dsh repeat-tool-reminder）：读取上一轮 dispatch 记下的提醒
  // （tool-dispatch 在执行 call 时观测链——那里才是「本轮将执行的 call」，request 时已执行完）。
  // 消费即清（一次性，避免每轮重复注入同一提醒）。**独立于首轮守卫**：重复发生在 tool 循环后续轮。
  if (ctx.pendingReminders && ctx.pendingReminders.length > 0) {
    for (const r of ctx.pendingReminders) out.push({ kind: 'repeat-reminder', text: r })
    ctx.pendingReminders.length = 0
  }
  // **承诺账本**（spec/agent-runner.md 演进「承诺账本」，G4-38）：从事件日志推导「许过但没做」的事，
  // 超阈值（`DEFAULT_BROKEN_TURNS` 轮）仍在册 ⇒ 产出一条**模型可见**的提醒（`context/injected` 块）。
  // 为什么走提醒块而不是新开事件类型：新开一个只在日志里躺着的事件，正是本条要防的
  // 「只写日志、没人看见」；本仓的提醒通道已经是 model-visible 且落日志的（决策 7）。
  // 每个承诺只提醒**一次**（`ctx.commitmentsWarned` 进程内去重；状态机的 broken 也保证不会重复产出 op）。
  for (const op of commitmentReminders(log.snapshot())) {
    out.push({ kind: 'commitment', text: describeBroken(op) })
  }
  return out
}

/**
 * 断线承诺的提醒清单（**纯函数，去重也从日志推**）：账本从日志推导 → `checkBroken` 出 ops →
 * 去掉**日志里已经提醒过**的那些。
 *
 * 为什么提醒要跨轮去重：断线是**状态**（一直挂着），不是每轮都该报的新事——每轮都提醒等于把
 * 提醒通道灌成噪声，模型会学会忽略它（同 repeat-reminder 的分级思路）。
 * **为什么用日志而不是进程内 Set**（2026-09-22 自审修正）：进程内 Set 每个 run 新建 ⇒ 只在本 run 内去重，
 * 跨 run（用户再问一句）会重复提醒、进程重启则永不提醒——而「提醒过没有」本来就已落在日志里
 * （提醒是 `context/injected` 事件）：按 `describeBroken(op)` 的**全文精确匹配**查一遍即可，无需第二份状态。
 */
export function commitmentReminders(
  events: readonly SessionEvent[],
  threshold = DEFAULT_BROKEN_TURNS,
): CommitmentOp[] {
  const { ops } = advanceCommitments(commitmentsFromEvents(events), { type: 'checkBroken', threshold })
  // **包含匹配**而不是全文相等：提醒块是 `buildContextBlock` 包过的（前面还有别的 part），
  // 全文相等永远不会命中（自审后第一版就是这么写的，判据当场抓到）。匹配的是**本函数自己生成的整句**，
  // 不是用户文本——所以这不是「靠解析文本当判据」。
  const 已注入 = events.filter((e) => e.type === 'context/injected').map((e) => e.content)
  return ops.filter((op) => !已注入.some((content) => content.includes(describeBroken(op))))
}

