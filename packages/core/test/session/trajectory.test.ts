import { describe, expect, it } from 'vitest'

import { buildTrajectory, shortLabel, TRAJECTORY_LABEL_MAX } from '../../src/session/trajectory.ts'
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
  it('★ 轨迹只带**有界单行摘录**，不带正文（2026-09-17 翻面：加入 `label` 后的新口径）', () => {
    // 原口径是「轨迹里一个正文字符都不许有」。对齐 dsh 的轨迹表后改判：每行要有一行内容可看
    // （dsh 的 `td` 是 nowrap + ellipsis），所以投影**允许**带 `shortLabel` 归一过的**摘录**。
    // 新口径不是放宽而是换判据——四条一起断，任一条失守都红：
    // ① 摘录有长度上限；② 没有换行/连续空白（单行呈现的前提）；③ **正文尾部不进摘录**（截断是真的）；
    // ④ 除了摘录，其他字段仍只有 seq/kind/ref（没有把整个事件塞进来）。
    const long = `第一句在很前面。${'中'.repeat(300)}这是正文的最后一句，它绝不该出现在摘录里。`
    const traj = buildTrajectory([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'message/user', content: long }),
      ev(3, { type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'echo 1' } }] }),
    ])
    const cells = [traj.turns[0]!.cells[0]!, traj.turns[0]!.steps[0]!.cells[0]!]
    for (const c of cells) {
      expect(c.label, '每行都要有摘录').toBeDefined()
      expect(c.label!.length, '① 长度上限').toBeLessThanOrEqual(TRAJECTORY_LABEL_MAX)
      expect(c.label!, '② 单行：不许有换行/连续空白').not.toMatch(/\s\s|\n/)
      // ④ 字段集合被钉住：只允许 seq 范围 + kind + ref + 摘录，别的一律不许（没把整个事件塞进来）
      const keys = Object.keys(c).sort()
      expect(keys.every((k) => ['fromSeq', 'toSeq', 'kind', 'ref', 'label'].includes(k)), `未知字段：${keys.join(',')}`).toBe(true)
    }
    expect(Object.keys(cells[0]!).sort(), 'user 格没有 ref').toEqual(['fromSeq', 'kind', 'label', 'toSeq'])
    expect(Object.keys(cells[1]!).sort(), '工具格带 ref（指针）').toEqual(['fromSeq', 'kind', 'label', 'ref', 'toSeq'])
    expect(cells[0]!.label, '③ 正文尾部不进摘录').not.toContain('最后一句')
    expect(cells[0]!.label, '③ 摘录开头就是正文开头').toContain('第一句在很前面')
    // 反向对照（阳性对照）：正文确实在**输入**里 —— 否则上面可能是「输入里根本没有」
    expect(JSON.stringify([ev(2, { type: 'message/user', content: long })])).toContain('最后一句')
    // 工具调用的摘录形态照 dsh 的 TOOL 行（工具名 + 入参 JSON）
    expect(cells[1]!.label).toBe('bash {"command":"echo 1"}')
  })

  it('★ shortLabel：空白归一 + 截断补省略号（纯函数，边界都断）', () => {
    expect(shortLabel('  多   空格\n换行\t制表  ')).toBe('多 空格 换行 制表')
    expect(shortLabel('abcdef', 4)).toBe('abc…')
    expect(shortLabel('abcd', 4), '正好等长不截断').toBe('abcd')
    expect(shortLabel('', 4)).toBe('')
    expect(shortLabel('x'.repeat(1000)).length).toBe(TRAJECTORY_LABEL_MAX)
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
