/**
 * **记忆召回与排序**（`P1-g` 从 `memory.ts` 抽出）：纯函数，只依赖投影状态（`MemoryState`），不碰日志 IO。
 *
 * 为什么单独一个文件：`memory.ts` 顶着 800 行源码红线；召回/排序是**只读**的一整块，抽出来之后
 * 判据可以直接喂「构造的状态」跑，不必先造一份 MemoryLog。
 *
 * 排序第三维（`P1-g`）：**命中次数 + 最近命中时刻**（全部派生自 `memory/hit` 事件的重放，
 * 没有进程内计数器）——乘法叠加在「相关度 × 置信度」上，只调整已相关条目之间的次序。
 */
import { splitQueryTerms } from '@daluo/core/internal'
import type { MemoryFact, MemoryState, MemoryType, PersonaFilter } from './memory.ts'

/**
 * 事实当前是否有效（对齐 Tianshu isCurrentEntry）：未封口（validTo 未过期）、未被取代、未 invalidate。
 * 召回默认只返回 current 叶子；失效用封口不删除（invalidate-don't-delete）。
 */
/** 命中次数加成权重（`P1-g`）：`log1p(hits) × 0.5`——饱和增长，别让一条老热门永久霸榜。 */
export const MEMORY_HITS_WEIGHT = 0.5
/** 时效加成权重（`P1-g`）：未命中过 = 0；`lastHitAt` 越久远越低（指数衰减）。 */
export const MEMORY_RECENCY_WEIGHT = 1
/** 时效衰减的半衰期（天）：45 天前的命中仍有一半加成（与留存分的直觉同量级，见 maintenance.ts）。 */
export const MEMORY_RECENCY_HALF_LIFE_DAYS = 45

/**
 * **命中/时效加成**（`P1-g`，spec/a4-memory.md 演进「命中与时效」）：召回排序的第三维。
 *
 * 输入全部**派生自事件**（`memory/hit` 折叠出的 `hits`/`lastHitAt`）：重放同值、无进程内计数器。
 * 口径：`log1p(命中次数) × 0.5 + exp(-ln2 × 距今/45天) × 1`（45 天折半）——「常被用到」与「最近被用到」各自单调，
 * 从不命中 ⇒ 0（旧日志零迁移）。乘法叠加（`base × (1 + boost)`）：相关度为 0 的条目永远进不了结果，
 * 加成只调整**已相关**条目之间的次序。
 */
export function memoryRecencyBoost(fact: Pick<MemoryFact, 'hits' | 'lastHitAt'>, now: number): number {
  const 命中加成 = Math.log1p(fact.hits ?? 0) * MEMORY_HITS_WEIGHT
  if (fact.lastHitAt === undefined) return 命中加成
  const 距今天 = Math.max(0, now - fact.lastHitAt) / 86_400_000
  // **真半衰期**：45 天整 ⇒ 折半（`exp(-ln2 · age / 45)`；写成 `exp(-age/45)` 是「时间常数」不是半衰期）
  return 命中加成 + Math.exp((-Math.LN2 * 距今天) / MEMORY_RECENCY_HALF_LIFE_DAYS) * MEMORY_RECENCY_WEIGHT
}

export function isCurrentFact(fact: MemoryFact, now = Date.now()): boolean {
  if (fact.validTo !== undefined && fact.validTo <= now) return false
  if (fact.supersededBy !== undefined) return false
  if (fact.invalidatedAt !== undefined) return false
  return true
}


/** 一条记忆对当前人格视图是否可见（口径见 `PersonaFilter`）。 */
export function personaVisible(
  fact: Pick<MemoryFact, 'persona'>,
  filter: PersonaFilter | undefined,
): boolean {
  if (filter === undefined) return true
  return fact.persona === undefined || fact.persona === filter.persona
}


/**
 * 纯召回（`P1-g` 从 `MemoryLog` 抽出的实现）：给投影状态 + query 就返回命中。
 * 抽出的理由：memory.ts 顶在 800 行红线上；这些函数本身只依赖 `MemoryState`（不碰日志 IO）。
 */
export function recallFacts(
  state: MemoryState,
  query: string,
  memoryType?: MemoryType,
  includeHistory = false,
  personaFilter?: PersonaFilter,
): MemoryFact[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return [...state.facts.values()]
      .filter((f) => (memoryType === undefined || f.memoryType === memoryType) && (includeHistory || isCurrentFact(f)) && personaVisible(f, personaFilter) && (f.key.toLowerCase().includes(q) || f.content.toLowerCase().includes(q)))
      .sort((a, b) => a.seq - b.seq)
  }

/**
 * 相关性排序（`P1-g` 从 `MemoryLog` 抽出）：key 精确 > 前缀 > 子串 > content 命中；再叠加词元/bigram
 * 重叠 × 置信度 ×（1 + 命中/时效加成）。返回按分降序 + seq 稳定序的全部命中（上限/截断由调用方做）。
 */
export function rankedFacts(
  state: MemoryState,
  query: string,
  memoryType?: MemoryType,
  includeHistory = false,
  personaFilter?: PersonaFilter,
  opts: { now?: number } = {},
): MemoryFact[] {
    const 当前时刻 = opts.now ?? Date.now()
    const q = query.trim().toLowerCase()
    if (!q) return []
    const terms = splitQueryTerms(q)
    const scored: { f: MemoryFact; score: number }[] = []
    for (const f of state.facts.values()) {
      if (memoryType !== undefined && f.memoryType !== memoryType) continue // 类型过滤
      if (!includeHistory && !isCurrentFact(f)) continue // 默认只返回 current 叶子
      if (!personaVisible(f, personaFilter)) continue // 人格记忆隔离
      const k = f.key.toLowerCase()
      const c = f.content.toLowerCase()
      let score = 0
      if (k === q) score += 10
      else if (k.startsWith(q)) score += 9
      else if (k.includes(q)) score += 8
      if (c.includes(q)) score += 3 // 整句直接命中 content
      for (const t of terms) {
        if (k.includes(t)) score += 2
        else if (c.includes(t)) score += 1
      }
      // `P1-g`：相关度 × 置信度 ×（1 + 命中/时效加成）——乘法口径与 confidence 一致；
      // 加成只在**同等相关度**上起作用，不会让「不相关但常被用」的条目挤进结果（score 0 仍不进）。
      if (score > 0) scored.push({ f, score: score * f.confidence * (1 + memoryRecencyBoost(f, 当前时刻)) })
    }
    return scored.sort((a, b) => (b.score - a.score) || (a.f.seq - b.f.seq)).map((s) => s.f)
  }
