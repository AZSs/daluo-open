import { describe, expect, it } from 'vitest'

import { contextItems, costItems, type UsageFacts } from '../src/tui/usage-panel.ts'

/**
 * 刀25 的判据：`/cost` 与 `/context` 两个**读数**面板摆几行、缺数据时说什么。
 *
 * 这里判的是「诚实」而不只是「有输出」：没配定价**不出现金额行但要说明为什么**、没跑过轮**不出现
 * 压力行而不是写 0**、有轮次没带 usage **要说出来**（否则合计看着像个完整账）、日志残尾**要标**。
 */

function 账(改: Partial<UsageFacts> = {}): UsageFacts {
  return {
    累计: { requests: 1, withUsage: 1, promptTokens: 1000, completionTokens: 200, totalTokens: 1200 },
    残尾: false,
    定价已配: false,
    ...改,
  }
}

const 找行 = (items: { label: string; describe: string }[], label: string): string | undefined =>
  items.find((i) => i.label === label)?.describe

describe('`/cost` 面板（刀25）', () => {
  it('★ 没配定价：**不出现金额行**，且 note 说清是「没配定价表」而不是 0', () => {
    const r = costItems(账())
    expect(找行(r.items, '本会话费用'), '没配定价就没有金额这一行（不写 0）').toBeUndefined()
    expect(r.note).toContain('没配定价表')
    expect(r.note).toContain('只报 token')
  })

  it('★ 配了定价但一轮都没账：金额行还是不出现，理由换成「还没有可计价的账」', () => {
    const r = costItems(账({ 定价已配: true, 累计: { requests: 2, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 } }))
    expect(找行(r.items, '本会话费用')).toBeUndefined()
    expect(r.note).toContain('还没有可计价的账')
  })

  it('有费用时金额行走 `daluo usage` 那一份 `formatCost`（含按模型明细与未定价脚注）', () => {
    const r = costItems(账({
      定价已配: true,
      // `CostBreakdown` 里每一行都带**用量**（不只是费用）——`formatCost` 只印费用与模型名，
      // 但字面量得是合法形状，否则测的是类型错误而不是面板行为。
      费用: {
        currency: 'USD',
        total: 1.5,
        byModel: [{ model: 'm-1', requests: 1, promptTokens: 5, cachedTokens: 0, completionTokens: 5, cost: 1.5 }],
        unpriced: [{ model: '贵模型', requests: 2, promptTokens: 0, cachedTokens: 0, completionTokens: 0 }],
      },
    }))
    const 行 = 找行(r.items, '本会话费用')
    expect(行).toContain('1.5')
    expect(行).toContain('m-1')
    expect(行, '未定价的档必须出现（合计少算了什么看得见）').toContain('未定价 2 轮（贵模型）')
  })

  it('累计行：prompt/completion/合计 + 有账才算的缓存命中与思维链', () => {
    const r = costItems(账({
      累计: { requests: 3, withUsage: 3, promptTokens: 10_000, completionTokens: 500, totalTokens: 10_500, cachedTokens: 8000, reasoningTokens: 300 },
    }))
    const 行 = 找行(r.items, '累计 token') ?? ''
    expect(行).toContain('↑10k')
    expect(行).toContain('↓500')
    expect(行, '10.5k 按 formatTokens 的规矩进位到 11k（k≥10 取整）').toContain('= 11k')
    expect(行, 'k<10 保留一位小数（formatTokens 的规矩）').toContain('缓存命中 8.0k (80%)')
    expect(行).toContain('思维链 300')
  })

  it('★ 缓存：一轮都没报就**不出现**命中率（不伪造 0%）；prompt 为 0 也不算（分母是 0）', () => {
    expect(找行(costItems(账()).items, '累计 token')).not.toContain('缓存命中')
    const 零 = costItems(账({ 累计: { requests: 1, withUsage: 1, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 5 } }))
    expect(找行(零.items, '累计 token')).not.toContain('缓存命中')
  })

  it('★ 缺账要说出来：`withUsage < requests` 时把「几轮没带 usage」写进那一行', () => {
    const r = costItems(账({ 累计: { requests: 4, withUsage: 2, promptTokens: 10, completionTokens: 1, totalTokens: 11 } }))
    expect(找行(r.items, '轮次')).toContain('4 轮（其中 2 轮没带 usage')
    const 全有 = costItems(账({ 累计: { requests: 2, withUsage: 2, promptTokens: 10, completionTokens: 1, totalTokens: 11 } }))
    expect(找行(全有.items, '轮次')).toBe('2 轮（都有账）')
  })

  it('★ 当前压力：没有就不给那一行（不写 0）；有就给 core 的那一整行读数', () => {
    expect(找行(costItems(账()).items, '当前压力')).toBeUndefined()
    const r = costItems(账({
      压力: { logRevision: 7, baseline: { kind: 'usage', tokens: 5000 }, surfaceDeltaTokens: 120, totalTokens: 6200, surfaceTokens: 5200 },
    }))
    expect(找行(r.items, '当前压力')).toContain('6200')
  })

  it('★ 残尾要标：末行是物理残行时 note 里说明「这一份账少那一条」', () => {
    expect(costItems(账({ 残尾: true })).note).toContain('残行')
    expect(costItems(账()).note).not.toContain('残行')
  })

  it('note 一律写清口径（累计与当前压力不是同一个数）', () => {
    expect(costItems(账()).note).toContain('口径')
    expect(costItems(账()).note).toContain('当前压力')
  })
})

describe('`/context` 面板（刀25）', () => {
  it('★ 三个口径摆在一起：窗口 / 当前压力 / 上一轮实测（各自写明是什么）', () => {
    const r = contextItems({
      窗口: 128_000,
      保留: { messages: 40, tokens: 20_000 },
      压力: { logRevision: 7, baseline: { kind: 'estimated', tokens: 100 }, surfaceDeltaTokens: 0, totalTokens: 3000, surfaceTokens: 2900 },
      上一轮: 2500,
    })
    expect(找行(r.items, '窗口')).toContain('128k')
    expect(找行(r.items, '当前压力')).toContain('3000')
    expect(找行(r.items, '上一轮实测'), '实测那一行要写明它是上一次请求返回的 promptTokens').toContain('promptTokens')
    expect(找行(r.items, '压缩保留窗口')).toBe('最近 40 条 / 20k token')
  })

  it('★ 还没跑过轮：不出现「上一轮实测」，note 说明「跑一轮才有」而不是拿估算顶上去', () => {
    const r = contextItems({ 窗口: 128_000, 保留: { messages: 40, tokens: 20_000 } })
    expect(找行(r.items, '上一轮实测')).toBeUndefined()
    expect(r.note).toContain('跑一轮才有')
    expect(找行(r.items, '当前压力'), '压力也读不到时同样不给这一行').toBeUndefined()
    expect(r.note).toContain('当前压力读不到')
  })

  it('note 说明两个数会不一样（实测是那一刻的、压力是现在锚定过的），并指向 spec', () => {
    const r = contextItems({ 窗口: 128_000, 保留: { messages: 40, tokens: 20_000 }, 上一轮: 100 })
    expect(r.note).toContain('不一样')
    expect(r.note).toContain('spec/token-meter.md')
  })
})
