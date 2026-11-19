/**
 * 项目记忆（spec/a4-memory.md）：跨会话项目级记忆——agent 记项目约定/知识，后续会话检索复用。
 * 三原则①自洽延伸：项目记忆真相 = 项目级 append-only JSONL（<项目根>/.daluo/memory.jsonl，memory log）
 * 的 fold 投影 key→latest——不是会话日志（无 sessionId），同是「JSONL append-only 唯一真相 + fold 推导」。
 * 契约独立于 SessionEvent（项目级语义与会话真相分离，会话契约防线不动）。
 */
import { mkdir, open, stat, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { appendEventLine, loadEventLines } from '@daluo/core/internal'
// 拆词元留在内核（session 检索与 memory 召回共用同一份打分口径——见 core/src/session/search-terms.ts 头）
import { splitQueryTerms, 语义时间 } from '@daluo/core/internal'
import { scrubMemoryText } from './scrub.ts'
import { renderMemoryIndex, type MemoryIndexOptions } from './memory-index.ts'

/** 记忆类型（对齐 claudecode：user/feedback/project/reference——记忆来源类别，非内容类型）。 */
export type MemoryType = 'user' | 'feedback' | 'project' | 'reference'
export const MEMORY_TYPES: readonly MemoryType[] = ['user', 'feedback', 'project', 'reference'] as const
/** 缺省类型：既有 flat 事件（无 memoryType）归 project（零迁移）。 */
export const DEFAULT_MEMORY_TYPE: MemoryType = 'project'

/** 记忆来源（对齐 Tianshu：manual/auto/dream/consolidation）。 */
export type MemorySource = 'manual' | 'auto' | 'dream' | 'consolidation'
export const MEMORY_SOURCES: readonly MemorySource[] = ['manual', 'auto', 'dream', 'consolidation'] as const
export const DEFAULT_MEMORY_SOURCE: MemorySource = 'manual'

/**
 * 失效原因（对齐 Tianshu：resolved=问题已解决 / forgotten=用户主动遗忘）。
 *
 * `P0-6` 追加两个**维护动作**的原因（2026-11-19）：
 * - `consolidated`：同主题合并时被 canonical 条目取代（带 `supersededBy`，链可查）；
 * - `retention`：留存策略回收（无人命名的老机器记忆；带留存分判据，见 `maintenance.ts`）。
 * 都是 **invalidate-don't-delete**：正文与来源一概保留，`recall(..., includeHistory)` 仍可查。
 */
export type MemoryInvalidationReason = 'resolved' | 'forgotten' | 'consolidated' | 'retention'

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

/** 这条记忆是不是机器渠道写的（缺省 `source` = `manual`，见 `DEFAULT_MEMORY_SOURCE`）。 */
function 是机器渠道(source: MemorySource | undefined): boolean {
  return source !== undefined && 机器渠道.includes(source)
}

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
  if (是机器渠道(input.source) && input.origin.kind !== 'session') {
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
  /** **适用条件**（`P0-7`，可选 ⇒ 旧日志/旧调用方零迁移；自动沉淀必填由 `essence-gate` 保证）。 */
  condition: z.string().optional(),
  /** **证据引用**（`P0-7`：`{id, quote}`；quote 在写入前已被机器校验为证据原文连续子串）。 */
  evidence: z.array(z.object({ id: z.string().min(1), quote: z.string().min(1) })).optional(),
  supersededBy: z.string().optional(),
  invalidatedAt: z.number().optional(),
  invalidatedReason: z.enum(['resolved', 'forgotten']).optional(),
  /** 来源（G4-19）：可选 ⇒ 既有事件零迁移；**写入 API 必填**（闸在 `remember` 里）。 */
  origin: MemoryOriginSchema.optional(),
  /**
   * **人格归属**（可选，人格记忆隔离）：写这条记忆时是哪个「人格」（`--persona` 的 id）。
   * 缺省 = 公共记忆（缺省编程 agent 与所有人格都能召回）；有值 ⇒ 只有该人格（以及缺省视图）会召回。
   * 为什么用可选字段：旧日志零迁移——缺字段即「公共记忆」。
   */
  persona: z.string().min(1).optional(),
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
  reason: z.enum(['resolved', 'forgotten', 'consolidated', 'retention']),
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
  /** 适用条件（`P0-7`）；缺省 undefined（旧记忆/手工写入没有这一层）。 */
  condition?: string
  /** 证据引用（`P0-7`）；缺省 undefined（旧日志零迁移）。 */
  evidence?: readonly { id: string; quote: string }[]
  supersededBy?: string
  invalidatedAt?: number
  invalidatedReason?: MemoryInvalidationReason
  /** 这条事实当前是**依据什么**留下的（G4-19；旧日志无此字段 ⇒ undefined，不编一个出来）。 */
  origin?: MemoryOrigin
  /**
   * **人格归属**（人格记忆隔离）：写入时的人格 id；缺省 = 公共记忆。
   * 召回侧的判据在 `personaVisible`——人格会话只能看到「公共 + 自己」，缺省会话只看公共。
   */
  persona?: string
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

/**
 * **人格记忆隔离**的可见性口径（唯一判据；recall / recallRanked / autoRecall / 记忆工具共用）：
 *
 * - `filter === undefined`：不过滤（管理视图 / 等价测试——**缺省行为零回归**）。
 * - `filter === {}`（persona undefined）：当前是**缺省会话**（无 `--persona`）——只可见**公共记忆**，
 *   看不到任何人格记忆（否则「小罗」的记忆会串进缺省编程 agent）。
 * - `filter === { persona: 'x' }`：当前是人格会话——可见**公共记忆 + 人格 'x' 自己的记忆**；
 *   其他人格的记忆**不可见**。
 */
export interface PersonaFilter {
  /** 当前人格 id；undefined = 缺省（非人格）会话。 */
  persona?: string
}

/** 一条记忆对当前人格视图是否可见（口径见 `PersonaFilter`）。 */
export function personaVisible(
  fact: Pick<MemoryFact, 'persona'>,
  filter: PersonaFilter | undefined,
): boolean {
  if (filter === undefined) return true
  return fact.persona === undefined || fact.persona === filter.persona
}

// 「语义时间」（`validFrom ?? ts`）定义在 core 的 `session/memory-facts.ts`：注入侧要显示年龄、
// 覆盖判定要比较先后，两处必须同一口径（口径分家 = 「覆盖按 A 判、年龄按 B 显」）。见 `G4-53`。

/**
 * 这条事实是不是「**确认是人为写的、且仍然有效**」——机器渠道不得覆盖它、也不得用 `supersede`
 * 把它封口（`G4-52`；唯一判据，`pickMemoryWinner` 与自动提取边界段共用，防两处各写一份）。
 *
 * 三个条件缺一不可：① 渠道不是机器产生的；② **有 `origin`**（老条目缺这个，见 `pickMemoryWinner`
 * 的说明：不知道是谁写的不该获得权威）；③ 未失效（用户 `forget` 过 = 已撤回，机器重新提取是合法复活）。
 */
export function 是有效的人工条目(fact: {
  source?: MemorySource
  origin?: MemoryOrigin
  invalidatedAt?: number
}): boolean {
  return !是机器渠道(fact.source) && fact.origin !== undefined && fact.invalidatedAt === undefined
}

/**
 * 同 key 冲突裁决（纯函数，可直测）：**取新**（语义时间大者），相同则**取高置信**。
 *
 * 为什么不按落盘顺序覆盖：`validFrom` 允许**回填**历史证据（事后补记一段旧事实）——那种写入 `ts` 很新、
 * 语义时间很旧，按落盘顺序覆盖就把更晚的事实抹了。
 *
 * **渠道优先级高于时间**（`G4-52`）：机器渠道（`auto` 后台提取 / `dream` / `consolidation`）**不得覆盖
 * 用户主动记的同 key 条目**，哪怕它的事件更新。此前没有这条规则：自动提取写 `remember` 时**不传
 * `validFrom`** ⇒ `ts = now` ⇒ 几乎总在时间上赢 ⇒ 用户亲口说的「这个项目的 API 一律用 v2」会被几轮后
 * 后台提取的一句总结**静默顶掉**，原话只剩在 JSONL 里，没有任何读面。机器总结与用户口述不是「新旧」
 * 关系，是**权威**关系，故判在前。
 *
 * 两个边界：① 现有条目**已失效**（用户 `forget` 过）时不拦——那次口述已被撤回，机器重新提取出来是
 * 合法复活；② 反方向不拦（`manual` 覆盖 `auto` 走正常时间比较），用户显式改口永远算数。
 *
 * **为什么还要求现有条目有 `origin`**：`fold` 把旧事件的缺失 `source` 填成 `manual`
 * （`DEFAULT_MEMORY_SOURCE`，零迁移），于是「G4-19 之前的老条目」也长得像人工写入——把它们的
 * 权威一并抬高等于**冻住全部存量记忆**（后台永远改不动，且我们其实不知道当初是谁写的）。
 * `origin` 是 G4-19 之后的写入必填项，用它区分「确认是人为写的」与「来源未知」。
 */
export function pickMemoryWinner(
  现有: { validFrom?: number; ts: string; confidence: number; source?: MemorySource; invalidatedAt?: number; origin?: MemoryOrigin },
  候选: { validFrom?: number; ts: string; confidence: number; source?: MemorySource },
): 'new' | 'keep' {
  if (是有效的人工条目(现有) && 是机器渠道(候选.source)) return 'keep'
  const 甲 = 语义时间(现有)
  const 乙 = 语义时间(候选)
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
          condition: event.condition,
          evidence: event.evidence,
          supersededBy: event.supersededBy,
          invalidatedAt: event.invalidatedAt,
          invalidatedReason: event.invalidatedReason,
          origin: event.origin,
          persona: event.persona,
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
 * 单条记忆正文上限（字符）。超了**拒绝写入**（不是静默截断）。
 *
 * 为什么需要上限：自动召回把命中的条目拼进同一个 context 块，而块本身有 4000 字符预算
 * （`context-block.ts` 的 `MAX_CONTEXT_BLOCK_CHARS`）——一条两万字的「记忆」能把同块里其它四条
 * 全挤掉，而那四条往往才是真正需要的。自动注入侧另有**按条截断**（`MAX_AUTO_RECALL_FACT_CHARS`），
 * 这里卡的是**写入**：一整段文档不该以「一条记忆」的身份进库。
 *
 * 为什么拒绝而不是截断：截断是**静默丢内容**（事后看不出少了什么，而记忆正被当作长期事实读）。
 * 拒绝会把原因回灌给调用方/模型，让它拆成几条或改成「key + 出处指针」。
 */
export const MAX_MEMORY_CONTENT_CHARS = 2000

/** 跨进程写作的锁文件后缀（与日志同目录，`memory.jsonl.lock`）。 */
const 锁后缀 = '.lock'
/** 锁被持有多久算**陈旧**（持锁进程崩了不会自己删）——超过就当作废。 */
const 陈旧锁Ms = 10_000
/** 抢锁的重试次数与间隔（合计约 1s：写一条记忆本来就该是毫秒级的事）。 */
const 抢锁次数 = 40
const 抢锁间隔Ms = 25

/**
 * 在**跨进程互斥**下跑一段写入（评审 P1「跨进程并发没有文件锁」）。
 *
 * 为什么需要：`chain` 只串行化**同一实例**（同一进程内的并发工具调用）；两个 daluo 进程同时写同一份
 * 项目记忆时，各自按「内存末条 seq + 1」算 — **算出同一个 seq**。JSONL 行结构不会坏，但「seq 单调」
 * 这条审计假设破了，稳定排序也跟着乱。
 *
 * 实现的取舍：
 * - 用**锁文件**（`open(path,'wx')` 原子创建）而不是 flock：Node 没有跨平台的 flock，`wx` 在所有平台语义一致。
 * - 持锁期间只做「读末条 + 追加 + fsync」，是毫秒级；抢不到就**等**（合计约 1s）而不是立刻失败——
 *   短等待能自然覆盖正常的写竞争。
 * - 等满还是抢不到 ⇒ **抛错**（fail loud）：宁可让这次写入失败并回灌原因，也不要落一条可能撞号的事件。
 * - 陈旧锁（持有者崩了）：按 mtime 判 10s，作废重试——「进程被强杀、`finally` 没跑到」不会把日志锁死。
 */
async function 带记忆锁<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const 锁 = `${file}${锁后缀}`
  await mkdir(dirname(file), { recursive: true })
  let handle: Awaited<ReturnType<typeof open>> | undefined
  for (let i = 0; handle === undefined; i++) {
    try {
      handle = await open(锁, 'wx')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const st = await stat(锁).catch(() => undefined)
      if (st !== undefined && Date.now() - st.mtimeMs > 陈旧锁Ms) {
        await unlink(锁).catch(() => undefined)
        continue
      }
      if (i >= 抢锁次数) {
        throw new Error(
          `MemoryLog: 另一个进程正在写 ${file}（锁 ${锁} 被占用 ${抢锁次数 * 抢锁间隔Ms}ms）——稍后重试；`
            + '若确认没有别的进程在写，删掉那个锁文件即可',
        )
      }
      await new Promise((r) => setTimeout(r, 抢锁间隔Ms))
    }
  }
  try {
    await handle.writeFile(`${process.pid}\n`)
    return await fn()
  } finally {
    await handle.close()
    await unlink(锁).catch(() => undefined)
  }
}

/**
 * MemoryLog：项目记忆的 append→落盘→fold 闭环。
 * append（remember）串行化：executeCall 并行跑多个工具会并发算 seq 撞车——promise chain 逐个落盘。
 * 并发安全的边界：同 file 须共享同一 MemoryLog 实例（装配方保证——CLI/测试建单例传工具工厂）；
 * **跨进程**由锁文件互斥（`带记忆锁`）+ 写前追平磁盘（`追平盘上`）保证，见评审 P1「跨进程并发」。
 */
export class MemoryLog {
  readonly file: string
  private readonly events: MemoryEventType[]
  private current: MemoryState
  private chain: Promise<void> = Promise.resolve()
  /**
   * 上一次「我们知道磁盘上」的字节数。写入后与 `restore` 后各更新一次；
   * 下次写前拿它跟真实 `stat` 比 —— 不等就说明**别的进程写过**，要重放。
   */
  private 已知字节 = 0

  private constructor(file: string, events: MemoryEventType[], current: MemoryState) {
    this.file = file
    this.events = events
    this.current = current
  }

  /** 从磁盘恢复（不存在/空 → 空记忆；存在 → 全量重放 fold 同态）。 */
  static async restore(file: string): Promise<MemoryLog> {
    const events = await loadEventLines(file, (raw) => MemoryEvent.parse(raw), { label: 'memory' })
    const log = new MemoryLog(file, events, foldMemorySession(events))
    log.已知字节 = (await stat(file).catch(() => undefined))?.size ?? 0
    return log
  }

  /**
   * 写前把内存态**追平磁盘**（别的进程可能已经写过）。
   *
   * 只在文件大小与上次已知值不同时才重读：单进程常态下只多一次 `stat`（不重放），
   * 并发写时才付全量重放的代价 —— 这比「每次写都全量重读」在长日志上便宜得多，
   * 又比「只信内存」正确：否则本进程的 fold 态会缺别的进程刚写的事件，
   * 连 `recall` 都看不到它们（那才是真正难查的那种「我明明记了它却说没有」）。
   */
  private async 追平盘上(): Promise<void> {
    const st = await stat(this.file).catch(() => undefined)
    if (st === undefined || st.size === this.已知字节) return
    const events = await loadEventLines(this.file, (raw) => MemoryEvent.parse(raw), { label: 'memory' })
    this.events.length = 0
    this.events.push(...events)
    this.current = foldMemorySession(events)
    this.已知字节 = st.size
  }

  /** 写成功后对齐「已知字节」（`appendEventLine` 可能补版本头/补换行，所以重 stat 而不是自己加）。 */
  private async 记下盘上大小(): Promise<void> {
    this.已知字节 = (await stat(this.file).catch(() => undefined))?.size ?? this.已知字节
  }

  /**
   * **读前追平磁盘**（跨进程）：把别的进程刚写的事件折进来。
   *
   * 为什么不让 `recall` 自己追平：`recall`/`recallRanked` 是**同步**纯读，被大量同步路径调用
   * （工具装配、授权视图、测试）——为了多一次 stat 把它们全改成 async 不划算。改由**「要最新」的那个
   * 入口**显式调用：模型主动检索（`recall` 工具）前 refresh 一次，它正是「别漏了刚记下的约定」的场景。
   *
   * 排队走 `chain`（不与同实例的写交错）；**不抢锁**——纯读，且 `loadEventLines` 对末行半写有容忍
   * （抢锁会让一次纯读跟正在写的进程抢 1s，得不偿失）。
   */
  refresh(): Promise<void> {
    const run = this.chain.then(() => this.追平盘上())
    this.chain = run.then(() => undefined, () => undefined)
    return run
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
    /** **适用条件**（`P0-7`，自动沉淀必填；手工 `remember` 可不给）。 */
    condition?: string
    /** **证据引用**（`P0-7`；quote 写入前必须已被机器校验为证据原文）。 */
    evidence?: readonly { id: string; quote: string }[]
    /**
     * **人格归属**（人格记忆隔离）：写入者的人格 id；缺省 = 公共记忆。
     * 同 key 若已属于另一个人格 ⇒ 拒写（否则人格 A 的记忆会被人格 B 静默覆盖）。
     */
    persona?: string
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
      // 单条正文上限（见 `MAX_MEMORY_CONTENT_CHARS`）：拒在写盘之前，原因回灌给调用方。
      if (scrubbed.length > MAX_MEMORY_CONTENT_CHARS) {
        throw new Error(
          `MemoryLog: 记忆正文 ${scrubbed.length} 字，超过上限 ${MAX_MEMORY_CONTENT_CHARS}——`
            + '拆成几条（每条一个可迁移的结论），或把长文留在仓库里、记忆只记 key 与该文件的出处',
        )
      }
      // **跨进程互斥**从这里开始：seq 必须按「落盘前的磁盘末条」算，所以抢到锁后先追平磁盘。
      await 带记忆锁(this.file, async () => {
        await this.追平盘上()
        // **人格记忆隔离**：同 key 已被另一个人格（或公共侧）写过 ⇒ 拒写。
        // 否则人格 A 的记忆会被人格 B（或公共会话）静默覆盖，而 key 是语义键、不是命名空间。
        const 现有 = this.current.facts.get(input.key)
        if (现有 !== undefined && 现有.persona !== input.persona) {
          const 归属 = (p: string | undefined): string => (p === undefined ? '公共记忆' : `人格 '${p}'`)
          throw new Error(
            `MemoryLog: key '${input.key}' 属于${归属(现有.persona)}，${归属(input.persona)}不得覆盖（人格记忆隔离）`,
          )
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
          // `P0-7` 证据结构：随事件落盘（审计能回答「凭什么记」）；手工调用可不给（可选 ⇒ 零迁移）
          ...(input.condition !== undefined ? { condition: input.condition } : {}),
          ...(input.evidence !== undefined ? { evidence: [...input.evidence] } : {}),
          // origin 逐字进事件（可审计）：形状由 schema 再校一遍
          origin: input.origin,
          ...(input.persona !== undefined ? { persona: input.persona } : {}),
        }
        const parsed = MemoryEvent.safeParse(event)
        if (!parsed.success) {
          throw new Error(`MemoryLog: 事件 schema 校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`)
        }
        await appendEventLine(this.file, JSON.stringify(event) + '\n')
        this.events.push(event)
        this.current = foldMemoryEvent(this.current, event)
        await this.记下盘上大小()
      })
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
  forget(input: { key: string; reason: MemoryInvalidationReason; supersededBy?: string; persona?: string }): Promise<void> {
    const run = this.chain.then(async () => {
      // 校验前先追平磁盘：`找不到这条记忆` / `取代目标不存在` 都得按**磁盘最新**判 ——
      // 别的进程刚写的条目，在本进程的旧投影里等于不存在（`G4-37` 的完整性门会误拒）。
      await this.追平盘上()
      const existing = this.current.facts.get(input.key)
      // 报错文案**不写工具名**（`remember`/`forget` 都是工具名单一来源里的无歧义名，写进字面量会被
      // `tool-names.test.ts` 的结构门判违规）——这里说清「该做什么」而不是「用哪个工具做」。
      if (!existing) throw new Error(`MemoryLog: 找不到记忆 '${input.key}'（该 key 从未写入过：先写入，再失效）`)
      // **人格记忆隔离**：不得让另一个人格（或公共侧）的记忆失效——一条遗忘就能抹掉别人的知识。
      if (existing.persona !== input.persona) {
        const 归属 = (p: string | undefined): string => (p === undefined ? '公共记忆' : `人格 '${p}'`)
        throw new Error(`MemoryLog: 记忆 '${input.key}' 属于${归属(existing.persona)}，${归属(input.persona)}不得使其失效（人格记忆隔离）`)
      }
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
      // 互斥 + 写前追平（同 remember）：seq 要按磁盘末条算，跨进程才不会撞号。
      await 带记忆锁(this.file, async () => {
        await this.追平盘上()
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
        await this.记下盘上大小()
      })
    })
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  /** recall 检索：key 或 content 含 query（大小写不敏感），可选 memoryType 过滤（不传 = 全类型）+ 默认只返回 current 叶子（includeHistory 含历史）→ 按 seq 稳定序；personaFilter 见 `PersonaFilter`。 */
  recall(query: string, memoryType?: MemoryType, includeHistory = false, personaFilter?: PersonaFilter): MemoryFact[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return [...this.current.facts.values()]
      .filter((f) => (memoryType === undefined || f.memoryType === memoryType) && (includeHistory || isCurrentFact(f)) && personaVisible(f, personaFilter) && (f.key.toLowerCase().includes(q) || f.content.toLowerCase().includes(q)))
      .sort((a, b) => a.seq - b.seq)
  }

  /**
   * recall 相关性排序（演进）：key 精确 > 前缀 > 子串 > content 命中；再叠加**词元/中文 bigram 重叠**分——
   * 真实提问常含多余词，整句子串难命中正文；拆成 latin 词元 + CJK bigram 后按「出现词元数」加分，重叠≥1 即候选。
   * 返回按分降序 + seq 稳定序的全部命中（上限/截断由调用方做）；personaFilter 见 `PersonaFilter`。
   */
  recallRanked(query: string, memoryType?: MemoryType, includeHistory = false, personaFilter?: PersonaFilter): MemoryFact[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const terms = splitQueryTerms(q)
    const scored: { f: MemoryFact; score: number }[] = []
    for (const f of this.current.facts.values()) {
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
      if (score > 0) scored.push({ f, score: score * f.confidence }) // confidence 加权（对齐 Tianshu recall：低置信度排序靠后）
    }
    return scored.sort((a, b) => (b.score - a.score) || (a.f.seq - b.f.seq)).map((s) => s.f)
  }

  /**
   * 记忆**索引**文本（自动注入的常驻目录，见 `memory-index.ts`）：全量 current 叶子渲染成一行一条。
   *
   * 与 `recallRanked` 的分工：那个要 query、返回命中；这个**不要 query**，返回「库里有什么」——
   * 词法召回的盲区（换个词就零命中）只能靠让模型看见目录来补。
   */
  indexText(opts: Omit<MemoryIndexOptions, 'personaFilter'> & { personaFilter?: PersonaFilter } = {}): string {
    return renderMemoryIndex([...this.current.facts.values()], opts)
  }
}

