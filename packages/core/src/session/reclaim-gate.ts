/**
 * reclaim 闸（spec/compaction.md 演进「回收必须大于重建成本」，G1-32）。
 *
 * **缺陷对象**：`compactSession` 此前**无条件提交**候选——哪怕这次压缩只回收几百 token（甚至让输入变长），
 * 历史头照样被重写，而历史头一改，**热前缀缓存全失效**（`spec/llm-transport.md` 缓存节实测：前缀中间
 * 改一个词 ⇒ 命中 0）。参考实现 Tianshu `compact/reclaim-estimate.ts:1-16` 记的正是这类事故：
 * session `2c1186f5` 里若干次重写只回收 617–1,701 token，却每次炸掉 20 万 token 的暖前缀。
 *
 * **闸的位置**：候选产出之后、历史替换之前（摘要那次调用已经付过钱了——但不能因为付过钱就**再赔**一次
 * 缓存重建：付掉的是小钱，负收益是持续的大钱）。不合格 ⇒ 原样保留、等下个边界再试。
 *
 * **口径**：token 数一律走 `context-budget` 的估算（与压缩阈值**同一个估算器**）——不引第二套数字，
 * 更不用消息条数/裸字符数当判据。
 */

/** 绝对地板（token）：回收不到这个量，不值得炸一次暖前缀。 */
export const MIN_RECLAIM_TOKENS = 2_000

/** 相对地板（回收 / 原量）：长上下文里 2k 只是九牛一毛，占比太小同样不值。 */
export const MIN_RECLAIM_RATIO = 0.05

export interface ReclaimEstimate {
  beforeTokens: number
  afterTokens: number
  /** 原量 − 新量（**可以为负**：候选可能让输入变长）。 */
  reclaimedTokens: number
  /** 回收 / 原量（没有回收时夹到 0，不报负数比例）。 */
  reclaimRatio: number
  /** 候选与原文是否有实质差异（无差异的候选永远不该提交）。 */
  changed: boolean
}

export type ReclaimSkipReason = 'unchanged' | 'no-reclaim' | 'below-reclaim-floor' | 'cooling-down'
export type ReclaimCommitReason = 'reclaim-above-floor' | 'reclaim-cache-cold' | 'forced'

/**
 * 服务端前缀缓存的存活期（`G1-57`）——**保守取 5 分钟**。
 *
 * 为什么保守取 5min 而不是等一小时再动手：5min 是 Anthropic 系短 TTL 的下界（上游按 60min 判「必然过期」，
 * 那是最宽的一档）。宁可把场景当「热」（继续守地板，代价是少清几次），也不轻易越地板去炸一个还热的前缀。
 */
export const SERVER_CACHE_WINDOW_MS = 5 * 60_000

/**
 * 前缀缓存还热吗。**无从得知（没有 assistant 消息 / 时钟读不出）⇒ 按「热」处理**
 * —— 保守方向永远是「不动地板」，因为越地板的代价是炸前缀。
 */
export function prefixCacheCold(sinceLastAssistantMs: number | undefined, windowMs = SERVER_CACHE_WINDOW_MS): boolean {
  if (sinceLastAssistantMs === undefined) return false
  return sinceLastAssistantMs > windowMs
}

export interface ReclaimVerdict {
  commit: boolean
  reason: ReclaimSkipReason | ReclaimCommitReason
}

export function estimateReclaim(beforeTokens: number, afterTokens: number, changed: boolean): ReclaimEstimate {
  const reclaimedTokens = beforeTokens - afterTokens
  return {
    beforeTokens,
    afterTokens,
    reclaimedTokens,
    reclaimRatio: beforeTokens > 0 && reclaimedTokens > 0 ? reclaimedTokens / beforeTokens : 0,
    changed,
  }
}

/**
 * 候选能不能替换历史。
 *
 * - **没变**：永不提交，连 `force` 也不行（提交它只会抬基线、动压缩标记，收益零）；
 * - **`force`**（紧急：撞窗口 400 恢复 / 溢出重试）：越过两个地板提交任何**确实变小**的候选——
 *   替代方案是 API 直接失败，那时谈"值不值"没意义；
 * - 否则 **两个地板都要过**（绝对的 + 相对的）。
 */
export function shouldCommitReclaim(
  estimate: ReclaimEstimate,
  opts: { force: boolean; cacheCold?: boolean },
): ReclaimVerdict {
  if (!estimate.changed) return { commit: false, reason: 'unchanged' }
  if (estimate.reclaimedTokens <= 0) return { commit: false, reason: 'no-reclaim' }
  if (opts.force) return { commit: true, reason: 'forced' }
  // **绝对地板**永远要过：回收不到 2k token，连一次摘要调用的钱都不值（与缓存冷热无关）。
  if (estimate.reclaimedTokens < MIN_RECLAIM_TOKENS) return { commit: false, reason: 'below-reclaim-floor' }
  // **相对地板**只在「缓存还热」时守（G1-57）：热的时候重写历史 = 炸暖前缀，回收量占比太小就是负收益；
  // 冷的时候前缀反正要重建（`spec/llm-transport.md` 的缓存节），那次重建不是我们这次清理造成的 ⇒ 纯收益。
  if (estimate.reclaimRatio < MIN_RECLAIM_RATIO) {
    // 只差相对地板这一条：冷 ⇒ 放行（且**在判决里说明白**：这次是靠「缓存已冷」过的，不是回收量够大）
    if (opts.cacheCold === true) return { commit: true, reason: 'reclaim-cache-cold' }
    return { commit: false, reason: 'below-reclaim-floor' }
  }
  return { commit: true, reason: 'reclaim-above-floor' }
}


/**
 * **拒绝后的跨轮冷却**（`spec/compaction.md` 演进；工作流② 自审后续「拒绝无跨轮冷却」）。
 *
 * **缺陷对象**：闸拒了之后**下一轮还会再试**，而摘要那次 LLM 调用是**在闸之前**付的
 * （候选必须先产出才能估回收量）⇒ 每轮白烧一次。实测 4 轮里 3 次白烧。
 *
 * **门槛为什么是「又长了一层绝对地板」**（而不是拍一个「冷却 N 轮」）：判据是**可解释的数字**——
 * 上次拒绝时历史 `beforeTokens`，只有历史又长了**相当于一层 `MIN_RECLAIM_TOKENS`** 的量，
 * 「再回收一次就能过地板」才成为可能；在那之前再试只会得到同一个判决。
 * 数据来自 `compaction/reclaim` 事件里已经落了的那四个数字（先做的「裁决留痕」正好在这里兑现），
 * **不需要新状态**（原则①：能从日志推出的就别另存）。
 *
 * **`commit` 不冷却**；`force` 通道（紧急恢复）**绕过冷却**——那时替代方案是 API 直接失败。
 */
export const RECLAIM_COOLDOWN_GROWTH_TOKENS = MIN_RECLAIM_TOKENS

export interface ReclaimCooldownInput {
  /** 上一条 `compaction/reclaim` 的裁决（没有 ⇒ 不冷却）。 */
  last: { committed: boolean; beforeTokens: number; seq: number } | undefined
  /** 现在这份历史的规模（**同一套估算器**）。 */
  currentTokens: number
  /** 门槛：历史至少又长了这么多 token 才值得再付一次摘要调用。 */
  growthTokens?: number
  /** 紧急通道——绕过冷却。 */
  force?: boolean
}

export type ReclaimCooldown =
  | { cooling: false }
  | { cooling: true; untilTokens: number; sinceSeq: number }

/** 现在该不该**连试都不试**（试 = 先付一次摘要调用）。纯函数。 */
export function reclaimCooldown(input: ReclaimCooldownInput): ReclaimCooldown {
  if (input.force === true) return { cooling: false }
  const last = input.last
  if (last === undefined || last.committed) return { cooling: false }
  const growth = input.growthTokens ?? RECLAIM_COOLDOWN_GROWTH_TOKENS
  const untilTokens = last.beforeTokens + growth
  return input.currentTokens >= untilTokens
    ? { cooling: false }
    : { cooling: true, untilTokens, sinceSeq: last.seq }
}
