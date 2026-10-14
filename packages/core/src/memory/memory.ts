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
 * 记忆的**来源**（溯源即准入，G4-19 / H#7、H§2.4#1）——**「依据什么」，不是「谁写的」**。
 *
 * 与 `source`（`manual|auto|dream|consolidation`）的分工：`source` 说的是**谁写的**（渠道），
 * 本字段说的是**依据什么**（证据指针）。没有它，长期记忆里混入幻觉/过期信息时**无从判可信度**——
 * 参考实现 vega 的纪律正是「无溯源的字段不上画像」，把 `Mention(doc_id, segment_id, char_start, char_end, text)`
 * 当**冻结的一等公民**。
 *
 * daluo 的天然形态：
 * - `session`：**会话 id + seq**——这条记忆是从**哪条会话事件的哪一步**得出的（复盘/审计能回到现场）；
 * - `user`：用户当面要求（最强的那种来源，无需会话证据）。**机器产生的记忆不许用它**（见下方的准入闸）。
 */
export type MemoryOrigin =
  | { kind: 'session'; sessionId: string; seq: number }
  | { kind: 'user' }
  /**
   * **外部客户端转达**（无会话上下文，如 MCP 入口）：**不是**「用户当面要求」（自审 2026-09-22）。
   * 为什么单列：MCP 那条路此前记 `{kind:'user'}`——那是最强来源，于是「远端客户端/模型要求的写入」
   * 与「用户当面说的」事后**不可区分**，而它其实没有任何会话证据。
   */
  | { kind: 'external' }

/** 用户当面要求的来源（显式常量，别在各调用点各写一个字面量）。 */
export const USER_ORIGIN: MemoryOrigin = { kind: 'user' }

/** 无会话上下文（外部客户端/MCP 转达）的来源——与「用户当面要求」**分开记**。 */
export const EXTERNAL_ORIGIN: MemoryOrigin = { kind: 'external' }

/** 无会话上下文（外部客户端/MCP 转达）的来源——类型在 `authorization.ts`，这里 re-export 方便工具取。 */

const MemoryOriginSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), sessionId: z.string().min(1), seq: z.number().int().positive() }),
  z.object({ kind: z.literal('user') }),
  // 外部客户端转达（无会话上下文，如 MCP 入口）：**不是**「用户当面要求」，单独一种来源（自审修正）
  z.object({ kind: z.literal('external') }),
])

/** 来源的人话（事件详情/冲突提示/拒绝原因共用一份，防两处各写一份文案）。 */
export function describeOrigin(origin: MemoryOrigin | undefined): string {
  if (origin === undefined) return '无来源'
  if (origin.kind === 'user') return '用户当面要求'
  if (origin.kind === 'external') return '外部客户端转达（无会话上下文）'
  return `会话 ${origin.sessionId}#${origin.seq}`
}

/** 哪些渠道算「机器产生的」——它们**必须**指向会话证据（用户要求不能当它们的来源）。 */
const 机器渠道: readonly MemorySource[] = ['auto', 'dream', 'consolidation']

/**
 * 准入闸（fail-closed）：返回**拒绝原因**（无 = 放行）。原因要**能回灌给调用方/模型**说清缺什么。
 *
 * 两条规则：
 * ①**无源不写入**——没有任何来源的写入被拒（vega 的「无溯源的字段不上画像」）；
 * ②**机器产生的记忆必须指向会话证据**——`auto|dream|consolidation` 配 `{kind:'user'}` 是**假溯源**
 *   （模型自己总结出来的东西，不能借用户的名义过关）。
 * 形状校验（空 sessionId / seq 非正整数）在 schema 层也有一道，这里是**写入路径**的闸（先拒、不落盘）。
 */
export function memoryAdmissionRefusal(input: { origin?: MemoryOrigin; source: MemorySource }): string | undefined {
  if (input.origin === undefined) {
    return '拒绝写入：缺来源——每条记忆必须挂来源（会话 id+seq，或「用户当面要求」），无源不入长期记忆'
  }
  if (input.origin.kind === 'session' && (input.origin.sessionId.trim() === '' || !Number.isInteger(input.origin.seq) || input.origin.seq < 1)) {
    return `拒绝写入：来源不合法（会话 ${JSON.stringify(input.origin)}）——需要非空 sessionId 与正整数 seq`
  }
  if (机器渠道.includes(input.source) && input.origin.kind !== 'session') {
    return `拒绝写入：${input.source} 产生的记忆必须指向会话证据（sessionId+seq）——「用户当面要求」不能当它的来源`
  }
  return undefined
}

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
  /** 来源（G4-19）：可选 ⇒ 既有事件零迁移；**写入 API 必填**（闸在 `remember` 里）。 */
  origin: MemoryOriginSchema.optional(),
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
  /** 这条事实当前是**依据什么**留下的（G4-19；旧日志无此字段 ⇒ undefined，不编一个出来）。 */
  origin?: MemoryOrigin
  /**
   * 同 key 上**被本来源取代/并存**的其它来源（人话列表）。
   * 为什么记：`invalidate-don't-delete` 只解决了「删没删」，没解决「同一 key 被两个来源各写了一遍」——
   * 静默覆盖会让「谁说的」消失，而冲突本身是**该被看见**的信号（召回时提示）。
   */
  conflictingOrigins?: string[]
  /**
   * **复活留痕**（2026-09-22 自审轻项）：这条事实曾失效（`forget`/取代），随后又被一次普通写入覆盖回来。
   * 为什么要留：原先这种「复活」是**静默**的——`invalidatedAt/invalidatedReason` 一并消失，
   * 事后（只看投影）无从知道「它曾经被判失效过、又在什么时候被谁的写入拉回来了」。
   * 日志里当然查得到（invalidate + write 两条事件都在），但投影侧不该比日志更少见——这是**审计面**的补口。
   */
  revivedFrom?: { invalidatedAt?: number; invalidatedReason?: MemoryInvalidationReason; writeSeq: number }
}

/** 该写入的「语义时间」：显式 `validFrom` 优先（回填场景），否则用落盘时刻。 */
function 时间戳(fact: { validFrom?: number; ts: string }): number {
  return fact.validFrom ?? Date.parse(fact.ts)
}

/**
 * 同 key 冲突裁决（纯函数，可直测）：**取新**（语义时间大者），相同则**取高置信**。
 *
 * 为什么不按落盘顺序覆盖：`validFrom` 允许**回填**历史证据（事后补记一段旧事实）——那种写入 `ts` 很新、
 * 语义时间很旧，按落盘顺序覆盖就把更晚的事实抹了。
 */
export function pickMemoryWinner(
  现有: { validFrom?: number; ts: string; confidence: number },
  候选: { validFrom?: number; ts: string; confidence: number },
): 'new' | 'keep' {
  const 甲 = 时间戳(现有)
  const 乙 = 时间戳(候选)
  if (乙 > 甲) return 'new'
  if (乙 < 甲) return 'keep'
  return 候选.confidence > 现有.confidence ? 'new' : 'keep'
}

export interface MemoryState {
  facts: Map<string, MemoryFact>
}

export function emptyMemory(): MemoryState {
  return { facts: new Map() }
}

/** 两条来源是否同一处证据（会话 id + seq；`user` 视为同一处）。 */
function 同来源(甲: MemoryOrigin | undefined, 乙: MemoryOrigin | undefined): boolean {
  if (甲 === undefined || 乙 === undefined) return 甲 === 乙
  if (甲.kind !== 乙.kind) return false
  // `user`（用户当面要求）与 `external`（外部客户端转达）都没有会话坐标 ⇒ 同类即同源
  if (甲.kind !== 'session') return true
  const 乙会话 = 乙 as { sessionId: string; seq: number }
  return 甲.sessionId === 乙会话.sessionId && 甲.seq === 乙会话.seq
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
      {
        const 候选: MemoryFact = {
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
          origin: event.origin,
        }
        const 现有 = state.facts.get(event.key)
        if (现有 === undefined) {
          state.facts.set(event.key, 候选)
          return state
        }
        // 复活留痕：旧那条曾失效、而这次写入胜出 ⇒ 记住它曾经失效过（与新写入的 seq）
        if (现有.invalidatedAt !== undefined) {
          候选.revivedFrom = {
            ...(现有.invalidatedAt !== undefined ? { invalidatedAt: 现有.invalidatedAt } : {}),
            ...(现有.invalidatedReason !== undefined ? { invalidatedReason: 现有.invalidatedReason } : {}),
            writeSeq: event.seq,
          }
        }
        const 胜者 = pickMemoryWinner(现有, 候选)
        const 赢 = 胜者 === 'new' ? 候选 : { ...现有 }
        const 账本 = [...(现有.conflictingOrigins ?? []), ...(候选.conflictingOrigins ?? [])]
        // **来源冲突**（G4-19）：**不同来源**写同一个 key 才记账——
        // 同一来源重复写 = 同一证据的更新（否则每次修正常识都报一次冲突，噪声把信号淹了）；
        // 老条目（无来源）谈不上冲突（零迁移：存量记忆不该凭空多出一个「有别的来源」）。
        if (现有.origin !== undefined && 候选.origin !== undefined && !同来源(现有.origin, 候选.origin)) {
          const 败者来源 = describeOrigin(胜者 === 'new' ? 现有.origin : 候选.origin)
          if (!账本.includes(败者来源)) 账本.push(败者来源)
        }
        // 赢家自己的来源不是「别的来源」⇒ 从账本里摘掉（回填胜出/后来改口都会走到这里）
        const 净账本 = 账本.filter((s2) => s2 !== describeOrigin(赢.origin))
        if (净账本.length > 0) 赢.conflictingOrigins = 净账本
        state.facts.set(event.key, 赢)
        return state
      }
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
  remember(input: {
    key: string
    content: string
    memoryType?: MemoryType
    confidence?: number
    /** 谁写的（渠道）；缺省 manual。 */
    source?: MemorySource
    /**
     * **依据什么**（G4-19，必填）：`{kind:'session', sessionId, seq}` = 从哪条会话事件得出的；
     * `{kind:'user'}`（用 `USER_ORIGIN`）= 用户当面要求。
     * 必填是**设计**：把「来源」做成可选字段，等于允许悄悄写入无源记忆——那正是本闸要拦的。
     */
    origin: MemoryOrigin
    /** 语义生效时间（回填历史证据用；缺省用落盘时刻）——冲突裁决按它比新旧。 */
    validFrom?: number
  }): Promise<void> {
    // 串行 append：chain 吞错存底（防前次失败卡死后续），原始错误仍抛给本次调用者
    const run = this.chain.then(async () => {
      // **溯源即准入**（G4-19）：`origin` 是必填参数（TS 一道闸），这里再拦 JS 调用方/脏输入——
      // **先拒、不落盘**，并把原因原样抛给调用方（工具层会把它作为 error result 回灌给模型）。
      const source = input.source ?? DEFAULT_MEMORY_SOURCE
      const refusal = memoryAdmissionRefusal({
        ...(input.origin === undefined ? {} : { origin: input.origin }),
        source,
      })
      if (refusal !== undefined) throw new Error(`MemoryLog: ${refusal}`)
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
        source,
        ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
        // origin 逐字进事件（可审计）：形状由 schema 再校一遍
        origin: input.origin,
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
      /**
       * **取代链的完整性**（`G4-37`）：`supersededBy` 指向的 key **必须已经存在**。
       *
       * 为什么这是硬门而不是提醒：封口之后旧条目对召回**不可见**，而新 key 若不存在，
       * 这条知识就**没有家了**——投影里只剩「某条旧记忆说它被 X 取代」，X 却查不到 ⇒
       * **静默丢失**（本仓最忌讳的失败形态）。所以要么先写新条目再封口旧的，要么别写 `supersededBy`。
       * 自指的 `supersededBy` 同理（等价于「把自己取代掉」，知识一样消失），一并拒。
       */
      if (input.supersededBy !== undefined) {
        if (input.supersededBy === input.key) {
          throw new Error(`MemoryLog: 记忆 '${input.key}' 不能取代自己（那等于把自己删掉）；要么先写入新条目，要么不带取代关系地失效`)
        }
        if (!this.current.facts.has(input.supersededBy)) {
          throw new Error(
            `MemoryLog: 取代目标 '${input.supersededBy}' 不存在——先把新条目写进来、再封口旧的`
              + `（顺序反过来会变成「旧的说被 X 取代、X 却查不到」⇒ 知识静默消失）`,
          )
        }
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
