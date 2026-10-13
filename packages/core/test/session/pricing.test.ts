import { describe, expect, it } from 'vitest'

import { costForEvents, pricingTableFrom, type PricingTable } from '../../src/session/pricing.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 定价表 + 成本（`spec/pricing.md`，`G8-30` 第 2+3 段）：**配置驱动的成本**，不是内置价格表。
 *
 * 两条纪律在这里被钉住：① **缺账不当 0**（无定价的模型如实单列，不摊进合计）；
 * ② **缓存命中是 prompt 的子集**（`cachedTokens ⊆ promptTokens`），命中部分按命中价、其余按输入价——
 * 当 0 全价（`G8-04` 的口径：只统计有账的，不伪造）。
 */

const TS = '2026-10-13T00:00:00.000Z'
let n = 0
function asst(usage: { promptTokens: number; completionTokens: number; cachedTokens?: number }, model?: string): SessionEvent {
  n += 1
  return {
    sessionId: 's', seq: n, ts: TS, type: 'message/assistant',
    content: [{ type: 'text', text: 'x' }],
    usage,
    ...(model !== undefined ? { model } : {}),
  } as SessionEvent
}
function modelChanged(model: string): SessionEvent {
  n += 1
  return { sessionId: 's', seq: n, ts: TS, type: 'session/model-changed', model } as SessionEvent
}

/** 1.0 / 2.0 / 0.1 每百万 token——数值整除，便于逐项核对。 */
const TABLE: PricingTable = {
  currency: 'USD',
  models: { 'm-1': { promptPerMillion: 1, completionPerMillion: 2, cachedPromptPerMillion: 0.1 } },
}

describe('pricingTableFrom（用户配置 → 表）', () => {
  it('没配 ⇒ undefined（**不显示成本**，而不是显示 0）', () => {
    expect(pricingTableFrom(undefined)).toBeUndefined()
    expect(pricingTableFrom({})).toBeUndefined()
  })

  it('合法表原样收下；币种缺省 USD', () => {
    const t = pricingTableFrom({ 'm-1': { promptPerMillion: 1, completionPerMillion: 2 } })
    expect(t).toEqual({ currency: 'USD', models: { 'm-1': { promptPerMillion: 1, completionPerMillion: 2 } } })
    expect(pricingTableFrom({ 'm-1': { promptPerMillion: 1, completionPerMillion: 2 } }, 'CNY')?.currency).toBe('CNY')
  })

  it('坏值 **fail loud**（不许静默当有效值：那会把成本算错得不声不响）', () => {
    expect(() => pricingTableFrom('nope')).toThrow(/对象/)
    expect(() => pricingTableFrom({ 'm-1': { promptPerMillion: -1, completionPerMillion: 2 } })).toThrow(/promptPerMillion/)
    expect(() => pricingTableFrom({ 'm-1': { promptPerMillion: 1 } })).toThrow(/completionPerMillion/)
    expect(() => pricingTableFrom({ 'm-1': { promptPerMillion: Number.NaN, completionPerMillion: 2 } })).toThrow(/promptPerMillion/)
    expect(() => pricingTableFrom({ '': { promptPerMillion: 1, completionPerMillion: 2 } })).toThrow(/空模型名/)
  })
})

describe('costForEvents（读侧成本，纯函数）', () => {
  it('★ 逐项计价：命中部分走命中价，其余走输入价，输出走输出价', () => {
    const breakdown = costForEvents(
      [asst({ promptTokens: 1_000_000, cachedTokens: 400_000, completionTokens: 500_000 }, 'm-1')],
      TABLE,
    )
    // 0.6*1.0 + 0.4*0.1 + 0.5*2.0 = 0.6 + 0.04 + 1.0
    expect(breakdown.total).toBeCloseTo(1.64, 10)
    expect(breakdown.byModel).toHaveLength(1)
    expect(breakdown.byModel[0]?.model).toBe('m-1')
    expect(breakdown.currency).toBe('USD')
    expect(breakdown.unpriced).toEqual([])
  })

  it('没声明命中价 ⇒ 命中按**输入价**算（不假设折扣）', () => {
    const t: PricingTable = { currency: 'USD', models: { x: { promptPerMillion: 1, completionPerMillion: 0 } } }
    const b = costForEvents([asst({ promptTokens: 1_000_000, cachedTokens: 1_000_000, completionTokens: 0 }, 'x')], t)
    expect(b.total).toBeCloseTo(1, 10)
  })

  it('★ 无定价的模型**如实单列**（`unpriced`），不进合计、不摊成 0', () => {
    const b = costForEvents(
      [asst({ promptTokens: 10, completionTokens: 1 }, 'm-1'), asst({ promptTokens: 500, completionTokens: 90 }, '贵模型')],
      TABLE,
    )
    expect(b.byModel.map((l) => l.model)).toEqual(['m-1'])
    expect(b.unpriced).toEqual([{ model: '贵模型', requests: 1, promptTokens: 500, cachedTokens: 0, completionTokens: 90 }])
    expect(b.total).toBeCloseTo((10 / 1e6) * 1 + (1 / 1e6) * 2, 12)
  })

  it('模型归属：`event.model` 优先；旧日志回落到**它之前最后一条** `session/model-changed`；都没有 ⇒ 单列未知档', () => {
    const b = costForEvents(
      [
        modelChanged('m-1'),
        asst({ promptTokens: 1_000_000, completionTokens: 0 }), // 旧日志：无 event.model ⇒ 回落 m-1
        asst({ promptTokens: 0, completionTokens: 1_000_000 }, 'm-1'),
      ],
      TABLE,
    )
    expect(b.byModel[0]?.requests).toBe(2)
    expect(b.total).toBeCloseTo(1 + 2, 10)

    const 无身份 = costForEvents([asst({ promptTokens: 5, completionTokens: 5 })], TABLE)
    expect(无身份.byModel).toEqual([])
    expect(无身份.unpriced).toEqual([{ requests: 1, promptTokens: 5, cachedTokens: 0, completionTokens: 5 }])
    expect(无身份.total).toBe(0)
  })

  it('没有 usage 的轮不计价（缺账不当 0 的另一面：没账就没账）', () => {
    n += 1
    const 无账 = { sessionId: 's', seq: n, ts: TS, type: 'message/assistant', content: [{ type: 'text', text: 'x' }] } as SessionEvent
    const b = costForEvents([无账], TABLE)
    expect(b.byModel).toEqual([])
    expect(b.unpriced).toEqual([])
    expect(b.total).toBe(0)
  })
})
