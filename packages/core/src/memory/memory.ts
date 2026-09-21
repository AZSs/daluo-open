/**
 * 项目记忆（spec/a4-memory.md）：跨会话项目级记忆——agent 记项目约定/知识，后续会话检索复用。
 * 三原则①自洽延伸：项目记忆真相 = 项目级 append-only JSONL（<cwd>/.daluo/memory.jsonl，memory log）
 * 的 fold 投影 key→latest——不是会话日志（无 sessionId），同是「JSONL append-only 唯一真相 + fold 推导」。
 * 契约独立于 SessionEvent（项目级语义与会话真相分离，会话契约防线不动）。
 */
import { z } from 'zod'
import { appendEventLine, loadEventLines } from '../session/storage/log-io.ts'
import { scrubMemoryText } from './scrub.ts'

/** 记忆类型（对齐 claudecode：user/feedback/project/reference——记忆来源类别，非内容类型）。 */
export type MemoryType = 'user' | 'feedback' | 'project' | 'reference'
export const MEMORY_TYPES: readonly MemoryType[] = ['user', 'feedback', 'project', 'reference'] as const
/** 缺省类型：既有 flat 事件（无 memoryType）归 project（零迁移）。 */
export const DEFAULT_MEMORY_TYPE: MemoryType = 'project'

/** 记忆来源（对齐 Tianshu：manual/auto/dream/consolidation）。 */
export type MemorySource = 'manual' | 'auto' | 'dream' | 'consolidation'
export const MEMORY_SOURCES: readonly MemorySource[] = ['manual', 'auto', 'dream', 'consolidation'] as const
export const DEFAULT_MEMORY_SOURCE: MemorySource = 'manual'

/** 失效原因（对齐 Tianshu：resolved=问题已解决 / forgotten=用户主动遗忘）。 */
export type MemoryInvalidationReason = 'resolved' | 'forgotten'

/**
 * memory/write：记一条项目记忆（key 语义键；content 正文）。
 * 字段演进（Phase 1 完整对齐）：memoryType（类型）+ confidence（置信度）+ source（来源）+
 * 有效性窗口（validFrom/validTo/supersededBy/invalidatedAt/invalidatedReason，invalidate-don't-delete）。
 */
const MemoryWriteSchema = z.object({
  seq: z.number().int().positive(),
  ts: z.string(),
  type: z.literal('memory/write'),
  key: z.string().min(1, 'memory/write key 不能为空'),
  content: z.string().min(1, 'memory/write content 不能为空'),
  memoryType: z.enum(MEMORY_TYPES).optional(),
  confidence: z.number().min(0).max(1).optional(),
  source: z.enum(MEMORY_SOURCES).optional(),
  validFrom: z.number().optional(),
  validTo: z.number().optional(),
  supersededBy: z.string().optional(),
  invalidatedAt: z.number().optional(),
  invalidatedReason: z.enum(['resolved', 'forgotten']).optional(),
})

/**
 * memory/invalidate：把一条记忆**封口**——`invalidate-don't-delete` 的**写入口**。
 *
 * 为什么单独立一个事件类型而不是「再写一条带 `invalidatedAt` 的 `memory/write`」：fold 的 write 分支是
 * `facts.set(key, {...})`（**整条替换**），复用它就得重发一遍正文——正文一旦被改写，历史就没法审计了。
 * 而「失效」在语义上是**对既有事实的一次标注**，不是一次新写入，故事件只带「标什么 + 为什么标」。
 *
 * `invalidatedAt` 与 `ts` 同时存在且**不是冗余**：`ts` 是**落盘时刻**（日志事实），`invalidatedAt` 是
 * **语义上停止有效的时刻**——两者可以不同（如事后补记一段历史失效），故各自独立记录。
 */
const MemoryInvalidateSchema = z.object({
  seq: z.number().int().positive(),
  ts: z.string(),
  type: z.literal('memory/invalidate'),
  key: z.string().min(1, 'memory/invalidate key 不能为空'),
  reason: z.enum(['resolved', 'forgotten']),
  /** 取代链（可选）：这条记忆被哪个 key 取代——`isCurrentFact` 据此把旧叶子判非 current。 */
  supersededBy: z.string().min(1).optional(),
  invalidatedAt: z.number(),
})

export const MemoryEvent = z.discriminatedUnion('type', [MemoryWriteSchema, MemoryInvalidateSchema])
export type MemoryEventType = z.infer<typeof MemoryEvent>

/** fold 投影出的事实（key → latest；同 key 覆盖更新，历史全事件保留可审计）。 */
export interface MemoryFact {
  key: string
  content: string
  seq: number
  ts: string
  memoryType: MemoryType
  confidence: number
  source: MemorySource
  validFrom?: number
  validTo?: number
  supersededBy?: string
  invalidatedAt?: number
  invalidatedReason?: MemoryInvalidationReason
}

export interface MemoryState {
  facts: Map<string, MemoryFact>
}

export function emptyMemory(): MemoryState {
  return { facts: new Map() }
}

/**
 * 事实当前是否有效（对齐 Tianshu isCurrentEntry）：未封口（validTo 未过期）、未被取代、未 invalidate。
 * 召回默认只返回 current 叶子；失效用封口不删除（invalidate-don't-delete）。
 */
export function isCurrentFact(fact: MemoryFact, now = Date.now()): boolean {
  if (fact.validTo !== undefined && fact.validTo <= now) return false
  if (fact.supersededBy !== undefined) return false
  if (fact.invalidatedAt !== undefined) return false
  return true
}

/**
 * 把单个 memory 事件折叠进投影（原地变异 state）。
 *
 * **契约演进法则**（`spec/a4-memory.md`）：加新 `memory/*` 事件 = ①加 schema ②并进 `MemoryEvent` union
 * ③在此补 `case`（`default` 的 `never` 断言会把漏补变成**编译错**，不靠自觉）④补「旧日志仍能读」的
 * 重放同态测试。**既有事件字段只增不改**（缺字段走缺省 = 零迁移）。
 */
export function foldMemoryEvent(state: MemoryState, event: MemoryEventType): MemoryState {
  switch (event.type) {
    case 'memory/write':
      state.facts.set(event.key, {
        key: event.key,
        content: event.content,
        seq: event.seq,
        ts: event.ts,
        memoryType: event.memoryType ?? DEFAULT_MEMORY_TYPE, // 既有事件无 memoryType → project（零迁移）
        confidence: event.confidence ?? 0.5,
        source: event.source ?? DEFAULT_MEMORY_SOURCE,
        validFrom: event.validFrom,
        validTo: event.validTo,
        supersededBy: event.supersededBy,
        invalidatedAt: event.invalidatedAt,
        invalidatedReason: event.invalidatedReason,
      })
      return state
    case 'memory/invalidate': {
      const target = state.facts.get(event.key)
      // fail loud，与 `tool/result` 找不到 tool-call 同一口径：**失效一条不存在的记忆**是日志级错误，
      // 静默忽略会让「我明明忘了」与「其实没忘」不可区分。
      if (!target) throw new Error(`foldMemory: memory/invalidate 找不到 key '${event.key}'`)
      state.facts.set(event.key, {
        ...target, // 正文与来源**一概保留**（invalidate-don't-delete）
        invalidatedAt: event.invalidatedAt,
        invalidatedReason: event.reason,
        ...(event.supersededBy !== undefined ? { supersededBy: event.supersededBy } : {}),
      })
      return state
    }
    default: {
      // 未来新增 memory/* 类型时，这里会变成**编译错**（never 断言）——不靠自觉补分支。
      const never: never = event
      throw new Error(`foldMemory: 未知 memory 事件类型 ${JSON.stringify(never)}`)
    }
  }
}

/** 全量重放（确定性纯函数）。 */
export function foldMemorySession(events: readonly MemoryEventType[]): MemoryState {
  const state = emptyMemory()
  for (const event of events) foldMemoryEvent(state, event)
  return state
}

// --- JSONL 落盘：IO 纪律走 log-io.ts（与工作区注册表同一份实现，不各持一份） ---

/**
 * MemoryLog：项目记忆的 append→落盘→fold 闭环。
 * append（remember）串行化：executeCall 并行跑多个工具会并发算 seq 撞车——promise chain 逐个落盘。
 * 并发安全的边界：同 file 须共享同一 MemoryLog 实例（装配方保证——CLI/测试建单例传工具工厂）。
 */
export class MemoryLog {
  readonly file: string
  private readonly events: MemoryEventType[]
  private current: MemoryState
  private chain: Promise<void> = Promise.resolve()

  private constructor(file: string, events: MemoryEventType[], current: MemoryState) {
    this.file = file
    this.events = events
    this.current = current
  }

  /** 从磁盘恢复（不存在/空 → 空记忆；存在 → 全量重放 fold 同态）。 */
  static async restore(file: string): Promise<MemoryLog> {
    const events = await loadEventLines(file, (raw) => MemoryEvent.parse(raw), { label: 'memory' })
    return new MemoryLog(file, events, foldMemorySession(events))
  }

  /** 当前 fold 态（可丢弃；与全量重放等价——restore 等价测试证明）。 */
  get state(): MemoryState {
    return this.current
  }

  /** 全量事件只读视图（供审计/等价测试）。 */
  snapshot(): readonly MemoryEventType[] {
    return this.events
  }

  /**
   * remember 一条约定（append memory/write，seq 自动串行递增）。
   * zod 校验脏事件先拒（未落盘）；通过后先落盘（fsync）后投影。
   */
  remember(input: { key: string; content: string; memoryType?: MemoryType; confidence?: number }): Promise<void> {
    // 串行 append：chain 吞错存底（防前次失败卡死后续），原始错误仍抛给本次调用者
    const run = this.chain.then(async () => {
      // 写入前敏感信息 scrub（对齐 Tianshu memory-scrub）：命中 API key/密码/私钥 → ***；纯敏感 → fail-closed 拒写。
      const scrubbed = scrubMemoryText(input.content)
      if (scrubbed === null) {
        throw new Error('MemoryLog: 内容几乎全是敏感信息（API key/密码/私钥），拒绝写入')
      }
      // 取**末条 seq + 1**而不是 length + 1：日志若被外部写坏留了跳号（1,2,4），后者会造出重复 seq
      const seq = (this.events[this.events.length - 1]?.seq ?? 0) + 1
      const ts = new Date().toISOString()
      const event = {
        seq,
        ts,
        type: 'memory/write' as const,
        key: input.key,
        content: scrubbed,
        ...(input.memoryType ? { memoryType: input.memoryType } : {}),
        ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
      }
      const parsed = MemoryEvent.safeParse(event)
      if (!parsed.success) {
        throw new Error(`MemoryLog: 事件 schema 校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`)
      }
      await appendEventLine(this.file, JSON.stringify(event) + '\n')
      this.events.push(event)
      this.current = foldMemoryEvent(this.current, event)
    })
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * forget：把一条记忆**封口**（invalidate-don't-delete，对齐 Tianshu）——不删正文，只标失效。
   *
   * **拒绝都发生在写盘之前**（不留一条 fold 时会炸的事件，也不静默成功）：
   * ①key 不存在 ②该条**已经失效**（重复 forget 是调用方搞错了状态，不该再落一条事件）
   * ③schema 校验不过（reason 非枚举等）。成功返回后：`recall` 默认不再返回该条，
   * `recall(..., includeHistory=true)` 仍能查到且带 `invalidatedReason`（这就是「失效 ≠ 删除」可观测的地方）。
   *
   * `supersededBy` 给出取代链（新 key）：`isCurrentFact` 据此把旧叶子判非 current——**不发新正文**，
   * 故被取代的旧内容仍可审计。
   */
  forget(input: { key: string; reason: MemoryInvalidationReason; supersededBy?: string }): Promise<void> {
    const run = this.chain.then(async () => {
      const existing = this.current.facts.get(input.key)
      // 报错文案**不写工具名**（`remember`/`forget` 都是工具名单一来源里的无歧义名，写进字面量会被
      // `tool-names.test.ts` 的结构门判违规）——这里说清「该做什么」而不是「用哪个工具做」。
      if (!existing) throw new Error(`MemoryLog: 找不到记忆 '${input.key}'（该 key 从未写入过：先写入，再失效）`)
      if (!isCurrentFact(existing)) {
        throw new Error(`MemoryLog: 记忆 '${input.key}' 已失效（${existing.invalidatedReason ?? 'superseded'}），无需重复失效`)
      }
      const seq = (this.events[this.events.length - 1]?.seq ?? 0) + 1
      const ts = new Date().toISOString()
      const event = {
        seq,
        ts,
        type: 'memory/invalidate' as const,
        key: input.key,
        reason: input.reason,
        invalidatedAt: Date.now(), // 语义失效时刻（与 ts=落盘时刻**独立**，见 schema 注释）
        ...(input.supersededBy !== undefined ? { supersededBy: input.supersededBy } : {}),
      }
      const parsed = MemoryEvent.safeParse(event)
      if (!parsed.success) {
        throw new Error(`MemoryLog: 事件 schema 校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`)
      }
      await appendEventLine(this.file, JSON.stringify(event) + '\n')
      this.events.push(event)
      this.current = foldMemoryEvent(this.current, event)
    })
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  /** recall 检索：key 或 content 含 query（大小写不敏感），可选 memoryType 过滤（不传 = 全类型）+ 默认只返回 current 叶子（includeHistory 含历史）→ 按 seq 稳定序。 */
  recall(query: string, memoryType?: MemoryType, includeHistory = false): MemoryFact[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return [...this.current.facts.values()]
      .filter((f) => (memoryType === undefined || f.memoryType === memoryType) && (includeHistory || isCurrentFact(f)) && (f.key.toLowerCase().includes(q) || f.content.toLowerCase().includes(q)))
      .sort((a, b) => a.seq - b.seq)
  }

  /**
   * recall 相关性排序（演进）：key 精确 > 前缀 > 子串 > content 命中；再叠加**词元/中文 bigram 重叠**分——
   * 真实提问常含多余词，整句子串难命中正文；拆成 latin 词元 + CJK bigram 后按「出现词元数」加分，重叠≥1 即候选。
   * 返回按分降序 + seq 稳定序的全部命中（上限/截断由调用方做）。
   */
  recallRanked(query: string, memoryType?: MemoryType, includeHistory = false): MemoryFact[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const terms = splitQueryTerms(q)
    const scored: { f: MemoryFact; score: number }[] = []
    for (const f of this.current.facts.values()) {
      if (memoryType !== undefined && f.memoryType !== memoryType) continue // 类型过滤
      if (!includeHistory && !isCurrentFact(f)) continue // 默认只返回 current 叶子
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
      if (score > 0) scored.push({ f, score: score * f.confidence }) // confidence 加权（对齐 Tianshu recall：低置信度排序靠后）
    }
    return scored.sort((a, b) => (b.score - a.score) || (a.f.seq - b.f.seq)).map((s) => s.f)
  }
}

/** 查询拆词元：latin 词（≥2）+ CJK run（整段 ≥2 或 ≥3 时补每相邻双字 bigram）。供召回/测试。 */
export function splitQueryTerms(q: string): string[] {
  const out = new Set<string>()
  for (const w of q.split(/[^a-z0-9]+/)) {
    if (w.length >= 2) out.add(w)
  }
  const cjkRun = q.match(/[一-龥]+/g) ?? []
  for (const run of cjkRun) {
    if (run.length >= 2) out.add(run)
    if (run.length >= 3) {
      for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2))
    }
  }
  return [...out]
}
