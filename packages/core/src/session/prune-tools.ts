/**
 * **分级回收：先裁旧巨型 tool result，够用就不摘要**（`P0-4`，spec/compaction.md 演进）。
 *
 * **问题**：长会话撑爆窗口的往往不是「话多」，而是**几条旧的巨型工具输出**（构建日志、grep 全量、
 * `du` 输出）。上摘要要么调一次模型（钱 + 延迟），要么规则摘要把细节压成 800 字（丢信息）——
 * 而这类输出的**头尾**通常已经够模型认出「这是哪次跑、结论在哪」。
 *
 * **做法**（若存 `src/ruocun/agent/compact.py:127-176` 的分级思路，按本仓事件模型重写）：
 * 挑「投影里序列化后 > `PRUNE_MIN_CHARS`」、尚未裁剪、且**不属于最近一条 assistant 消息**
 * （当前这一步要完整）的工具结果，append 一条 `compaction/prune` 事件把它们裁成
 * 「头 `PRUNE_HEAD_CHARS` + 尾 `PRUNE_TAIL_CHARS` + 标记」。真相不动（`tool/result` 原文照旧），
 * 裁的是**投影**（fold 挂 `clipped`，`to-llm` 渲染时应用）。
 *
 * **闸**：裁剪同样会改历史头（炸热前缀缓存），所以复用 `reclaim-gate` 的地板——回收不够就不提交。
 * 与摘要不同，裁剪**零 LLM 成本**，因此拒绝时**不留裁决事件**（没有「已经付过钱」要交代；
 * 摘要那边的 `compaction/reclaim` 还要承担跨轮冷却，两者混用会把冷却判据污染掉）。
 */
import type { EventLog } from './event-log.ts'
import { appendEventLocked } from './event-log.ts'
import { foldEvent } from './fold.ts'
import { foldToLlmMessages } from '../agent/to-llm.ts'
import { estimateMessagesTokens } from './context-budget.ts'
import {
  estimateReclaim,
  prefixCacheCold,
  shouldCommitReclaim,
  SERVER_CACHE_WINDOW_MS,
  type ReclaimCommitReason,
  type ReclaimEstimate,
  type ReclaimSkipReason,
} from './reclaim-gate.ts'
import { sinceLastAssistantMs } from '../agent/cache-break.ts'
import type { SessionEvent } from './event/schema.ts'

/** 单条工具结果超过这个字符数才值得裁（≈2k token；低于它的裁剪收益抵不上失真）。 */
export const PRUNE_MIN_CHARS = 8_192
/** 裁后保留的头部字符数（≈1k token：足够认出命令与开头结论）。 */
export const PRUNE_HEAD_CHARS = 4_096
/** 裁后保留的尾部字符数（≈256 token：结论/报错通常在末尾）。 */
export const PRUNE_TAIL_CHARS = 1_024

/** 一条裁剪项（与 `compaction/prune` 事件的 `items[]` 同形）。 */
export interface PruneItem {
  toolCallId: string
  headChars: number
  tailChars: number
  originalChars: number
}

/** 一次裁剪尝试的结论（**给调用方决策用**：没提交就继续走摘要）。 */
export interface PruneVerdict {
  committed: boolean
  reason: ReclaimSkipReason | ReclaimCommitReason
  estimate: ReclaimEstimate
  items: readonly PruneItem[]
}

/**
 * 裁剪候选：投影里序列化后超长、未裁过的工具结果。
 *
 * **保护最近一条 assistant 的调用**（`protectLatest` 缺省 `true`）：那批结果是「当前这一步正在用的
 * 东西」——裁它会让模型在需要细节时立刻重读，反而多一轮。旧的（上一轮以前的）结果才是
 * 「已经用过、只需要认出上下文」的那类。
 *
 * **`protectLatest: false` = 保留窗口里的超长结果也裁**（`P1-e`）：摘要压缩的保留窗口往往正是
 * 「最近这一步」——一条 40k 的 `read` 留在窗口里，摘要压完投影仍然巨大（`keepTokens` 那句
 * 「单条就超预算时保留的就是它」直接把问题留在窗口里）。此时允许裁它：**头 + 尾 + 可回查标记**，
 * tool-call / tool/result 的配对不变（协议自证照过），细节仍可按 seq 回查（`session_read`）。
 */
export function pruneCandidates(log: EventLog, opts: { protectLatest?: boolean } = {}): PruneItem[] {
  const state = log.state
  /** 最近一条 assistant 消息里的 tool-call id（`protectLatest` 时保护）。 */
  const 保护 = new Set<string>()
  if (opts.protectLatest !== false) {
    for (let i = state.messages.length - 1; i >= 0; i -= 1) {
      const m = state.messages[i]
      if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue
      for (const p of m.content as { type: string; toolCallId?: string }[]) {
        if (p.type === 'tool-call' && p.toolCallId !== undefined) 保护.add(p.toolCallId)
      }
      break // 只保护最近一条 assistant
    }
  }
  const 出: PruneItem[] = []
  for (const [id, call] of state.toolCalls) {
    if ('output' in call === false) continue
    if (call.clipped !== undefined) continue
    if (保护.has(id)) continue
    const 原长 = JSON.stringify(call.output).length
    if (原长 <= PRUNE_MIN_CHARS) continue
    出.push({ toolCallId: id, headChars: PRUNE_HEAD_CHARS, tailChars: PRUNE_TAIL_CHARS, originalChars: 原长 })
  }
  return 出
}

/**
 * 尝试一次分级回收：有候选且过 reclaim 闸 ⇒ append `compaction/prune` 并返回 `committed: true`。
 *
 * **幂等**：候选都被裁过之后返回 `no-reclaim`（一个事件都不写）——调用方据此继续走摘要。
 * `force` = 撞窗口 400 / 溢出恢复：此时「裁了就是赚」，与摘要的紧急通道同义。
 */
export async function pruneLongToolResults(
  log: EventLog,
  options: { force?: boolean; now?: number; protectLatest?: boolean } = {},
): Promise<PruneVerdict> {
  const sessionId = log.state.sessionId
  if (!sessionId) throw new Error('prune: 日志无 sessionId')
  const beforeMessages = foldToLlmMessages(log.state)
  const beforeTokens = estimateMessagesTokens(beforeMessages)
  const items = pruneCandidates(log, { ...(options.protectLatest !== undefined ? { protectLatest: options.protectLatest } : {}) })
  if (items.length === 0) {
    return { committed: false, reason: 'no-reclaim', estimate: estimateReclaim(beforeTokens, beforeTokens, false), items: [] }
  }
  const event = {
    sessionId,
    ts: new Date().toISOString(),
    type: 'compaction/prune' as const,
    items,
  }
  /**
   * 候选投影：干跑真 fold（与 compactSession 同一条纪律：不另写一份推演）。
   * **tool-call 要逐条浅拷贝**：fold 的 prune case 会给 call 挂 `clipped`——直接 `new Map(旧map)` 拷的是
   * 同一批对象，干跑会把真状态改掉（实测：拒绝分支之后投影里也出现了「已裁剪」）。
   */
  const 干跑态 = {
    ...log.state,
    messages: [...log.state.messages],
    toolCalls: new Map([...log.state.toolCalls].map(([id, call]) => [id, { ...call }])),
  }
  const afterMessages = foldToLlmMessages(foldEvent(干跑态, { ...event, seq: 0 } as SessionEvent))
  const estimate = estimateReclaim(
    beforeTokens,
    estimateMessagesTokens(afterMessages),
    beforeMessages.length !== afterMessages.length ||
      beforeMessages.some((m, i) => JSON.stringify(m) !== JSON.stringify(afterMessages[i])),
  )
  const verdict = shouldCommitReclaim(estimate, {
    force: options.force === true,
    cacheCold: prefixCacheCold(
      sinceLastAssistantMs(log.snapshot(), options.now ?? Date.now()),
      SERVER_CACHE_WINDOW_MS,
    ),
  })
  if (!verdict.commit) return { committed: false, reason: verdict.reason, estimate, items }
  await appendEventLocked(log, event)
  return { committed: true, reason: verdict.reason, estimate, items }
}
