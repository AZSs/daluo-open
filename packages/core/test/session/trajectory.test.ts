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
      // ④ 字段集合被钉住：只允许 seq 范围 + kind + ref + 摘录 **+ 两个标量**（`ts`/`durationMs`），
      // 别的一律不许（没把整个事件塞进来）。
      // **2026-09-18 翻面**：新增 `ts`/`durationMs`（导轨的时长/时间/实际投影要它们，spec/web-ui.md 决策 53）——
      // 它们是**标量指针/实测值**（一个时间戳、一个毫秒数），不是事件正文；下面那条"正文键不许出现"把它钉死。
      const keys = Object.keys(c).sort()
      expect(keys.every((k) => ['fromSeq', 'toSeq', 'kind', 'ref', 'label', 'ts', 'durationMs'].includes(k)), `未知字段：${keys.join(',')}`).toBe(true)
      for (const 正文键 of ['content', 'input', 'output', 'summary', 'text', 'todos', 'objective']) {
        expect(keys, `不许把事件的 ${正文键} 塞进格`).not.toContain(正文键)
      }
    }
    expect(Object.keys(cells[0]!).sort(), 'user 格没有 ref').toEqual(['fromSeq', 'kind', 'label', 'toSeq', 'ts'])
    expect(Object.keys(cells[1]!).sort(), '工具格带 ref（指针）').toEqual(['fromSeq', 'kind', 'label', 'ref', 'toSeq', 'ts'])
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

describe('轨迹格的时间戳与实测时长（spec/web-ui.md 决策 53）', () => {
  it('★ 每格带起点事件的 ts；工具格时长 = 调用→结果；助手格 = 上一条事件→它', () => {
    const ev = (seq: number, ts: string, type: string, extra: Record<string, unknown> = {}): never =>
      ({ sessionId: 's1', seq, ts, type, ...extra }) as never
    const p = buildTrajectory([
      ev(1, '2026-09-18T10:00:00.000Z', 'session/created'),
      ev(2, '2026-09-18T10:00:01.000Z', 'message/user', { content: '读个文件' }),
      ev(3, '2026-09-18T10:00:02.000Z', 'prompt/system', { content: '你是…' }),
      ev(4, '2026-09-18T10:00:05.000Z', 'message/assistant', {
        content: [
          { type: 'text', text: '我先读一下' },
          { type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: '/x' } },
        ],
      }),
      // 工具往返：调用 10:00:05 → 结果 10:00:07 ⇒ 2000ms
      ev(5, '2026-09-18T10:00:07.000Z', 'tool/result', { toolCallId: 'c1', output: { kind: 'success', output: 'x' } }),
      ev(6, '2026-09-18T10:00:09.000Z', 'message/assistant', { content: [{ type: 'text', text: '读完了' }] }),
    ])
    const cells = [...p.preamble, ...p.turns.flatMap((t) => [...t.cells, ...t.steps.flatMap((s) => s.cells)])]
    const byLabel = (t: string) => cells.find((c) => (c.label ?? '').includes(t))!
    // 每格都有 ts（逐字来自事件）
    expect(byLabel('读个文件').ts).toBe('2026-09-18T10:00:01.000Z')
    // 工具格：调用 → 结果 = 2000ms
    expect(byLabel('read_file').durationMs, '工具格时长 = 调用→结果').toBe(2000)
    // 助手格（带工具调用那条）：上一条事件 = prompt/system(10:00:02) → 10:00:05 = 3000ms
    expect(byLabel('我先读一下').durationMs, '助手格 = 上一条事件→它').toBe(3000)
    // 收尾那条助手格：上一条事件是 tool/result(10:00:07) → 10:00:09 = 2000ms
    expect(byLabel('读完了').durationMs).toBe(2000)
    // **测不到就不给**（时间戳缺失/逆序）——不许编一个 0 出来冒充"测到了"
    const bad = buildTrajectory([
      ev(1, '2026-09-18T10:00:00.000Z', 'session/created'),
      ev(2, '2026-09-18T10:00:01.000Z', 'message/user', { content: 'hi' }),
      ev(3, '2026-09-18T09:59:00.000Z', 'message/assistant', { content: [{ type: 'text', text: '早于上一条' }] }),
    ])
    const badCells = [...bad.preamble, ...bad.turns.flatMap((t) => [...t.cells, ...t.steps.flatMap((s) => s.cells)])]
    expect(badCells.find((c) => (c.label ?? '').includes('早于上一条'))!.durationMs, '逆序不给时长').toBeUndefined()
  })
})

/**
 * 用量与计时（2026-11-04 用户决定：dsh 的轨迹请求行有 tokens，我们要补）。
 *
 * 三条口径：
 * 1. **原样搬，不重算**：`promptTokens` 就是 provider 回的 prompt，不在这里减缓存、不换算；
 * 2. **测不到就不给**：老日志没有 usage/model/durationMs 时，这三个键**不出现**（不写 0、不写 null）；
 * 3. **step 是请求的落点**：用量/模型/请求墙钟属于「一次请求」，挂在 step 上，不摊到每个文本格。
 */
describe('轨迹：用量与计时（判据 6，2026-11-04）', () => {
  const 有账 = (): SessionEvent[] => [
    ev(1, { type: 'session/created' }),
    ev(2, { type: 'message/user', content: '跑一下' }),
    ev(3, {
      type: 'message/assistant',
      content: [{ type: 'text', text: '好' }],
      usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 60, reasoningTokens: 5 },
      model: 'deepseek-flash',
      durationMs: 1234,
      finishReason: 'stop',
    }),
    ev(4, {
      type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'echo 1' } }],
      usage: { promptTokens: 130, completionTokens: 8 },
      durationMs: 900,
    }),
  ]

  it('★ 一步的用量原样搬（不重算、不合并、不带正文）', () => {
    const steps = buildTrajectory(有账()).turns[0]!.steps
    expect(steps).toHaveLength(2)
    expect(steps[0]!.usage).toEqual({ promptTokens: 100, completionTokens: 20, cachedTokens: 60, reasoningTokens: 5 })
    expect(steps[0]!.model).toBe('deepseek-flash')
    expect(steps[0]!.durationMs, '请求墙钟优先取日志里的 durationMs').toBe(1234)
    // 只有 prompt/completion 的老 provider 账：cached/reasoning 不出现（不是 0）
    expect(steps[1]!.usage).toEqual({ promptTokens: 130, completionTokens: 8 })
    expect('cachedTokens' in steps[1]!.usage!, '没回的字段不补 0').toBe(false)
    // 正文/工具参数只在**格**的摘录里（既有口径），step 上只加三个事实标量：不带 finishReason/prompt/options
    for (const step of steps) {
      const 键 = Object.keys(step)
      expect(键, 'step 不搬 finishReason').not.toContain('finishReason')
      expect(键, 'step 不搬 prompt').not.toContain('prompt')
      expect(键, 'step 不搬 options').not.toContain('options')
    }
  })

  it('★ 老日志（没有 usage/model/durationMs）：三个键都不出现', () => {
    const steps = buildTrajectory(sampleSession()).turns[0]!.steps
    for (const step of steps) {
      expect(step.usage, '没账就不给').toBeUndefined()
      expect(step.model, '没记模型就不给').toBeUndefined()
      expect('usage' in step).toBe(false)
      expect('model' in step).toBe(false)
    }
  })

  it('★ 字段集合被钉住：step 只允许 seq 范围 + cells + 用量/模型/请求时长', () => {
    for (const step of buildTrajectory(有账()).turns[0]!.steps) {
      const keys = Object.keys(step).sort()
      expect(keys.every((k) => ['fromSeq', 'toSeq', 'cells', 'usage', 'model', 'durationMs'].includes(k)), `未知字段：${keys.join(',')}`).toBe(true)
      for (const 正文键 of ['content', 'input', 'output', 'text', 'summary', 'prompt', 'tools', 'options']) {
        expect(keys, `不许把事件的 ${正文键} 塞进 step`).not.toContain(正文键)
      }
    }
  })

  it('没有 durationMs 的老日志：请求时长退回 ts 差（上一条事件 → 这条 assistant）', () => {
    const steps = buildTrajectory([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'message/user', content: '问一句' }),
      { ...ev(3, { type: 'message/assistant', content: [{ type: 'text', text: '答' }] }), ts: new Date(Date.parse(TS) + 3000).toISOString() },
    ] as SessionEvent[]).turns[0]!.steps
    expect(steps[0]!.durationMs, 'ts 差 = 真实请求跨度（老日志口径）').toBe(3000)
  })
})

describe('轨迹：系统/上下文行与行摘要（2026-11-04，对齐 dsh 的 SYSTEM/CONTEXT 行）', () => {
  it('★ prompt/system 与 context/injected 各自成 kind（不再挤进兜底的「事件」）', () => {
    const traj = buildTrajectory([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'message/user', content: '问一句' }),
      ev(3, { type: 'context/injected', content: '[context:date]\n当前日期：2026-11-03' }),
      ev(4, { type: 'prompt/system', content: '你是大罗（系统提示词正文）', tools: ['read'] }),
      ev(5, { type: 'message/assistant', content: [{ type: 'text', text: '答' }] }),
    ])
    const kinds = traj.turns[0]!.cells.map((c) => c.kind)
    expect(kinds).toEqual(['user', 'context', 'system'])
    const all = traj.turns[0]!.cells
    expect(all.find((c) => c.kind === 'context')!.label, '上下文行有摘录').toContain('当前日期')
    expect(all.find((c) => c.kind === 'system')!.label, '系统行显示提示词开头').toContain('你是大罗')
  })

  it('权限档 / 并发批次：行摘要给人话，不显示内部类型名', () => {
    const traj = buildTrajectory([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'message/user', content: '问一句' }),
      ev(3, { type: 'policy/profile', profile: 'danger-full', by: 'user' }),
      ev(4, { type: 'tool/batch', toolCallIds: ['a', 'b'], startedAt: TS, ok: 2, failed: 0 }),
    ])
    const labels = traj.turns[0]!.cells.map((c) => c.label)
    expect(labels).toContain('用户切到权限档 danger-full')
    expect(labels).toContain('并发批次 2 个调用')
  })

  it('遥测/记忆：行摘要给水位与条数（不是内部类型名）', () => {
    const traj = buildTrajectory([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'message/user', content: '问一句' }),
      ev(3, { type: 'context/report', tokens: 21635, window: 100000 }),
      ev(4, { type: 'memory/extract', admitted: ['a'], rejected: [{ key: 'b', reason: '过闸不过' }] }),
    ])
    const labels = traj.turns[0]!.cells.map((c) => c.label)
    expect(labels).toContain('上下文水位 21,635 tok（窗口 100,000）')
    expect(labels).toContain('记忆抽取：入账 1 条 / 拒绝 1 条')
  })

  it('★ 带 historyTokens 时并列写出来（issue #43：读者别拿整请求数去比阈值）', () => {
    const traj = buildTrajectory([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'message/user', content: '问一句' }),
      ev(3, { type: 'context/report', tokens: 57_474, historyTokens: 20_229, window: 64_000, threshold: 31_000 }),
    ])
    const labels = traj.turns[0]!.cells.map((c) => c.label)
    expect(labels).toContain('上下文水位 57,474 / 历史 20,229 tok（窗口 64,000）')
  })

  it('★ 助手格时长优先取请求实测 durationMs（老日志才退回 ts 差）', () => {
    const 实测 = buildTrajectory([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'message/user', content: '问' }),
      { ...ev(3, { type: 'message/assistant', content: [{ type: 'text', text: '答' }], durationMs: 4200 }), ts: new Date(Date.parse(TS) + 6000).toISOString() },
    ] as SessionEvent[])
    expect(实测.turns[0]!.steps[0]!.cells[0]!.durationMs, '用日志实测值，不是 6s 的 ts 差').toBe(4200)
  })
})
