/**
 * 记忆工具 remember/recall（spec/a4-memory.md）：跨会话项目记忆——agent 记/查项目约定。
 * 工厂注入 MemoryLog 单例（进程内共享——CLI 建一次跨 run/会话复用；并发 append 串行在 MemoryLog 内部）。
 */
import type { Tool } from '@daluo/core/internal'
import type { MemoryInvalidationReason, MemoryLog, MemoryType } from './memory.ts'
import { isCurrentFact, MEMORY_TYPES, EXTERNAL_ORIGIN, type MemoryOrigin } from './memory.ts'
import { FORGET, RECALL, REMEMBER, SESSION_SEARCH, 记忆年龄后缀 } from '@daluo/core/internal'

/** 注入的**会话出处**（G4-19；dispatch 按 `Tool.provenanceScoped` 注入，见 `tool.ts`）。 */
export interface MemoryProvenance {
  sessionId: string
  seq: number
}

/**
 * 本次调用的出处 → 记忆来源：有注入 ⇒ `{kind:'session', …}`；没有（MCP 等无会话入口）⇒ 用户当面要求。
 *
 * **为什么不再用模块级单例**（2026-09-22 自审修正）：并发两个会话会互相改写，一个 run 的 `finally`
 * 会把另一个 run 的出处清成 `{kind:'user'}` —— 正好写出闸要拦的**假溯源**，且永久落进记忆日志；
 * 且 `origin.seq` 取的是「run 开头算一次」的值（新会话恒为 1），不是**这次调用**。
 * 现在出处随调用注入（seq = 承载这条 tool-call 的事件），没有跨 run 状态可言。
 */
export function originFromInput(input: Record<string, unknown>): MemoryOrigin {
  const p = input.provenance as MemoryProvenance | undefined
  // 没有会话上下文（MCP 等外部入口）⇒ **external**，不是「用户当面要求」（自审：后者是最强来源，
  // 混用会让「远端客户端要求的写入」与「用户当面说的」事后不可区分）。
  if (p === undefined || typeof p.sessionId !== 'string' || typeof p.seq !== 'number') return EXTERNAL_ORIGIN
  return { kind: 'session', sessionId: p.sessionId, seq: p.seq }
}

/** 记忆作用域（对齐 sirius scope 三级；sessions 由 session_search 工具承担，此处只 projects/global）。 */
export type MemoryScopeParam = 'projects' | 'global'

/** 记忆存储装配：projects（项目级，现状）+ global（全局，跨项目，缺省未装配）。 */
export interface MemoryStores {
  projects: MemoryLog
  global?: MemoryLog
  /**
   * **人格归属**（人格记忆隔离）：当前会话的人格 id（`--persona` 文件的 basename）。
   * 缺省 = 缺省编程 agent（只可见/可写**公共记忆**）。装配方把它连同 store 一起传下来——
   * 工具与 `runner` 的自动召回/提取用**同一个值**，否则人格会话能看到别人格的记忆而记不进去。
   */
  persona?: string
  /**
   * **授权判定**（G4-04 后半，spec/a4-memory.md 演进）：`scope → 通行与否`。
   * 缺省（undefined）= 不设闸（库内既有调用方与测试零回归）；装配方从用户设置里读出来注进来，
   * 撤销后**三个工具一律拒**并给可行动原因——撤销的是**通路**不是数据（历史记忆仍在）。
   */
  authorization?: (scope: MemoryScopeParam) => { allowed: boolean; reason?: string }
}

/** 三个记忆工具共用的**授权门**（放行返回 undefined；被拒返回 error result）。 */
function authorizationRefusal(stores: MemoryStores, scope: MemoryScopeParam): { kind: 'error'; message: string } | undefined {
  const access = stores.authorization?.(scope)
  if (access === undefined || access.allowed) return undefined
  return { kind: 'error', message: access.reason ?? `拒绝：${scope} 记忆已被撤销授权` }
}

/** 解析 scope 参数 → 目标 MemoryLog（缺省 projects；global 未装配 → throw fail loud）。 */
function resolveStore(stores: MemoryStores, scope: unknown): MemoryLog {
  if (scope === 'global') {
    if (!stores.global) throw new Error(`${REMEMBER}/${RECALL}: global 记忆未装配（scope=global 但无全局 MemoryLog）`)
    return stores.global
  }
  return stores.projects
}

/** 解析 memoryType 参数（合法类型才返回，否则 undefined = 缺省 project/全类型）。 */
function parseMemoryType(v: unknown): MemoryType | undefined {
  return typeof v === 'string' && (MEMORY_TYPES as readonly string[]).includes(v) ? (v as MemoryType) : undefined
}

/**
 * scope 参数声明按**实际装配**生成（对齐 ask_user_question「无通道=模型不可见」/ escalate「无通道不注册」）：
 * 未装 global 时模型看不到该选项——声明与能力一致，避免模型选用后撞 fail-loud。
 * （`resolveStore` 的 throw 保留作内部误用防御；正常路径模型不会再看到不可用 scope。）
 */
function scopeParam(stores: MemoryStores, purpose: string): { type: 'string'; enum: string[]; description: string } {
  const hasGlobal = stores.global !== undefined
  return {
    type: 'string',
    enum: hasGlobal ? ['projects', 'global'] : ['projects'],
    description: hasGlobal
      ? `作用域（缺省 projects=${purpose}；global=全局记忆，跨项目共享）`
      : `作用域（缺省且当前仅 projects=${purpose}）`,
  }
}

/** remember：把一条稳定的知识写入记忆（跨会话持久，同 key 覆盖更新）。scope 选 projects/global。 */
export function rememberTool(stores: MemoryStores): Tool {
  return {
    name: REMEMBER,
    readOnly: false,
    capability: 'memory',
    provenanceScoped: true, // 每次调用注入会话出处（G4-19）——见 Tool.provenanceScoped

    description:
      `把一条稳定的知识写入记忆（跨会话持久）。获知项目的测试命令、目录结构、代码惯例等稳定信息后调用，供未来会话复用。key 用语义键（如 test-cmd），同 key 再次 ${REMEMBER} 覆盖更新。`,
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '语义键（如 test-cmd / build / 目录约定 / 命名惯例）' },
        content: { type: 'string', description: `记忆正文（未来 ${RECALL} 复用的内容）` },
        memoryType: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'], description: '记忆类型（缺省 project=项目约定；user=用户偏好；feedback=用户指导/教训；reference=外部资源指针）' },
        confidence: { type: 'number', description: '置信度 0-1（缺省 0.5；越高越优先召回）', minimum: 0, maximum: 1 },
        scope: scopeParam(stores, '项目记忆'),
      },
      required: ['key', 'content'],
    },
    async run(input) {
      const key = typeof input.key === 'string' ? input.key : ''
      const content = typeof input.content === 'string' ? input.content : ''
      if (!key || !content) return { kind: 'error', message: `${REMEMBER}: 缺 key/content 参数` }
      const memoryType = parseMemoryType(input.memoryType)
      const confidence = typeof input.confidence === 'number' && input.confidence >= 0 && input.confidence <= 1 ? input.confidence : undefined
      const 拒 = authorizationRefusal(stores, input.scope === 'global' ? 'global' : 'projects')
      if (拒 !== undefined) return 拒
      try {
        const store = resolveStore(stores, input.scope)
        // **来源**（G4-19）：有会话 ⇒ 记会话 id+seq；没有（MCP 等外部入口）⇒ 记「用户当面要求」。
        // 工具自己**不猜**、也不让模型提供来源（模型能编来源的话，这道闸就形同虚设）。
        await store.remember({
          key,
          content,
          // **不写 source**：默认 `manual`（模型在会话里替用户记）——这是本工具一直以来的语义，
          // 而 `auto` 是**自动提取**那条路（`runner.ts` 的 autoExtract），那条路必须有会话来源。
          origin: originFromInput(input as Record<string, unknown>),
          ...(memoryType ? { memoryType } : {}),
          ...(confidence !== undefined ? { confidence } : {}),
          // **人格归属**（人格记忆隔离）：人格会话写下的记忆带上自己的 id；公共侧不带。
          ...(stores.persona !== undefined ? { persona: stores.persona } : {}),
        })
        return { kind: 'success', output: `已记住：${key}${memoryType ? `（${memoryType}）` : ''}` }
      } catch (error) {
        return { kind: 'error', message: `${REMEMBER}: 写入失败（${error instanceof Error ? error.message : String(error)}）` }
      }
    },
  }
}

/** recall：检索记忆中与 query 相关的知识（key 或正文匹配，跨会话累积）。scope 选 projects/global（sessions 用 session_search）。 */
export function recallTool(stores: MemoryStores): Tool {
  return {
    name: RECALL,
    readOnly: true,
    capability: 'memory',
    description:
      `检索记忆中与 query 相关的知识（key 或正文匹配，跨会话累积）。新会话开工前先 ${RECALL} 既有记忆（测试命令/目录/惯例），避免重复打探。`,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词（如 test / 目录 / lint）' },
        memoryType: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'], description: '按类型过滤（缺省全类型检索）' },
        includeHistory: {
          type: 'boolean',
          description: `是否包含已失效/被取代的历史条目（缺省 false：只返回当前有效）。用 ${FORGET} 标失效的条目不会消失——需要看「以前记过什么、为什么失效」时传 true。`,
        },
        scope: stores.global
          ? { type: 'string', enum: ['projects', 'global'], description: `作用域（缺省 projects=项目记忆；global=全局记忆；历史会话用 ${SESSION_SEARCH}）` }
          : { type: 'string', enum: ['projects'], description: `作用域（缺省且当前仅 projects=项目记忆；历史会话用 ${SESSION_SEARCH}）` },
      },
      required: ['query'],
    },
    async run(input) {
      const 拒 = authorizationRefusal(stores, input.scope === 'global' ? 'global' : 'projects')
      if (拒 !== undefined) return 拒
      const query = typeof input.query === 'string' ? input.query : ''
      if (!query) return { kind: 'error', message: `${RECALL}: 缺 query 参数` }
      const memoryType = parseMemoryType(input.memoryType)
      const store = resolveStore(stores, input.scope)
      const includeHistory = input.includeHistory === true
      // 读前追平磁盘（跨进程）：别的 daluo 进程刚记下的约定也要能被这次检索看到。
      // 只在**主动检索**这一条路上付这次 stat —— 自动召回是每轮热路径，不值得每次问磁盘。
      await store.refresh()
      // **人格记忆隔离**：人格会话只可见公共 + 自己；缺省会话只可见公共。
      const ranked = store.recallRanked(query, memoryType, includeHistory, { persona: stores.persona })
      if (ranked.length === 0) return { kind: 'success', output: '无相关记忆' }
      // 相关性排序 + 预算滤噪：取前 MAX_RECALL_HITS、单条截断（防命中一堆噪音全文灌给 LLM）
      const shown = ranked.slice(0, MAX_RECALL_HITS)
      /**
       * **命中记账**（`P1-g`）：模型**真看到**的这几条才算命中（不是「库里有」、也不是「query 能匹配」）。
       * 失败不阻断检索——命中计数是排序用的遥测，读路径不该因它失败。
       */
      await store.recordHits(shown.map((h) => h.key)).catch(() => undefined)
      // includeHistory 时**逐条如实标出失效**——「失效 ≠ 删除」要在模型可见处成立，不能靠模型自己记得哪条废了
      const text = shown
        .map((h) => {
          // 原因与取代链**都报**：只报 reason 会把「被谁取代」这条最可行动的信息吃掉（模型据此去召回新 key）；
          // 用 `??` 让二者互斥则 supersededBy 永远显示不出来（本笔的测试当场抓到过这一版）。
          const mark = isCurrentFact(h)
            ? ''
            : `（已失效：${h.invalidatedReason ?? '未知原因'}${h.supersededBy !== undefined ? `，被 ${h.supersededBy} 取代` : ''}）`
          // **来源冲突要看得见**（G4-19）：同一 key 被不同来源各写过一遍 ⇒ 当前这条只是**赢家**，
          // 另外一种说法存在过。不提示的话模型会把这条当唯一事实用（而这正是「幻觉混进长期记忆」的入口）。
          const 冲突 = h.conflictingOrigins === undefined ? '' : `（另有来源：${h.conflictingOrigins.join('、')}）`
          // 年龄（`G4-53`）：调用方是模型，它**不擅长日期算术**——给「2026-09-24」还得先减今天。
          // 与自动注入同源（core 的 `session/memory-facts.ts`），两处读数必须一致。
          return `- ${h.key}: ${truncateRecallContent(h.content)}${记忆年龄后缀(h)}${mark}${冲突}`
        })
        .join('\n')
      const extra = ranked.length > shown.length ? `\n…另有 ${ranked.length - shown.length} 条未显示（收窄 query 缩小范围）。` : ''
      return { kind: 'success', output: text + extra }
    },
  }
}

/**
 * forget：把一条记忆标记**失效**（不删正文，`invalidate-don't-delete`，对齐 Tianshu）。
 *
 * 为什么要有这个工具：失效语义（schema + fold + 召回过滤）此前**只实现了读侧**——没有任何写入口，
 * 于是「记忆永远不会失效」在事实上成立（`spec/a4-memory.md` 的有效性窗口因此名存实亡）。
 * 典型触发：约定被新约定取代（传 `supersededBy`）、问题已解决（`resolved`）、用户明确说不用记了（`forgotten`）。
 */
export function forgetTool(stores: MemoryStores): Tool {
  return {
    name: FORGET,
    readOnly: false,
    capability: 'memory',
    description:
      `把一条记忆标记为**失效**（正文保留、可审计，不删除）。适用：约定过时/被新约定取代（传 supersededBy）/问题已解决/用户说不必再记。失效后 ${RECALL} 默认不再返回该条；需要回看历史时用 ${RECALL} 的 includeHistory=true。`,
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: `要失效的记忆 key（${REMEMBER} 时用的那个）` },
        reason: { type: 'string', enum: ['resolved', 'forgotten'], description: '失效原因（缺省 forgotten=不再需要；resolved=相关问题已解决）' },
        supersededBy: { type: 'string', description: '被哪个 key 取代（可选；给出后这条进入取代链，仍可审计）' },
        scope: scopeParam(stores, '项目记忆'),
      },
      required: ['key'],
    },
    async run(input) {
      const key = typeof input.key === 'string' ? input.key : ''
      if (!key) return { kind: 'error', message: `${FORGET}: 缺 key 参数` }
      const reason: MemoryInvalidationReason = input.reason === 'resolved' ? 'resolved' : 'forgotten'
      const supersededBy = typeof input.supersededBy === 'string' && input.supersededBy ? input.supersededBy : undefined
      const 拒 = authorizationRefusal(stores, input.scope === 'global' ? 'global' : 'projects')
      if (拒 !== undefined) return 拒
      try {
        const store = resolveStore(stores, input.scope)
        await store.forget({ key, reason, ...(supersededBy !== undefined ? { supersededBy } : {}), ...(stores.persona !== undefined ? { persona: stores.persona } : {}) })
        return {
          kind: 'success',
          output: `已标记失效：${key}（${reason}${supersededBy !== undefined ? `，被 ${supersededBy} 取代` : ''}）——正文保留，${RECALL} 默认不再返回`,
        }
      } catch (error) {
        return { kind: 'error', message: `${FORGET}: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}

/** recall 结果条数上限（滤噪）。 */
export const MAX_RECALL_HITS = 8
/** recall 单条正文截断字符（防超长记忆占满上下文）。 */
const MAX_RECALL_CONTENT_CHARS = 400

function truncateRecallContent(content: string): string {
  return content.length > MAX_RECALL_CONTENT_CHARS
    ? `${content.slice(0, MAX_RECALL_CONTENT_CHARS)}…（截断）`
    : content
}
