/**
 * **`/lessons` 采纳 → 长期记忆**（`P2`，spec/tui.md 演进「教训闭环进记忆库」）。
 *
 * 缺口：`/lessons` 采纳此前只写**本仓规范文件的生成块**（`CLAUDE.md`/`AGENTS.md`）——那对"在这个仓里
 * 干活"有效，但**跨会话/跨项目**的模型召回面（`remember`/`recall`/自动召回）看不到它。研究结论：
 * 若存的教训采纳进的是长期记忆；本仓把两半接起来：**同一份采纳同时落规范文件与记忆库**。
 *
 * 口径（都写进 spec）：
 * - 记忆是 `source:'consolidation'`（机器整理的渠道）⇒ 准入闸要求 `origin.kind==='session'`
 *   （不是「用户当面要求」——它来自会话日志的挖掘，不是用户口述）；
 * - **key 由签名派生**（`失败签名()` 归一化后的失败首行）：同一个坑重挖后签名不变 ⇒ key 不变 ⇒
 *   **同 cue 不重复写**（采纳两次只留一条，第二次如实说「已在记忆里」）；
 * - 正文是「**可执行做法**」（`lesson`）而不是错误原文；触发场景进 `condition`（`P0-7` 的结构字段），
 *   证据（哪个会话文件哪条 seq）进 `evidence`——原文仍在 JSONL 里（三原则①：只登记指针，不复制真相）。
 *
 * 纯函数（载荷）+ 一次 store 写：判据不必起 TUI。
 */
import { createHash } from 'node:crypto'
import type { MemoryLog } from '@daluo/memory'
import { RECALL, type LessonCandidate } from '@daluo/core/internal'

/** 记忆写入结果（`已存在` = 同一个坑已经记过，这次不重复写）。 */
export type 教训记忆结果 =
  | { ok: true; key: string; 已存在: boolean; 回执: string }
  | { ok: false; error: string }

/** 记忆 key（稳定、可读、不撞：`lesson-<签名 sha256 前 12>`）。 */
export function 教训记忆Key(签名: string): string {
  return `lesson-${createHash('sha256').update(签名).digest('hex').slice(0, 12)}`
}

/**
 * 一条候选 → 记忆载荷（纯函数）。`persona` 由调用方给（人格记忆隔离：人格会话采纳的教训归该人格）。
 */
export function 教训记忆载荷(条: LessonCandidate): {
  key: string
  content: string
  condition: string
  confidence: number
  evidence: { id: string; quote: string }[]
} {
  const 证据 = 条.evidence[0]
  return {
    key: 教训记忆Key(条.signature),
    content: `教训：${条.lesson}（触发场景：${条.cue}；本仓会话日志里出现 ${条.count} 次、跨 ${条.sessions} 个会话）`,
    condition: 条.cue,
    confidence: 0.8,
    evidence: 证据 === undefined ? [] : [{ id: `${证据.file}#${证据.seq}`, quote: 证据.error.slice(0, 200) }],
  }
}

/**
 * 写进项目记忆（**同 cue 不重复写**：按 key 判当前叶子）。失败如实返回，不抛——
 * 采纳的编排层要把「规范已写、记忆没写成」这种半成功原样报给用户。
 */
export async function 写入教训记忆(
  store: MemoryLog,
  条: LessonCandidate,
  opts: { sessionId: string; seq?: number; persona?: string },
): Promise<教训记忆结果> {
  const 载荷 = 教训记忆载荷(条)
  const key = 载荷.key
  const 现有 = store.state.facts.get(key)
  // 去重只看**同一人格视图**的叶子：别的人格的同 key 不可见（去重越过人格会静默跳过，反而不如实）
  if (现有 !== undefined && 现有.persona === opts.persona && 现有.invalidatedAt === undefined && 现有.supersededBy === undefined) {
    return { ok: true, key, 已存在: true, 回执: `这条教训已在长期记忆里（${key}）——没有重复写` }
  }
  try {
    await store.remember({
      key,
      content: 载荷.content,
      memoryType: 'feedback',
      confidence: 载荷.confidence,
      // 渠道 = 机器整理（来自会话日志挖掘），**不是**「用户当面要求」；准入闸要求 origin 指会话
      source: 'consolidation',
      origin: { kind: 'session', sessionId: opts.sessionId, seq: opts.seq ?? 1 },
      condition: 载荷.condition,
      ...(载荷.evidence.length > 0 ? { evidence: 载荷.evidence } : {}),
      ...(opts.persona !== undefined ? { persona: opts.persona } : {}),
    })
  } catch (error) {
    return { ok: false, error: `写长期记忆失败：${error instanceof Error ? error.message : String(error)}` }
  }
  return { ok: true, key, 已存在: false, 回执: `已写进长期记忆（${key}）：以后 ${RECALL}/自动召回都能看到这条教训` }
}
