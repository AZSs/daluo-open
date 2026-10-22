import { describe, expect, it } from 'vitest'

import type { ChatMessage } from '../../src/llm/client.ts'
import { SessionEvent } from '../../src/session/event/schema.ts'
import { estimateTokens } from '../../src/session/context-budget.ts'
import { formatTokenMeasurement, formatTokenMeasurementBody, measureSessionTokens, measureTokens, sessionOverhead } from '../../src/session/token-meter.ts'

/**
 * Token 计量快照（`spec/token-meter.md`，`G7-20` 合并片：含 `G1-50` / `P1-28`）。
 *
 * 判据全部喂**真输入**：真 `ChatMessage`（走真 `chatMessageChars`）、真 `SessionEvent`（走真
 * `contextAnchorTokens`）、真 `measureContextTokens`——**不手写派生量**，免得自证自话。
 * 期望值都是就着这套口径**手算**出来的（每条用例里写明算式）。
 */

/** 4 字符/token（本仓既有缺省密度，`context-budget.ts:21` 的 `estimateTokens`）。 */
const est = (chars: number): number => estimateTokens(chars)

const sys = (n: number): ChatMessage => ({ role: 'system', content: 'S'.repeat(n) })
const user = (text: string): ChatMessage => ({ role: 'user', content: text })
const asst = (text: string | null): ChatMessage => ({ role: 'assistant', content: text })

/**
 * 带 usage 的 assistant 事件（锚点来源）。
 * `as SessionEvent`：运行时只读 `type` 与 `usage` 两处（`contextAnchorTokens` 的口径），
 * 其余字段与本组判据无关。
 */
const 锚点事件 = (promptTokens: number, seq: number): SessionEvent =>
  ({
    sessionId: 's1',
    seq,
    ts: '2026-09-29T00:00:00.000Z',
    type: 'message/assistant',
    content: [],
    usage: { promptTokens, completionTokens: 7 },
  } as SessionEvent)

/** 压缩事件——`contextAnchorTokens` 见到它就作废此前锚点。 */
const 压缩事件 = (seq: number): SessionEvent =>
  ({ sessionId: 's1', seq, ts: '2026-09-29T00:00:00.000Z', type: 'compaction/summary' } as SessionEvent)

describe('measureTokens（单一快照：spec/token-meter.md）', () => {
  it('★ 无 provider 实测 ⇒ estimated、delta 为 0，且 totalTokens 含静态开销', () => {
    // 表层 = slice(1) = '你好世界'（4 字符）⇒ 1 tok；system 那 400 字符只进开销（400/4 = 100）
    const messages = [sys(400), user('你好世界')]
    const m = measureTokens({ events: [], messages, overheadChars: 400, estimateChars: est })
    expect(m.logRevision).toBe(0)
    expect(m.baseline.kind).toBe('estimated')
    expect(m.baseline.tokens).toBe(m.surfaceTokens + est(400))
    expect(m.surfaceDeltaTokens, '无锚点 ⇒ 相对自己的估算没有变化').toBe(0)
    expect(m.surfaceTokens).toBe(1)
    expect(m.totalTokens).toBe(1 + est(400))
  })

  it('★ 有实测锚点 ⇒ kind === usage，且 totalTokens 用实测值（不是把全量重估一遍）', () => {
    // 锚点 10_000、开销 400 字符 = 100 tok ⇒ 锚点面价 9_900
    // 账.tokens（**历史**口径，已排掉开销）= 10_000 − 100 + 50 = 9_950 ⇒ 加回开销 = 10_050 =「锚点 + 增量」
    //   （若实现误把 totalTokens 写成「全量重估 + 开销」= 51 + 100 = 151 ⇒ 这条抓它）
    const m = measureTokens({
      events: [锚点事件(10_000, 2)],
      messages: [sys(400), user('x'), asst('y'.repeat(200))],
      overheadChars: 400,
      estimateChars: est,
    })
    expect(m.baseline.kind).toBe('usage')
    expect(m.baseline.tokens, '锚点面价 = 实测 − 开销').toBe(9_900)
    expect(m.totalTokens, '实测锚点 + 增量（保留实测精度）').toBe(10_050)
    expect(m.surfaceTokens).toBe(est(1 + 200))
  })

  it('★ 有符号（负格）：表层比锚点面价小 ⇒ surfaceDeltaTokens 为负，不夹到 0', () => {
    // 锚点面价 9_900，而投影 slice(1) 只有 'x'+'y' = 2 字符 ⇒ 1 tok ⇒ 差 = −9_899
    const m = measureTokens({
      events: [锚点事件(10_000, 1)],
      messages: [sys(400), user('x'), asst('y')],
      overheadChars: 400,
      estimateChars: est,
    })
    expect(m.surfaceTokens).toBe(est(2))
    expect(m.surfaceDeltaTokens).toBe(est(2) - 9_900)
    expect(m.surfaceDeltaTokens, '缩减必须带负号——「Math.max(0, …)」型实现会被这条打死').toBeLessThan(0)
  })

  it('★ 有符号（正格）：锚点之后追加 ⇒ surfaceDeltaTokens 为正', () => {
    // 锚点 500、开销 400 字符 = 100 tok ⇒ 锚点面价 400
    // 投影 slice(1) = 'x' + 'y'*1600 = 1_601 字符 ⇒ 401 tok ⇒ 差 = +1
    const m = measureTokens({
      events: [锚点事件(500, 1)],
      messages: [sys(400), user('x'), asst('y'.repeat(1_600))],
      overheadChars: 400,
      estimateChars: est,
    })
    expect(m.surfaceDeltaTokens).toBe(est(1_601) - 400)
    expect(m.surfaceDeltaTokens).toBeGreaterThan(0)
  })

  it('★ 压缩事件之后没有新 usage ⇒ 回落 estimated（锚点作废）', () => {
    const m = measureTokens({
      events: [锚点事件(10_000, 1), 压缩事件(2)],
      messages: [sys(400), user('x')],
      overheadChars: 400,
      estimateChars: est,
    })
    expect(m.baseline.kind).toBe('estimated')
    expect(m.surfaceDeltaTokens).toBe(0)
  })

  it('★ 坏锚点（比静态开销还小）⇒ 回落 estimated，不产出负总量', () => {
    // 锚点 50、开销 100 tok ⇒ 账 = 50 − 100 + 1 < 0 ⇒ 坏锚点（`context-budget` 的既有权衡）
    const m = measureTokens({
      events: [锚点事件(50, 1)],
      messages: [sys(400), user('x'), asst('y')],
      overheadChars: 400,
      estimateChars: est,
    })
    expect(m.baseline.kind).toBe('estimated')
    expect(m.totalTokens).toBeGreaterThan(0)
  })

  it('★ surfaceTokens 与 totalTokens 的差恰是静态开销（无锚点时严格相等）', () => {
    // 工具定义的 800 字符只进开销，不进表层——两个字段不是同一个数的两次抄写
    const messages = [sys(400), user('x'.repeat(100))]
    const m = measureTokens({ events: [], messages, overheadChars: 400 + 800, estimateChars: est })
    expect(m.surfaceTokens).toBe(est(100))
    expect(m.totalTokens - m.surfaceTokens).toBe(est(1_200))
  })

  it('表层按既有口径计入 tool_calls.arguments 与工具结果（走真 chatMessageChars）', () => {
    const messages: ChatMessage[] = [
      sys(400),
      user('x'),
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: 'A'.repeat(80) } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'B'.repeat(40) },
    ]
    // slice(1)：1（user）+ 80（arguments）+ 40（结果）= 121 字符 ⇒ 31 tok
    const m = measureTokens({ events: [], messages, overheadChars: 400, estimateChars: est })
    expect(m.surfaceTokens).toBe(est(121))
  })

  it('logRevision = 消费的事件数（含 0 格）', () => {
    const base = { messages: [sys(4), user('x')], overheadChars: 4, estimateChars: est }
    expect(measureTokens({ ...base, events: [] }).logRevision).toBe(0)
    expect(measureTokens({ ...base, events: [锚点事件(10, 1), 压缩事件(2), 压缩事件(3)] }).logRevision).toBe(3)
  })

  it('空会话（无事件、无消息）⇒ 全 0 且 estimated（不伪造）', () => {
    const m = measureTokens({ events: [], messages: [], overheadChars: 0, estimateChars: est })
    expect(m).toEqual({
      logRevision: 0,
      baseline: { kind: 'estimated', tokens: 0 },
      surfaceDeltaTokens: 0,
      totalTokens: 0,
      surfaceTokens: 0,
    })
  })

  it('纯函数：同输入深比较相等，且不改动输入', () => {
    const messages = [sys(400), user('x'), asst('y')]
    const events = [锚点事件(10_000, 1)]
    const a = measureTokens({ events, messages, overheadChars: 400, estimateChars: est })
    const b = measureTokens({ events, messages, overheadChars: 400, estimateChars: est })
    expect(a).toEqual(b)
    expect(messages, '输入消息数组不被改动').toHaveLength(3)
    expect(events, '输入事件数组不被改动').toHaveLength(1)
  })

  it('换密度（charsPerToken = 2 ⇒ 比值 0.5）：注入的估算函数全程生效', () => {
    // 声明 2 字符/token 的模型：同样字符量算出的 token 翻倍（`§Solution 3` 的消费面）
    const est2 = (chars: number): number => Math.ceil(chars / 2)
    const messages = [sys(400), user('x'.repeat(100))]
    const 密 = measureTokens({ events: [], messages, overheadChars: 400, estimateChars: est2 })
    const 疏 = measureTokens({ events: [], messages, overheadChars: 400, estimateChars: est })
    expect(密.surfaceTokens).toBe(50)
    expect(疏.surfaceTokens).toBe(25)
    expect(密.totalTokens, '开销也走同一个估算函数').toBe(50 + 200)
  })
})

describe('formatTokenMeasurement（人话薄壳）', () => {
  it('实测态：点名来源与带符号差额', () => {
    expect(formatTokenMeasurement({
      logRevision: 12,
      baseline: { kind: 'usage', tokens: 9_900 },
      surfaceDeltaTokens: 50,
      totalTokens: 9_950,
      surfaceTokens: 9_950,
    })).toBe('当前压力 9950 tok（表层 9950 · 与锚点 +50）· 来源 实测锚点 · 读了 12 条事件')
  })

  it('估算态：来源写「估算」，不印差额（恒 0，印了是噪声）', () => {
    expect(formatTokenMeasurement({
      logRevision: 3,
      baseline: { kind: 'estimated', tokens: 1_200 },
      surfaceDeltaTokens: 0,
      totalTokens: 1_200,
      surfaceTokens: 1_100,
    })).toBe('当前压力 1200 tok（表层 1100）· 来源 估算 · 读了 3 条事件')
  })

  it('负差额保住那个减号（别只印正号分支）', () => {
    expect(formatTokenMeasurement({
      logRevision: 1,
      baseline: { kind: 'usage', tokens: 900 },
      surfaceDeltaTokens: -120,
      totalTokens: 792,
      surfaceTokens: 780,
    })).toContain('与锚点 -120')
  })

  it('★ 带标签那版 = 「当前压力 」+ 正文；正文自己**不带**这个标签（面板左列已经写了）', () => {
    // 拆两半的理由是两种消费方：`daluo usage` 是裸行（要自带标签），TUI 的 `/cost` `/context` 是表格行
    // （左列就是 `当前压力`）。此前两处都调带标签那版，实机帧读出 `当前压力   当前压力 2429 tok…`。
    // 判据钉**同源**：前缀只在一处拼——不是「两版各写一遍文案，恰好现在一样」。
    const m = {
      logRevision: 12,
      baseline: { kind: 'usage' as const, tokens: 9_900 },
      surfaceDeltaTokens: 50,
      totalTokens: 9_950,
      surfaceTokens: 9_950,
    }
    expect(formatTokenMeasurement(m)).toBe(`当前压力 ${formatTokenMeasurementBody(m)}`)
    expect(formatTokenMeasurementBody(m).startsWith('当前压力'), '正文不许自带标签').toBe(false)
    // 正文里该有的四样都在（去标签不等于掏空）
    expect(formatTokenMeasurementBody(m)).toBe('9950 tok（表层 9950 · 与锚点 +50）· 来源 实测锚点 · 读了 12 条事件')
  })
})

/** 真事件构造（走 zod，形态与线上日志一致）。 */
const 事件基 = { sessionId: 's1', ts: '2026-09-29T00:00:00.000Z' }
const user事件 = (seq: number, content: string): SessionEvent =>
  SessionEvent.parse({ ...事件基, seq, type: 'message/user', content })
const 文本轮事件 = (seq: number, text: string, usage?: { promptTokens: number; completionTokens: number }): SessionEvent =>
  SessionEvent.parse({ ...事件基, seq, type: 'message/assistant', content: [{ type: 'text', text }], ...(usage === undefined ? {} : { usage }) })
const system事件 = (seq: number, content: string, toolsChars?: number): SessionEvent =>
  SessionEvent.parse({ ...事件基, seq, type: 'prompt/system', content, ...(toolsChars === undefined ? {} : { toolsChars }) })

describe('measureSessionTokens（读侧重构：事件 → messages → 快照）', () => {
  it('★ 从真事件重建：system 头取自 prompt/system（overheadChars = 它的字符数）', () => {
    // system 400 字符 ⇒ 开销 100 tok；user 'x'(1) + assistant 'y'*200(200) ⇒ 表层 est(201)
    const events = [system事件(1, 'S'.repeat(400)), user事件(2, 'x'), 文本轮事件(3, 'y'.repeat(200))]
    const m = measureSessionTokens(events, est)
    expect(m.logRevision).toBe(3)
    expect(m.surfaceTokens).toBe(est(1 + 200))
    expect(m.baseline, '无 usage ⇒ 估算').toEqual({ kind: 'estimated', tokens: est(201) + est(400) })
    expect(m.totalTokens).toBe(est(201) + est(400))
  })

  it('★ 工具定义那块的字符数从日志读，两半之和就是开销（`P1-34` 的「先量」）', () => {
    // system 400 字符 + 工具定义 800 字符 = 开销 1200 字符 ⇒ 300 tok；表层 est(1 + 200) = est(201)
    // 期望值是手算的，不从 `sessionOverhead` 那边取——拿被测函数算期望值就是同源假绿。
    const events = [system事件(1, 'S'.repeat(400), 800), user事件(2, 'x'), 文本轮事件(3, 'y'.repeat(200))]
    const m = measureSessionTokens(events, est)
    expect(m.overhead, '分项要能分开摆').toEqual({ systemChars: 400, toolsChars: 800 })
    expect(m.totalTokens, '估算态：表层 + 两半开销').toBe(est(201) + est(400 + 800))
    expect(m.totalTokens - m.surfaceTokens, '分项之和 = 压力 − 表层').toBe(est(1200))
  })

  it('★ 老日志没有 toolsChars ⇒ 只给 systemChars，不拿 0 冒充量到的 0', () => {
    const m = measureSessionTokens([system事件(1, 'S'.repeat(400)), user事件(2, 'x')], est)
    expect(m.overhead).toEqual({ systemChars: 400 })
    expect('toolsChars' in (m.overhead ?? {}), '没记到就别给这个键（0 会被读成「工具面真这么小」）').toBe(false)
  })

  it('★ 分项取**最近一条** prompt/system（工具面中途换过 ⇒ 账跟最后那一套）', () => {
    // 第一条 tools=800，第二条换了一套 tools=2000：开销跟 2000 那套走，不是累加
    const events = [system事件(1, 'S'.repeat(100), 800), system事件(2, 'S'.repeat(100), 2_000)]
    expect(sessionOverhead(events)).toEqual({ systemChars: 100, toolsChars: 2_000 })
    expect(measureSessionTokens(events, est).totalTokens).toBe(est(100 + 2_000))
  })

  it('★ 有实测锚点 ⇒ kind usage（读侧走的是真 measureContextTokens）', () => {
    // 锚点 10_000、开销 400 字符 = 100 tok ⇒ 面价 9_900；账 = 10_000 − 100 + 50 = 9_950
    // ⇒ totalTokens = 9_950 + 100 = 10_050；表层 est(201)
    const events = [
      system事件(1, 'S'.repeat(400)),
      user事件(2, 'x'),
      文本轮事件(3, 'y'.repeat(200), { promptTokens: 10_000, completionTokens: 7 }),
    ]
    const m = measureSessionTokens(events, est)
    expect(m.baseline.kind).toBe('usage')
    expect(m.totalTokens, '实测锚点 + 增量').toBe(10_050)
    expect(m.surfaceTokens).toBe(est(201))
    expect(m.surfaceDeltaTokens).toBe(est(201) - 9_900)
  })

  it('★ 老日志没有 prompt/system ⇒ 首条仍是（空的）system，slice(1) 不误排真实历史', () => {
    // 无 system 事件：若实现直接 [...history]，slice(1) 会排掉 user 那 100 字符 ⇒ 表层少算
    const events = [user事件(1, 'x'.repeat(100)), 文本轮事件(2, 'y'.repeat(100))]
    const m = measureSessionTokens(events, est)
    expect(m.surfaceTokens, '两条历史都算进表层').toBe(est(200))
    expect(m.baseline).toEqual({ kind: 'estimated', tokens: est(200) }) // 无 system ⇒ 开销 0
    expect(m.totalTokens).toBe(est(200))
  })

  it('空会话（无事件）⇒ 全 0（空首条 system 不产生开销），分项是空对象不是 0', () => {
    expect(measureSessionTokens([], est)).toEqual({
      logRevision: 0,
      baseline: { kind: 'estimated', tokens: 0 },
      surfaceDeltaTokens: 0,
      totalTokens: 0,
      surfaceTokens: 0,
      overhead: {},
    })
  })
})
