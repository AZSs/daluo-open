/**
 * 重复工具调用提醒（advisory，对齐 dsh `@deepseek-ai/dsh-repeat-tool-reminder`）。
 * 观察连续相同（同工具 + 规范化同参数）的调用链，在配置的阈值处产出逐级提醒（gentle → detailed）。
 * **只提醒、不否决、不改写调用**——提醒以 user 消息注入（下轮 request 可见），链状态在观察点推进。
 * 关键词义取自 dsh 原始实现（sirius-base 是二次对齐，细节有出入）。
 */

/** 触发提醒的连续重复次数（升序；thresholds[0] 为 gentle 档）。 */
export const DEFAULT_THRESHOLDS: readonly number[] = [3, 5, 8]
/** detailed 提醒引用的规范化参数最大字符数。 */
export const DEFAULT_ARGUMENTS_PREVIEW_CHARS = 500

export interface RepeatReminderConfig {
  /** 触发提醒的连续重复次数（缺省 [3,5,8]；须为 ≥2 的整数、非空、无重复，否则 fail loud）。 */
  thresholds?: readonly number[]
  /** 追踪的工具名 `*` 通配 pattern；空 = 全部追踪。 */
  include?: readonly string[]
  /** 对链透明的工具名 pattern（既不计数也不重置）。 */
  exclude?: readonly string[]
  /** detailed 提醒引用的规范化参数最大字符（缺省 500）。 */
  argumentsPreviewChars?: number
}

/** gentle 首档提醒（键到 thresholds[0]，自定义首档仍保持 gentle→detailed 升级）。 */
const GENTLE_REMINDER =
  '你正在用完全相同的参数重复调用同一个工具。再次调用前仔细分析上一次的结果：'
  + '如果任务未完成，换一种方法或换一组参数，而不是重复这个调用。'

/** 后续档详细提醒：点名工具、连续次数、规范化参数。 */
function detailedReminder(toolName: string, count: number, canonicalArguments: string): string {
  return '检测到重复的工具调用：\n'
    + `- tool: ${toolName}\n`
    + `- consecutive_calls: ${count}\n`
    + `- arguments: ${canonicalArguments}\n`
    + '这些重复调用没有产生进展。不要再用完全相同参数调用该工具；'
    + '查看最新结果，选择不同的动作、不同的参数，或在证据已足够时结束任务。'
}

/**
 * 对解析后的 JSON 值做深层 key-sort：仅属性顺序不同的参数对象规范化后完全一致。
 * 参数经 request step 的 JSON.parse 输出到达，JSON 值域即整个输入域——无需处理 bigint/循环引用。
 */
function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) sorted[key] = sortJsonValue(record[key])
    return sorted
  }
  return value
}

/** 参数规范化字符串：深层 key-sort 后 stringify。 */
export function canonicalize(argumentsValue: unknown): string {
  return JSON.stringify(sortJsonValue(argumentsValue))
}

/** 编译一个 `*` 通配 pattern 为锚定 RegExp（其余正则元字符按字面匹配）。 */
function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[|\\{}()[\]^$+?.]/g, String.raw`\$&`)
  return new RegExp(`^${escaped.replaceAll('*', '.*')}$`)
}

/** 头部截断规范化参数用于 detailed 提醒，标注省略量（只约束可见文本，不约束检测——链 key 始终用全量）。 */
function previewArguments(canonical: string, cap: number): string {
  if (canonical.length <= cap) return canonical
  return `${canonical.slice(0, cap)}… (+${canonical.length - cap} more chars)`
}

/** 校验 thresholds 并归一化为升序（fail loud：空/非整数/<2/重复 → throw）。 */
export function validateThresholds(values: readonly number[]): number[] {
  if (values.length === 0) throw new Error('repeat-tool-reminder: thresholds 不能为空')
  for (const value of values) {
    if (!Number.isInteger(value) || value < 2) {
      throw new Error(`repeat-tool-reminder: 非法阈值 ${value} —— 每个阈值须为 ≥2 的整数`)
    }
  }
  if (new Set(values).size !== values.length) throw new Error('repeat-tool-reminder: thresholds 不能有重复')
  return [...values].sort((a, b) => a - b)
}

/** 连续重复链：最后被追踪调用的 identity key + 运行长度。 */
interface Chain {
  key: string
  count: number
}

/**
 * 重复调用追踪器（每会话/每次 run 一个实例——用户介入即新 run，天然重置链）。
 * 观测点推进计数：无论下游结果如何都推进（被拒的调用同样值得打断）。
 */
export class RepeatCallTracker {
  private readonly thresholds: number[]
  private readonly thresholdSet: Set<number>
  private readonly includePatterns: RegExp[]
  private readonly excludePatterns: RegExp[]
  private readonly argumentsPreviewChars: number
  private chain: Chain | undefined

  constructor(config: RepeatReminderConfig = {}) {
    this.thresholds = validateThresholds(config.thresholds ?? DEFAULT_THRESHOLDS)
    this.thresholdSet = new Set(this.thresholds)
    this.includePatterns = (config.include ?? []).map(wildcardToRegExp)
    this.excludePatterns = (config.exclude ?? []).map(wildcardToRegExp)
    const cap = config.argumentsPreviewChars ?? DEFAULT_ARGUMENTS_PREVIEW_CHARS
    if (!Number.isInteger(cap) || cap < 1) {
      throw new Error(`repeat-tool-reminder: 非法 argumentsPreviewChars ${cap} —— 须为 ≥1 的整数`)
    }
    this.argumentsPreviewChars = cap
  }

  /** 工具是否参与链（未追踪的调用透明：既不计数也不重置）。 */
  private tracked(toolName: string): boolean {
    if (this.includePatterns.length > 0 && !this.includePatterns.some((p) => p.test(toolName))) return false
    return !this.excludePatterns.some((p) => p.test(toolName))
  }

  /** 用户介入改变上下文——跨它的重复不是循环。 */
  reset(): void {
    this.chain = undefined
  }

  /**
   * 推进链一次；本次运行长度命中阈值时返回要送达的提醒文本，否则 undefined。
   * 命中 thresholds[0] → gentle；更高档 → detailed。
   */
  observe(toolName: string, input: unknown): string | undefined {
    if (!this.tracked(toolName)) return undefined
    const canonical = canonicalize(input)
    const key = JSON.stringify([toolName, canonical])
    const count = this.chain !== undefined && this.chain.key === key ? this.chain.count + 1 : 1
    this.chain = { key, count }
    if (!this.thresholdSet.has(count)) return undefined
    return count === this.thresholds[0]
      ? GENTLE_REMINDER
      : detailedReminder(toolName, count, previewArguments(canonical, this.argumentsPreviewChars))
  }
}
