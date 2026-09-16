import { describe, expect, it } from 'vitest'

import { buildTrajectory } from '../../src/session/trajectory.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 轨迹投影（spec/trajectory.md）：**纯函数**、**不是第二真相**、**不漏格**。
 * 三条纪律各配判据——尤其「每格只引用 seq（+ 标识），不复制正文」这条，
 * 它是「不可能出现轨迹与日志不一致」的结构性保证。
 */

const TS = '2026-09-15T00:00:00.000Z'
const ev = (seq: number, extra: Record<string, unknown>): SessionEvent =>
  ({ sessionId: 's1', seq, ts: TS, ...extra }) as SessionEvent

/** 一笔有代表性的会话：user → assistant(文本+工具) → 结果 → assistant(文本) → 各元数据事件。 */
function sampleSession(): SessionEvent[] {
  return [
    ev(1, { type: 'session/created' }),
    ev(2, { type: 'message/user', content: '改一下 README（这是正文，不该出现在轨迹里）' }),
    ev(3, { type: 'message/assistant', content: [
      { type: 'text', text: '先读一下（正文）' },
      { type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'README.md' } },
    ] }),
    ev(4, { type: 'tool/result', toolCallId: 'c1', output: '文件内容（正文）' }),
    ev(5, { type: 'message/assistant', content: [{ type: 'text', text: '改好了（正文）' }] }),
    ev(6, { type: 'compaction/summary', summary: '压缩了（正文）', keepMessages: 1, shadowedToolCallIds: [] }),
    ev(7, { type: 'inbox/queued', id: 'in-1', content: '插一句（正文）', placement: 'steering' }),
    ev(8, { type: 'ask/requested', id: 'ask-1', kind: 'permission', question: '放行吗（正文）' }),
    ev(9, { type: 'ask/answered', id: 'ask-1', allow: true, reason: 'user' }),
    ev(10, { type: 'feedback/recorded', id: 'fb-1', kind: 'message', messageSeq: 3, rating: 'positive' }),
    ev(11, { type: 'note/unknown-kind', detail: '未来事件（正文）' }), // 兜底：不漏格
    ev(12, { type: 'message/user', content: '[system 纠正] 你没声明完成（harness 注入）' }),
    ev(13, { type: 'assistant/delta', text: '流式片段（不建格）' }),
  ]
}

describe('轨迹：判据 1（纯函数/确定性）与判据 2（重算等价）', () => {
  it('★ 同一输入两次 build 深比较相等，且**不改动输入**', () => {
    const events = sampleSession()
    const snapshot = JSON.stringify(events)
    const a = buildTrajectory(events)
    const b = buildTrajectory(events)
    expect(a).toEqual(b)
    expect(JSON.stringify(events)).toBe(snapshot) // 纯函数：不写回输入
  })

  it('★ 重算等价：按回合切片分别 build，等于全量的对应回合（可丢弃可重算）', () => {
    const events = sampleSession()
    const whole = buildTrajectory(events)
    expect(whole.turns.length).toBeGreaterThan(0)
    // 每个回合的事件切片单独 build → 该回合的格与全量一致（跨切片的配对不会丢：配对都在回合内）
    for (const turn of whole.turns) {
      const slice = events.filter((e) => e.seq >= turn.fromSeq && e.seq <= turn.toSeq)
      const rebuilt = buildTrajectory(slice)
      const rebuiltTurn = rebuilt.turns.find((t) => t.fromSeq === turn.fromSeq)
      expect(rebuiltTurn).toEqual(turn)
    }
    // 「删掉重算」= 原值（没有隐藏状态）
    expect(buildTrajectory(events)).toEqual(whole)
  })
})

describe('轨迹：判据 3（分组正确性）', () => {
  it('★ 回合边界落在真实 user 消息上；`[system 纠正]` **不开新回合**', () => {
    const t = buildTrajectory(sampleSession())
    expect(t.turns).toHaveLength(1) // 只有 seq 2 那条开回合；seq 12 是纠正，归在同一回合
    const turn = t.turns[0]!
    expect(turn.fromSeq).toBe(2)
    expect(turn.cells.map((c) => c.kind)).toEqual(['user', 'compaction', 'inbox', 'ask', 'ask', 'feedback', 'event', 'user'])
  })

  it('★ step：一次 assistant 产物一步；工具调用格**延展到它的结果**（含成败，但不复制结果）', () => {
    const turn = buildTrajectory(sampleSession()).turns[0]!
    expect(turn.steps).toHaveLength(2)
    const [s1, s2] = turn.steps
    expect(s1!.cells.map((c) => c.kind)).toEqual(['assistant-text', 'tool-call'])
    const call = s1!.cells[1]!
    expect(call.ref).toBe('c1')
    expect(call.fromSeq).toBe(3)
    expect(call.toSeq).toBe(4) // 延展到 tool/result
    expect(s1!.toSeq).toBe(4)
    expect(s2!.cells.map((c) => c.kind)).toEqual(['assistant-text'])
    expect(s2!.toSeq).toBe(5)
  })

  it('元数据格带标识指针（ask/inbox/feedback），且 `assistant/delta` 不建格', () => {
    const t = buildTrajectory(sampleSession())
    const all = [...t.preamble, ...t.turns.flatMap((turn) => [...turn.cells, ...turn.steps.flatMap((s) => s.cells)])]
    expect(all.find((c) => c.kind === 'ask')!.ref).toBe('ask-1')
    expect(all.find((c) => c.kind === 'inbox')!.ref).toBe('in-1')
    expect(all.find((c) => c.kind === 'feedback')!.ref).toBe('fb-1')
    expect(all.some((c) => c.kind === 'event')).toBe(true) // 未分类兜底（不漏格）
    expect(JSON.stringify(t)).not.toContain('流式片段') // delta 不建格，也不带正文
  })
})

describe('轨迹：判据 4（不新增真相）与判据 5（空/缺数据）', () => {
  it('★ 轨迹里**不含任何事件正文**——只有 seq 与标识指针', () => {
    const json = JSON.stringify(buildTrajectory(sampleSession()))
    for (const leaked of ['改一下 README', '先读一下', '文件内容', '改好了', '压缩了', '插一句', '放行吗', '未来事件']) {
      expect(json).not.toContain(leaked)
    }
    // 反向对照（阳性对照）：正文确实在**输入**里 —— 否则上面的断言可能只是「输入里根本没有」
    const input = JSON.stringify(sampleSession())
    expect(input).toContain('改一下 README')
  })

  it('空数组 → 空轨迹；只有 session/created → 无回合（不造空回合）', () => {
    expect(buildTrajectory([])).toEqual({ preamble: [], turns: [] })
    const onlyCreated = buildTrajectory([ev(1, { type: 'session/created' })])
    expect(onlyCreated.turns).toEqual([])
    expect(onlyCreated.preamble).toEqual([])
  })

  it('首条 user 消息**之前**的元数据事件进 preamble（单列一节，不为它们造空回合）', () => {
    const t = buildTrajectory([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'goal/set', goalId: 'g1', objective: '目标（正文）', status: 'active' }),
      ev(3, { type: 'message/user', content: '开始' }),
    ])
    expect(t.preamble.map((c) => c.kind)).toEqual(['goal'])
    expect(t.turns).toHaveLength(1)
    expect(t.turns[0]!.fromSeq).toBe(3)
  })
})
