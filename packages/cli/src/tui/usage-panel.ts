/**
 * `/cost` 与 `/context` 的面板条目（spec/tui.md 刀25）：**读数类**命令——与 `/status` 同族，
 * 只是那两条答的是「花了多少」与「窗口占了多少」。
 *
 * **为什么是纯函数**（同 `sessions.ts` 的 `statusItems`）：面板形状只看入参，不碰 React、不碰会话，
 * 于是「哪几行会出现、没数据时说什么」不必起真 pty 就能量。IO（读会话日志）在装配方，
 * 这里只管把这些数摆成行。
 *
 * **两条口径必须分开写清**（这是本刀最要紧的一件事，`spec/token-meter.md`）：
 * · **累计**（`UsageTotals`）= 这个会话一共烧了多少（各条 `message/assistant.usage` 相加）；
 * · **当前压力**（`TokenMeasurement`）= 此刻窗口里占了多少（实测锚定 + 有符号增量）。
 * 状态栏那一段 `ctx 5/128k` 用的是**上一轮真实 promptTokens**（第三个口径：最近一次请求的实测值）。
 * 三个数不一样是**对的**，但屏上不能让它们看着像同一个数——所以 `/cost` 里两个都列，`/context` 里
 * 把三个摆在一起并写明各自的口径。
 *
 * **没量到就不显示，不编造**（全仓同一条口径）：没配定价 ⇒ 不出现金额行（在 `note` 里说清为什么）；
 * **压力行只在真有那份快照时出现**（读不出 ⇒ 整行不给，`/context` 的 note 明说「读不到」）；日志末行
 * 残破 ⇒ 照算但标出来。
 *
 * 「空会话里压力行显示 0」不算说了假话（此前头注写「一轮都没跑过 ⇒ 不出现压力行」，与实现不符，
 * 2026-10-22 更正）：空会话的压力 = **静态 system + 工具定义的估算开销**，它是真量出来的一个数；
 * 只是 mock 这类没有工具面的装配里它恰好是 0。两者别混——「量到 0」与「没量到」在屏上是两句话。
 */
import { contextThresholdTokens, type SessionCompactBudget } from '@daluo/core'
import {
  formatTokenMeasurementBody,
  SETTING_COMPACTION_BUFFER_TOKENS,
  SETTING_COMPACTION_KEEP_MESSAGES,
  SETTING_COMPACTION_KEEP_TOKENS,
  SETTING_COMPACTION_LLM_SUMMARY,
  SETTING_COMPACTION_RESERVE_OUTPUT_TOKENS,
  type CostBreakdown,
  type TokenMeasurement,
  type UsageTotals,
} from '@daluo/core/internal'

import { formatCost } from '../usage.ts'
import { type DialogItem } from './dialog.ts'
import { formatTokens } from './status-bar.ts'

/** 本会话的账（装配方读会话日志派生；一处读数、两个面板共用）。 */
export interface UsageFacts {
  /** 累计账（`sumUsage`）：一共烧了多少。 */
  累计: UsageTotals
  /** 按模型的费用拆分（`costForEvents`）；**没配定价表 ⇒ 没有这一项**（不是 0）。 */
  费用?: CostBreakdown
  /** 当前压力（`measureSessionTokens`）；日志损坏或没有可量的历史 ⇒ 没有这一项。 */
  压力?: TokenMeasurement
  /** 末行是物理残行、被只读重放忽略了（`replayFile` 的 `truncated`）。 */
  残尾: boolean
  /** 定价表配没配（`pricing.models`）：**没配就得说清金额为什么不在**，而不是让人以为花的是 0。 */
  定价已配: boolean
}

/** 缓存命中率：只有「有账」且 prompt 不为 0 时才有意义（分母为 0 不写 0%）。 */
function 命中率(累计: UsageTotals): string | undefined {
  if (累计.cachedTokens === undefined || 累计.promptTokens <= 0) return undefined
  return `${formatTokens(累计.cachedTokens)} (${Math.round((累计.cachedTokens / 累计.promptTokens) * 100)}%)`
}

/** 累计 token 那一行：`↑12k ↓3.4k = 15k`（有缓存/思维链账就再补一段）。 */
function 累计行(累计: UsageTotals): string {
  // **「不知道」不许印成 0**（2026-10-23，与 `daluo usage` 行级同一纪律）：一轮都没带回 usage 时
  // `↑0 ↓0 = 0` 是空集合求和。紧下一行的「轮次」已经说清是哪几轮没账了，这里只报事实，不再解释一遍
  // （同一屏把同一件事说两遍是噪音）。真 0（一轮都没跑）照旧印 0——那是事实。
  if (累计.withUsage === 0 && 累计.requests > 0) return '无 token 账'
  const 命中 = 命中率(累计)
  const 思维链 = 累计.reasoningTokens === undefined ? '' : ` · 思维链 ${formatTokens(累计.reasoningTokens)}`
  return `↑${formatTokens(累计.promptTokens)} ↓${formatTokens(累计.completionTokens)} = ${formatTokens(累计.totalTokens)}`
    + (命中 === undefined ? '' : ` · 缓存命中 ${命中}`)
    + 思维链
}

/**
 * `/cost` 的条目与 note。
 *
 * 顺序按「人先想知道什么」排：花了多少 → 怎么算出来的 → 一共烧了多少 token → 有没有缺账 → 现在的压力。
 */
export function costItems(f: UsageFacts): { items: DialogItem[]; note: string } {
  const items: DialogItem[] = []
  if (f.费用 !== undefined) {
    // 金额行用 `usage.ts` 那一份 `formatCost`（`daluo usage` 打印的是同一行）——同一语义不许有两张表
    items.push({ label: '本会话费用', describe: formatCost(f.费用), value: '' })
  }
  items.push({ label: '累计 token', describe: 累计行(f.累计), value: '' })
  // 有账轮数：`requests` 是全部助手轮（含没带 usage 的），两者不等就是「有轮次没记账」——那是读数的一部分
  items.push({
    label: '轮次',
    describe: f.累计.withUsage === f.累计.requests
      ? `${f.累计.requests} 轮（都有账）`
      : `${f.累计.requests} 轮（其中 ${f.累计.requests - f.累计.withUsage} 轮没带 usage——那几轮的量不在上面的账里）`,
    value: '',
  })
  // 正文版（不带「当前压力」前缀）：左边那列已经写着这个标签，再拼一次就是屏上同一句话说两遍。
  if (f.压力 !== undefined) items.push({ label: '当前压力', describe: formatTokenMeasurementBody(f.压力), value: '' })

  const 说明: string[] = []
  if (f.费用 === undefined) {
    说明.push(f.定价已配
      ? '这个会话还没有可计价的账（没有一轮带回 usage）'
      : '没配定价表（`pricing.models`）⇒ 只报 token，不报金额')
  }
  if (f.残尾) 说明.push('日志末行是残行，只读重放已忽略它（这一份账少那一条）')
  说明.push('口径：本会话日志里各次 usage 累加；「当前压力」是此刻窗口里占了多少，两者本来就不是一个数')
  return { items, note: 说明.join('；') }
}

/**
 * 压缩预算 → `/context` 要的三件读数（`P1-29` 第二批）。纯函数，算式**只有 core 一份**
 * （`contextThresholdTokens`）——壳不许自己再写一遍 `window − reserve − buffer`。
 *
 * 为什么阈值要摆到面板上：旋钮可配之后，「我改的 `reserveOutputTokens` 到底把阈值挪到哪了」
 * 没有别的地方能回答。而这个数是**真正决定什么时候开始压**的那个，比窗口本身更接近手感。
 */
export function 压缩读数(compact: SessionCompactBudget): {
  阈值: number
  保留: { messages: number; tokens: number }
  摘要: 'rule' | 'llm'
} {
  return {
    阈值: contextThresholdTokens(compact),
    保留: { messages: compact.keepMessages, tokens: compact.keepTokens },
    摘要: compact.enableLlmSummary ? 'llm' : 'rule',
  }
}

/**
 * 能改动 `/context` 那几个读数的设置键（`compaction.*`）——**从 `SETTING_*` 常量取，不抄字符串**。
 *
 * 这句话的全部用处就是「告诉用户去哪儿改」，所以它列的键必须**真的存在**：抄成字符串的话，改一次键名
 * （`P1-29` 已经改过一轮口径）就会静默指向一个读不到的键，而屏上看起来一切正常。
 * 此前那版写的是「上面四项（…）」，可实际是**五个键**（阈值那两笔扣减是两个键，不是一项）——用户按
 * 「四项」去设置里找，会以为漏了一个。这里连数量一起从列表算，不再手写。
 */
const 压缩旋钮 = [
  SETTING_COMPACTION_RESERVE_OUTPUT_TOKENS,
  SETTING_COMPACTION_BUFFER_TOKENS,
  SETTING_COMPACTION_KEEP_MESSAGES,
  SETTING_COMPACTION_KEEP_TOKENS,
  SETTING_COMPACTION_LLM_SUMMARY,
] as const

/**
 * 静态开销那一行：`1948 tok（= 压力 − 表层）· system 8.2k 字符 / 工具定义 41k 字符`。
 *
 * **两个数各说各的口径**（本仓的老规矩）：token 数是**账上算出来的**（`totalTokens − surfaceTokens`，
 * 与「当前压力」同一个来源，不是这里再估一遍），所以**不格式化**——压力行印的也是原数，两行要能相减；
 * 字符数是 `prompt/system` 事件里记的**精确值**（`formatTokens` 只是让它好读）。
 *
 * **缺什么说什么**：老日志没有 `toolsChars` ⇒ 明写「工具定义未记录」，不印 0——「量到 0」与「没量到」
 * 在屏上是两句话（这条口径 `spec/token-meter.md` 里被踩过两次）。整份分项都没有（老日志连
 * `prompt/system` 都没有）⇒ 整行不给。
 */
function 静态开销行(压力: TokenMeasurement | undefined): DialogItem | undefined {
  if (压力 === undefined) return undefined
  const 分项 = 压力.overhead
  if (分项 === undefined || (分项.systemChars === undefined && 分项.toolsChars === undefined)) return undefined
  const 开销tok = Math.max(0, 压力.totalTokens - 压力.surfaceTokens)
  const system = 分项.systemChars === undefined ? 'system 未记录' : `system ${formatTokens(分项.systemChars)} 字符`
  const 工具 = 分项.toolsChars === undefined ? '工具定义未记录' : `工具定义 ${formatTokens(分项.toolsChars)} 字符`
  return { label: '静态开销', describe: `${开销tok} tok（= 压力 − 表层）· ${system} / ${工具}`, value: '' }
}

/**
 * `/context` 的条目与 note：窗口相关的三个数摆在一起。
 *
 * `上一轮实测` 是壳那份读数（上一次请求返回的 `promptTokens`）——它与 `当前压力` 会不一样：
 * 前者是**那一刻的实测**，后者是**现在**的锚定 + 增量（中间又落了事件就会涨）。两个都列出来，
 * 谁也不是谁的替代品（这正是 `spec/token-meter.md` 说不许拿估算顶实测的原因）。
 */
export function contextItems(f: {
  窗口: number
  保留: { messages: number; tokens: number }
  /** 自动压缩的触发阈值（`窗口 − 输出预留 − buffer`，`sessionCompactBudget` 那三个数算出来的）。 */
  阈值?: number
  /** 摘要来源：`rule` = 规则摘要（零调用），`llm` = 多一次调用换可读的摘要。 */
  摘要?: 'rule' | 'llm'
  压力?: TokenMeasurement
  上一轮?: number
}): { items: DialogItem[]; note: string } {
  const items: DialogItem[] = [{ label: '窗口', describe: `${formatTokens(f.窗口)} token（配置声明的，压缩阈值与它同口径）`, value: '' }]
  // 阈值（`P1-29` 第二批）：这才是**真正决定「什么时候开始压」**的那个数，而它现在是可配的
  // （`compaction.reserveOutputTokens` / `bufferTokens`）。不给的话，用户改完设置只能靠「感觉比以前少压了」判断。
  if (f.阈值 !== undefined) {
    items.push({ label: '压缩阈值', describe: `${formatTokens(f.阈值)} token（窗口 − 输出预留 − buffer；到这儿才开始压）`, value: '' })
  }
  // 正文版（不带「当前压力」前缀，同 `/cost`）：面板左边那列就是标签。
  if (f.压力 !== undefined) items.push({ label: '当前压力', describe: formatTokenMeasurementBody(f.压力), value: '' })
  // 静态开销的**分项**（`P1-34` 的「先量」那一步，2026-10-22）：压力只答得了「一共多少」，
  // 答不了「哪一块占的」——而后者才是配额/截断的前提。token 数**从账上取**（`压力 − 表层`，与压力
  // 同一来源），字符数是日志里记的**精确值**；不在这里按密度再折一遍（那是第二条估算路径，两个数会各自漂）。
  const 开销行 = 静态开销行(f.压力)
  if (开销行 !== undefined) items.push(开销行)
  if (f.上一轮 !== undefined) items.push({ label: '上一轮实测', describe: `${formatTokens(f.上一轮)} token（上一次请求返回的 promptTokens）`, value: '' })
  items.push({ label: '压缩保留窗口', describe: `最近 ${f.保留.messages} 条 / ${formatTokens(f.保留.tokens)} token`, value: '' })
  if (f.摘要 !== undefined) {
    items.push({
      label: '摘要来源',
      describe: f.摘要 === 'llm' ? 'LLM 摘要（多一次调用，压掉的旧历史能被真正读懂）' : '规则摘要（零调用、零延迟；压掉的内容只剩截断拼接）',
      value: '',
    })
  }

  const 说明 = [
    ...(f.上一轮 === undefined
      ? ['还没量到「上一轮实测」——跑一轮才有（不拿估算顶上去）']
      : ['两个数会不一样：实测是那一刻的，压力是现在重新锚定过的']),
    '压不压由 core 的回收闸判（省不了多少就不压），`/compact` 是手动那一条',
    ...(f.压力 === undefined ? ['当前压力读不到（日志损坏）'] : []),
    // 分项的口径（`P1-34` 的「先量」）：**记了 system 却没记工具面**才是老写侧（工具面那半边扣不掉 ⇒ 说得出来）；
    // 两样都没有是「还没跑过/日志里没有 prompt/system」，那句话在这里会误导（不是格式老，是没量过）。
    ...(f.压力?.overhead?.systemChars !== undefined && f.压力.overhead.toolsChars === undefined
      ? ['工具定义那块没记在日志里（老格式）⇒ 静态开销只算得出 system 正文那半，压力因此偏低']
      : []),
    // 旋钮可配了就得说清去哪儿改（`P1-29` 第二批）：否则这几个数看着像天生的。
    // 键名与数量都从 `压缩旋钮` 算（不手写「四项」——那版把两个扣减键数成一项，少说了一个）。
    `上面这几个数都能改：设置里那 ${压缩旋钮.length} 个键 ${压缩旋钮.join(' / ')}（同名 env 兜底、设置优先；改完下次装配会话起生效）`,
    '口径见 spec/token-meter.md',
  ]
  return { items, note: 说明.join('；') }
}
