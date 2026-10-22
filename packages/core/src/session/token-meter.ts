/**
 * Token 计量快照（`spec/token-meter.md`；`G7-20` 合并片，一并收口 `G1-50` / `P1-28`）。
 *
 * 上游参考 `@deepseek-ai/dsh-token-meter`（deepseek-harness）：`TokenMeasurement` 是「一个消费点上的
 * 请求压力与表层快照」，`baseline` 说明这份账是**实测锚定**还是**自行估算**，`surfaceDeltaTokens`
 * 是**有符号**的净变化。
 *
 * **本模块是接线，不是第二套逻辑**：锚定重算整个委托给既有的 `measureContextTokens`
 * （`G1-26` 落的那套：锚点 = 最后一次压缩之后最后一条带 usage 的 assistant，只追加前缀不变式），
 * 这里只补它没给的三样——`logRevision`、有符号的 `surfaceDeltaTokens`、表层 `surfaceTokens`。
 *
 * **口径分界的由来（别把两个数混着用）**：
 * - `surfaceTokens` = **会话表层**（`slice(1)`，与压缩阈值同口径）——「离压缩还有多远」看它；
 * - `totalTokens` = **请求总压力**（含静态 system 与工具定义）——「窗口占了多少」看它。
 * 两者之差在无锚点时**恰是静态开销**；有锚点时还含「实测锚定值 − 纯估算」的偏差。
 */
import type { ChatMessage } from '../llm/client.ts'
import { foldToLlmMessages } from '../agent/to-llm.ts'
import { foldSession } from './fold.ts'
import type { SessionEvent } from './event/schema.ts'
import { chatMessageChars, contextAnchorTokens, measureContextTokens } from './context-budget.ts'

/** 锚点来源：`usage` = 有可复用的 provider 实测；`estimated` = 服务自行估算（含「还没有过请求」）。 */
export interface TokenMeasurementBaseline {
  kind: 'usage' | 'estimated'
  /** 锚点值，**已是表层口径**（`usage` 时是实测总量扣掉静态开销，`estimated` 时就是估算的表层）。 */
  tokens: number
}

/** 一个消费点上的请求压力与表层快照（不可变；不随重放推进而增长）。 */
export interface TokenMeasurement {
  /** 生成这份快照时消费的持久事件数（= 重放到的尾部；上游同名字段的第一句语义）。 */
  logRevision: number
  baseline: TokenMeasurementBaseline
  /** **有符号**：当前表层估算 − 锚点时刻的表层估算。正 = 涨，负 = 缩（见 spec §边界 2）。 */
  surfaceDeltaTokens: number
  /** 当前请求总压力（含静态 system 与工具定义）——「这一轮真要发出去多少」。非负。 */
  totalTokens: number
  /** 当前表层估算（逐条消息之和，**不含**静态开销）——与压缩阈值同口径。 */
  surfaceTokens: number
  /**
   * 静态开销的**分项字符数**（读侧从最近一条 `prompt/system` 事件取）。
   *
   * 为什么带出来：`totalTokens − surfaceTokens` 只答得了「开销一共多少」，答不了「哪一块占的」——
   * 而这一族要问的正是后者（`P1-34` 的「先量」那一步，见 `spec/token-meter.md` 的 `G1-36`/`G1-37`）。
   * **缺什么就不给什么**：老日志没有 `prompt/system` ⇒ 两项都 `undefined`（那是「未记录」，不是量到的 0）。
   */
  overhead?: SessionOverhead
}

/**
 * 算一份 token 计量快照。
 *
 * `overheadChars` 的算法与 `request-step.ts` 装配时那份一致（静态 system + 工具定义 JSON 的字符数），
 * 这样「总量 − 表层」才是可解释的静态开销。`estimateChars` 由调用方注入（`TokenEstimator.estimateChars`
 * 或 `estimateTokens`），密度声明（`DALUO_LLM_CHARS_PER_TOKEN` 等）经它生效——本函数不认识配置。
 */
export function measureTokens(input: {
  events: readonly SessionEvent[]
  messages: readonly ChatMessage[]
  /** 静态 system + 工具定义 JSON 的字符数。 */
  overheadChars: number
  /** 字符→token 估算。 */
  estimateChars: (chars: number) => number
}): TokenMeasurement {
  const overheadTokens = input.estimateChars(input.overheadChars)
  // 表层与压缩阈值同口径：`slice(1)` 排掉首条 system（静态的那部分归开销，见 spec §边界 9）
  const surfaceTokens = input.estimateChars(
    input.messages.slice(1).reduce((sum, m) => sum + chatMessageChars(m), 0),
  )
  const 锚点 = contextAnchorTokens(input.events)
  const account = measureContextTokens({
    messages: input.messages,
    ...(锚点 === undefined ? {} : { lastPromptTokens: 锚点 }),
    overheadChars: input.overheadChars,
    estimateChars: input.estimateChars,
  })
  // 锚定不成立（无锚点 / 坏锚点：找不到归属的 assistant 或算出来是负数）⇒ 自行估算那份账。
  // **相对自己的估算没有「变化」** ⇒ delta 恒 0（不是「算不出」，是「无参照」）。
  if (account.source !== 'provider-anchored' || account.anchor === undefined) {
    return {
      logRevision: input.events.length,
      baseline: { kind: 'estimated', tokens: surfaceTokens + overheadTokens },
      surfaceDeltaTokens: 0,
      totalTokens: surfaceTokens + overheadTokens,
      surfaceTokens,
    }
  }
  // 锚点面价 = 实测总量扣掉静态开销 = 「锚点那一刻的表层」——两边同口径才能相减。
  const 锚点面价 = account.anchor.promptTokens - account.anchor.overheadTokens
  return {
    logRevision: input.events.length,
    baseline: { kind: 'usage', tokens: 锚点面价 },
    surfaceDeltaTokens: surfaceTokens - 锚点面价,
    // `account.tokens` 已是「锚点 − 开销 + 增量」⇒ 加回开销 = **实测锚点 + 增量**：
    // 保留实测精度，而不是把全量重估一遍（`spec/token-meter.md` §Solution 1 的那条推导）。
    totalTokens: account.tokens + overheadTokens,
    surfaceTokens,
  }
}

/**
 * 压力读数的**正文**（不含「当前压力」这个标签）。
 *
 * 与带标签那一版拆开，是因为消费方有两种：`daluo usage` 是**裸行**（前面没有 label，得自带标签），
 * 而 TUI 的 `/cost` `/context` 是**表格行**——左边那一列已经写着「当前压力」。此前两处都调带标签
 * 那版，实机帧里读出来是 `当前压力   当前压力 2429 tok（表层 481）…`：同一句话说两遍，还占用
 * 本来就紧张的宽度。前缀只在一处拼（见下），两种消费方就不可能各自漂。
 */
export function formatTokenMeasurementBody(m: TokenMeasurement): string {
  const 差额 = m.surfaceDeltaTokens === 0 ? '' : ` · 与锚点 ${m.surfaceDeltaTokens > 0 ? '+' : ''}${m.surfaceDeltaTokens}`
  const 来源 = m.baseline.kind === 'usage' ? '实测锚点' : '估算'
  return `${m.totalTokens} tok（表层 ${m.surfaceTokens}${差额}）· 来源 ${来源} · 读了 ${m.logRevision} 条事件`
}

/**
 * 一行人话（`cache-observability.ts` 的 `formatCacheDiagnostics` 同款薄壳）——`daluo usage` 直接贴。
 * 估算是**猜**的，所以来源要写在脸上；差额恒为 0 时不印（那是噪声，不是信息）。
 */
export function formatTokenMeasurement(m: TokenMeasurement): string {
  return `当前压力 ${formatTokenMeasurementBody(m)}`
}

/** 静态开销的分项字符数（`undefined` = 日志没记到这一块，不是量到的 0）。 */
export interface SessionOverhead {
  systemChars?: number
  toolsChars?: number
}

/** 最近一条 `prompt/system`（只在内容/工具面变化时记 ⇒ 尾部那条就是当前在用的那份）。 */
function 最近System(events: readonly SessionEvent[]): { content: string; toolsChars?: number } | undefined {
  let 最近: { content: string; toolsChars?: number } | undefined
  for (const e of events) {
    if (e.type === 'prompt/system') 最近 = { content: e.content, ...(e.toolsChars === undefined ? {} : { toolsChars: e.toolsChars }) }
  }
  return 最近
}

/** 一条 `prompt/system` 事件 → 分项。**只此一处**：计量与面板都走它，分项之和才恒等于开销。 */
function 分项Of(最近: { content: string; toolsChars?: number } | undefined): SessionOverhead {
  if (最近 === undefined) return {}
  return { systemChars: 最近.content.length, ...(最近.toolsChars === undefined ? {} : { toolsChars: 最近.toolsChars }) }
}

/**
 * 静态开销的**分项字符数**：最近一条 `prompt/system` 的 system 正文与工具定义 JSON。
 *
 * `request-step.ts` 装配时算的 `overheadChars` 就是这两项之和；读侧从前只能拿到前一项
 * （日志不带工具定义全文），于是**同一份口径在两侧不等**。现在写侧把工具面的字符数也记进那条事件
 * （`toolsChars`），读侧就能把两半分别摆出来——**分项之和 = 开销**，一个来源、两处消费
 * （计量用它算 `totalTokens`，`/context` 用它说「哪一块占的」）。
 *
 * **缺什么不给什么**：老日志没有 `prompt/system` ⇒ `{}`；有 system 但没有 `toolsChars`（老的写侧）⇒ 只有
 * `systemChars`。消费方据此说「未记录」，不拿 0 冒充量到的 0。
 */
export function sessionOverhead(events: readonly SessionEvent[]): SessionOverhead {
  return 分项Of(最近System(events))
}

/**
 * 读侧重构 + 计量：从会话事件折出「这一轮真发出去的」messages（含 system 头），再算快照。
 *
 * **为什么要有它**：活会话里 messages 在装配处现成（`request-step.ts`），但 `GET /tokens` 与
 * `daluo usage` 都是**读侧**——只拿到日志，没有活状态。两条路径共用同一份 `measureTokens`，口径一致。
 *
 * **system 从 `prompt/system` 事件取**（`schema.ts` 的 `PromptSystemSchema`）：那是「这一轮真发出去的那一份」
 * 的原文，不重算（服务端按同样输入再算一遍是第二真相）。
 *
 * **开销含工具定义那一块**（2026-10-22 起）：分项两半之和就是装配侧那份 `overheadChars`。此前读侧只含
 * system 正文，`totalTokens` 在**估算**分支上系统性偏低（少了工具面那一大块），而这一族要问的正是
 * 「哪一块占的」。老日志没有 `toolsChars` ⇒ 那半边照旧扣不掉，此时 `overhead.toolsChars` 为
 * `undefined`（消费方要说「未记录」，别印 0）。
 */
export function measureSessionTokens(
  events: readonly SessionEvent[],
  estimateChars: (chars: number) => number,
): TokenMeasurement {
  const history = foldToLlmMessages(foldSession(events))
  // system 正文与分项取自**同一条**事件（同一份来源，不可能各说各话）
  const 最近 = 最近System(events)
  const overhead = 分项Of(最近)
  const overheadChars = (overhead.systemChars ?? 0) + (overhead.toolsChars ?? 0)
  // **首条恒为 system**：`measureTokens` 的表层口径是 `slice(1)`（排掉静态 system）——老日志没有
  // `prompt/system` 事件时也要守住这个位置约定，否则 `slice(1)` 会误排掉首条真实历史。
  // 内容留空 = 「日志没记到 system 正文」的如实表达（不编造；`overheadChars` 相应为 0）。
  const messages: ChatMessage[] = [{ role: 'system', content: 最近?.content ?? '' }, ...history]
  return { ...measureTokens({ events, messages, overheadChars, estimateChars }), overhead }
}
