/**
 * 定价表与成本（`spec/pricing.md`，`G8-30` 第 2+3 段）：**配置驱动的成本**，不是内置价格表。
 *
 * **为什么是配置而不是内置表**（`spec/budget.md:151` 的既有裁定）：价格随 provider / 地区 / 折扣变，
 * 内置即过期，且本仓禁止「没有消费方不铺空壳」——没配定价时**整块成本不出现**，而不是显示 `0`。
 *
 * 两条口径在这里被钉住：
 * ① **缺账不当 0**：无定价的模型（含「日志里没有模型身份」的老日志）**如实单列**，不进合计；
 * ② **缓存命中是 prompt 的子集**（OpenAI 兼容语义：`cachedTokens ⊆ promptTokens`）⇒ 命中部分按命中价、
 *    其余按输入价；配置没声明命中价时**按输入价算**（不假设折扣）。`reasoningTokens` 是 completion 的
 *    子集，已含在 `completionTokens` 里 ⇒ **不重复计价**。
 *
 * 纯读侧：只吃事件序列 + 一张表，**不落第二份快照**（与 `sumUsage` 同一条纪律）。
 */
import type { SessionEvent } from './event/schema.ts'

/** 每百万 token 的单价（币种由 `PricingTable.currency` 声明；本模块**不做换算**）。 */
export interface ModelPrice {
  /** 输入（未命中缓存那部分）单价 / 百万 token。 */
  promptPerMillion: number
  /** 输出单价 / 百万 token。 */
  completionPerMillion: number
  /**
   * 缓存命中的输入单价 / 百万 token。
   * **缺省 ⇒ 与 `promptPerMillion` 同价**（不假设折扣——宁可算高，不凭空算低）。
   */
  cachedPromptPerMillion?: number
}

export interface PricingTable {
  /** 货币代码（报告里**原样回显**，不换算）。 */
  currency: string
  /** `model` → 单价。没有条目的模型 = **未定价**。 */
  models: Record<string, ModelPrice>
}

const DEFAULT_CURRENCY = 'USD'

function 单价(值: unknown, 谁: string): number {
  if (typeof 值 !== 'number' || !Number.isFinite(值) || 值 < 0) {
    throw new Error(`${谁} 要是 ≥ 0 的有限数（收到 ${JSON.stringify(值)}）——坏值 fail loud，不静默当有效值`)
  }
  return 值
}

/**
 * 用户配置值 → 定价表。**没配 ⇒ undefined**（调用方据此**整块不显示成本**）。
 * 形状不对 / 有坏项 ⇒ **throw**（静默吞掉坏项会让成本算错得无声无息）。
 */
export function pricingTableFrom(value: unknown, currency: string = DEFAULT_CURRENCY): PricingTable | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('pricing.models 要是对象（`{ "<模型名>": { promptPerMillion, completionPerMillion } }`）')
  }
  const models: Record<string, ModelPrice> = {}
  for (const [model, raw] of Object.entries(value as Record<string, unknown>)) {
    if (model.trim() === '') throw new Error('pricing.models 里有空模型名')
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error(`pricing.models["${model}"] 要是对象`)
    }
    const r = raw as Record<string, unknown>
    const promptPerMillion = 单价(r.promptPerMillion, `pricing.models["${model}"].promptPerMillion`)
    const completionPerMillion = 单价(r.completionPerMillion, `pricing.models["${model}"].completionPerMillion`)
    const cached =
      r.cachedPromptPerMillion === undefined
        ? undefined
        : 单价(r.cachedPromptPerMillion, `pricing.models["${model}"].cachedPromptPerMillion`)
    models[model] = {
      promptPerMillion,
      completionPerMillion,
      ...(cached !== undefined ? { cachedPromptPerMillion: cached } : {}),
    }
  }
  if (Object.keys(models).length === 0) return undefined
  return { currency, models }
}

/** 一轮 usage 的费用（见文件头两条口径）。`G7-31` 的成本预算也用它（同一份口径，不另写一套）。 */
export function usageCost(price: ModelPrice, u: { promptTokens: number; cachedTokens?: number; completionTokens: number }): number {
  // 防御：provider 若报出 cached > prompt（不一致），按 prompt 封顶，别凭空多收。
  const cached = Math.min(Math.max(u.cachedTokens ?? 0, 0), u.promptTokens)
  const billablePrompt = u.promptTokens - cached
  const cachedRate = price.cachedPromptPerMillion ?? price.promptPerMillion
  return (
    (billablePrompt / 1_000_000) * price.promptPerMillion +
    (cached / 1_000_000) * cachedRate +
    (u.completionTokens / 1_000_000) * price.completionPerMillion
  )
}

/** 某个模型（或「未知身份」档）的聚合用量。 */
export interface CostUsage {
  /** 模型名；`undefined` = **日志里没有模型身份**（本字段落地前的老日志且无切换记录）。 */
  model?: string
  requests: number
  promptTokens: number
  cachedTokens: number
  completionTokens: number
}

export interface CostLine extends CostUsage {
  /** 该模型的费用（`unpriced` 里的行没有这个字段——它们没价可算）。 */
  cost: number
}

export interface CostBreakdown {
  currency: string
  /** 只含**有定价**的轮：无定价的模型不进合计（缺账不当 0）。 */
  total: number
  /** 有定价的模型逐项（按费用降序）。 */
  byModel: CostLine[]
  /** **无定价**的档（含未知身份）——如实单列，供使用者判断「这个合计少算了什么」。 */
  unpriced: CostUsage[]
}

/**
 * 事件序列 → 成本拆分。模型归属规则：`message/assistant.model` **优先**（`G8-30` 第 1 段落盘，
 * 含 `before/request` 决策点改写）；老日志没有它 ⇒ 回落到**它之前最后一条** `session/model-changed`
 * （`spec/session-model.md` 决策 1 的派生规则）；两者都没有 ⇒ 「未知身份」档。
 */
export function costForEvents(events: readonly SessionEvent[], table: PricingTable): CostBreakdown {
  let 当前会话模型: string | undefined
  const 用量 = new Map<string | undefined, CostUsage>()
  for (const e of events) {
    if (e.type === 'session/model-changed') {
      当前会话模型 = e.model
      continue
    }
    if (e.type !== 'message/assistant' || !e.usage) continue // 没账就没账，不编造
    const model = e.model ?? 当前会话模型
    const 行 = 用量.get(model) ?? {
      ...(model !== undefined ? { model } : {}),
      requests: 0,
      promptTokens: 0,
      cachedTokens: 0,
      completionTokens: 0,
    }
    行.requests += 1
    行.promptTokens += e.usage.promptTokens
    行.cachedTokens += e.usage.cachedTokens ?? 0
    行.completionTokens += e.usage.completionTokens
    用量.set(model, 行)
  }

  const byModel: CostLine[] = []
  const unpriced: CostUsage[] = []
  for (const [model, u] of 用量) {
    const price = model !== undefined ? table.models[model] : undefined
    if (price === undefined) {
      unpriced.push(u)
      continue
    }
    byModel.push({ ...u, cost: usageCost(price, u) })
  }
  byModel.sort((a, b) => b.cost - a.cost)
  return {
    currency: table.currency,
    total: byModel.reduce((s, l) => s + l.cost, 0),
    byModel,
    unpriced,
  }
}

/** 金额 → 报告文本（足够精度 + 去尾零；`0.1` 这种别被浮点写成 `0.10000000000000001`）。 */
export function formatAmount(value: number): string {
  const s = value.toFixed(6)
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}
