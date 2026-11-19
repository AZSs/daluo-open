/**
 * 记忆的 context 块（**正文 top-N + 常驻索引**）——从 `request-step.ts` 抽出。
 *
 * 抽出来的理由只有一条：request-step 顶在 800 行硬线上（源码预算棘轮），而这段本来就是
 * 一个内聚单元——「这一轮给模型看哪些记忆」。分两段：
 *
 * ① **索引**（`kind: 'memory-index'`，常驻目录）：**全库**一行一条 key，补 ② 的盲区——
 *    词法换个词就零命中，模型于是永远不知道库里还有一条相关的，也就永远不调 recall 工具。
 *    这一段的成本靠**整块逐字去重**兜住：索引只随库变，所以一个会话通常只注入一次。
 * ② **正文**（`kind: 'memory'`，每轮词法 top-N）：本轮提问命中的那几条，正文全给。
 *
 * **顺序不能反**（索引必须在正文**前**）：块去重是「新块是旧块的前缀 ⇒ 不追加」。正文每轮都在变
 * （命中的 key 会累积、本轮可能一条不命中），把索引放在正文**之后**时，「这一轮没命中」会让新块
 * 少掉尾部那段、变成非前缀 ⇒ 每轮白追加一条 `context/injected` 并炸掉前缀缓存。索引在前则
 * 「正文消失」= 尾部缩短 = 前缀关系仍成立。实测踩过（`prompt.test.ts` 的跨轮去重判据）。
 *
 * **口径见 `spec/a4-memory-history.md`「语义召回已撤回」**：索引常驻是向量召回撤掉之后的
 * 替代方向（wave-agent 的 `MEMORY.md` 形状），不引入任何外部服务依赖。
 */
import { MAX_AUTO_MEMORY_SESSION_FACTS, MAX_AUTO_MEMORY_TURN_FACTS, truncateAutoRecallFact, type ContextPart, type RecalledFact } from './context-block.ts'
import { autoRecallQuery, type 候选消息 } from './auto-recall-query.ts'
import { 记忆年龄后缀 } from '../session/memory-facts.ts'

/** 注入侧看到的 ctx 形状（`SchedulerContext` 的一个子集；结构即契约，scheduler 那边多给字段也不影响）。 */
export interface MemoryPartCtx {
  autoRecall?: (query: string) => readonly RecalledFact[]
  autoRecallLimit?: number
  memorySession?: { injected: Set<string>; used: number }
  memoryIndex?: () => string
  /** 命中记账（`P1-g`）：只记**真正注入**的 fresh 条目（跨轮去重后不重复计数）。 */
  recordMemoryHits?: (keys: readonly string[]) => void
}

/**
 * 产出本轮的记忆块（0~2 条）。**有副作用**：命中正文会把 key 记进 `memorySession.injected`
 * 并累加 `used`——重入安全就靠它（重跑时 fresh 为空、块文本不变、不会多追一条 `context/injected`）。
 */
export function memoryContextParts(ctx: MemoryPartCtx, messages: readonly 候选消息[]): ContextPart[] {
  const parts: ContextPart[] = []
  // 索引**先**推（顺序理由见文件头：块去重靠前缀关系）。它**不占 `memorySession.used` 配额**：
  // 那个上限是「一个会话最多让模型读几条正文」，索引是目录、不是正文，混进去会让长会话提前断供。
  const 索引 = ctx.memoryIndex?.() ?? ''
  if (索引 !== '') parts.push({ kind: 'memory-index', text: 索引 })
  const { autoRecall, memorySession } = ctx
  if (autoRecall && memorySession && memorySession.used < MAX_AUTO_MEMORY_SESSION_FACTS) {
    // query 的选法见 `auto-recall-query.ts`。取**折叠态**而不是 `chatMessages`：后者是 wire 形态，
    // 上下文块同样是 `role:'user'` 的字符串但**丢了 `source:'context'`**，从第二个请求起 query 会
    // 变成「日期 + 技能清单 + 工作区」（实测证据与判据都在 `auto-recall-query.ts` 的文件头）。
    const q = autoRecallQuery(messages)
    if (q) {
      // 跨轮去重（先 filter 已注入、再 slice 每轮 limit——防 top-N 全命中不回填）；
      // 累计上限 clamp（used 不超过 MAX_AUTO_MEMORY_SESSION_FACTS，防 off-by-one 超到 limit+room）
      const room = MAX_AUTO_MEMORY_SESSION_FACTS - memorySession.used
      const fresh = autoRecall(q)
        .filter((f) => !memorySession.injected.has(f.key))
        .slice(0, Math.min(ctx.autoRecallLimit ?? MAX_AUTO_MEMORY_TURN_FACTS, room))
      if (fresh.length > 0) {
        for (const f of fresh) {
          memorySession.injected.add(f.key)
          memorySession.used += 1
        }
        // 按条截断（不是只靠整块 4000 从尾部砍）：一条超长记忆不该把同块的其它条挤掉。
        // 年龄后缀（`G4-53`）：打分里时间不参与，只给 `key: content` 时「三个月的约定」和「昨天的」
        // 在模型眼里一样新；粒度到天（会话内同 key 只注入一次 ⇒ 块文本恒定，不新增 context/injected）。
        parts.push({ kind: 'memory', text: fresh.map((f) => `- ${f.key}: ${truncateAutoRecallFact(f.content)}${记忆年龄后缀(f)}`).join('\n') })
        // `P1-g`：这些条目**真进了本轮上下文**⇒ 记一次命中（排序的「最近被用到」由此而来）。
        // 记账是遥测：直接调用方的实现万一抛错，也不能让注入失败。
        try {
          ctx.recordMemoryHits?.(fresh.map((f) => f.key))
        } catch {
          /* 吞：同上 */
        }
      }
    }
  }
  return parts
}
