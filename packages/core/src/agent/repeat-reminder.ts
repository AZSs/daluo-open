/**
 * 重复工具调用**提醒 + 熔断**（对齐 dsh `@deepseek-ai/dsh-repeat-tool-reminder` 的检测语义）。
 * 观察连续相同（同工具 + 规范化同参数）的调用链，在配置的阈值处产出逐级提醒（gentle → detailed）；
 * 超过熔断档仍不换方法 → 判定「无进展」，由 `repeat-guard` step 止停（见 `DEFAULT_REPEAT_STOP_THRESHOLD`）。
 * 低档**只提醒、不否决、不改写调用**——提醒以 user 消息注入（下轮 request 可见），链状态在观察点推进。
 * 关键词义取自 dsh 原始实现（sirius-base 是二次对齐，细节有出入）。
 *
 * **等待语义**（2026-10-22，GitHub issue #1；`spec/repeat-reminder.md` 决策 10）：工具用
 * `ToolOutcome.success.unchanged = true` 自报「世界没变，我在等」时，这次调用**不进重复链**
 * （否则合法的轮询/等构建会被 exact 12 次熔断掐掉）。判据与 `doom-loop` **共用同一个状态机**
 * （`重复判定器`）——两层门判的必须是同一件事，各写一遍迟早自相矛盾。
 */
import { 重复判定器 } from './doom-loop.ts'

/** 触发提醒的连续重复次数（升序；thresholds[0] 为 gentle 档）。 */
export const DEFAULT_THRESHOLDS: readonly number[] = [3, 5, 8]
/** detailed 提醒引用的规范化参数最大字符数。 */
export const DEFAULT_ARGUMENTS_PREVIEW_CHARS = 500
/**
 * 熔断档：连续相同调用达到此数 → **停止 run**（advisory 之上的硬闸）。
 *
 * **为什么 advisory 不够**（2026-09-14 实测事故）：mock LLM 永远回同一个 tool_call、
 * 工具集只有 1 个非只读 stub、无预算 → LLM 被调 **250 次**后撞 `scheduler.MAX_STEPS=1000`
 * **抛异常**，run 崩掉、调用方拿不到 stopReason。三条旧防线都不在这：advisory 只提醒不否决、
 * denial-guard 数的是**策略拒绝**、budget-guard 要装配 budget 才生效。故给重复检测装上牙齿：
 * `[3,5,8]` 仍是提醒（给模型自纠的机会），到 **12** 次仍不换方法 → 判定「无进展」并止停。
 *
 * 取值理由：12 远高于任意正当用法（同一个工具、**完全相同的参数**连调 12 次不可能有进展），
 * 又远低于撞上步数护栏所需的量级；只在**完全相同**（同工具 + 规范化同参数）时计数，
 * 参数一变即重置——故对「换个参数继续干」零误伤（spec/repeat-reminder.md）。
 */
export const DEFAULT_REPEAT_STOP_THRESHOLD = 12

/**
 * class（类指纹）档阈值——比 exact 粗一档的判据：**同工具 + 同参数类**（见 `classOf`）。
 *
 * **为什么要有这一档**（spec/compat-guards.md 跨项目实读）：exact 只认字节相同的参数，
 * 模型「换着参数撞同一件事」（`rm -rf /tmp/a` → `/b` → `/c`）就绕过了。Tianshu 是唯一覆盖该形态的一家
 * （`src/agent/trace-store.ts:358-365` 的 exact/class 双指纹），其源码注释（`:355-357`）给了设计约束：
 * class 把不同命令归到一桶（`all grep/rg/find patterns share grep·error`），**故 class 阈值必须更高**，
 * 否则「顺序调试」会被误判。本档取 12/16（提醒/熔断），比 Tianshu 的 class `blockConsec` 9–10 与其
 * `exploration-stall` 硬阈 15 略松——宁可漏一次，也别在正常的大范围探索上误停。
 */
export const DEFAULT_CLASS_WARN = 12
/** class 档熔断（连续同类操作达到此数即停）。见 `DEFAULT_CLASS_WARN` 的取值理由。 */
export const DEFAULT_CLASS_STOP = 16
/** **活跃目标**下的 class 熔断档（放宽）：长自主任务里「连续同类操作」更正当（形态取自 Tianshu 的 goal 放宽）。 */
export const GOAL_CLASS_STOP = 24

/**
 * 等待提醒档位（决策 10）：自报在等的调用等够这么多**次**就出声一次。
 *
 * 两档而非一档的理由：等 30 次是「是不是卡了」的合理怀疑点，55 次（= `DEFAULT_WAIT_CAP` 之前
 * 最后一档）是「要么外部条件一直不动、要么工具在骗门」——但**两档都是提醒，不是熔断**：
 * 等待的终局由上层的等待上限处理，本档不新开终态（决策 10：「等待不新开终态」）。
 */
export const WAIT_NOTICE: readonly [number, number] = [30, 55]

/** 等待提醒文案（点名次数 + 给出**出路**：外部条件不动就该交由人判断，别无声地等）。 */
function waitReminder(count: number): string {
  return `⏳ 你已经连续 ${count} 次报告「没有变化」（unchanged）——外部条件可能一直没动。`
    + '如果确实在等构建/部署/外部服务，可以继续；如果等不到结果，请告诉用户当前在等什么、卡在哪里。'
}

/**
 * 参数类指纹（spec/repeat-reminder.md 决策 9）：`command` 是字符串时取**命令首个 token** 的 basename
 * （`rm -rf /tmp/a` → `bash:rm`；`/usr/bin/grep -n x` → `bash:grep`），否则取**工具名**。
 *
 * **比 Tianshu 少一维**：它的 bin 是「program + 错误类」（`grep·error`）；我们观测在**执行之前**
 * （决策 6），拿不到错误类。要补得把观测点挪到 post-execute——不做（会把提醒延后一整轮）。
 *
 * **只对 shell 工具成立**（决策 9.1）：无非空 `command` 参数 → 返回 undefined（不参与 class 档）。
 *
 * **取 program 的规则（决策 9.2，真跑踩坑后收紧）**：不能只取命令首 token——真跑实测 17 条 bash 里
 * **16 条都以 `cd <绝对路径> &&` 开头**（模型不确定 cwd 时的自然写法），首 token 全是 `cd`，
 * 于是「16 连 bash:cd」被误判成同类打转而被熔断（而它明明在稳步推进）。
 * 故：按 shell 分隔符切段 → **跳过包装前缀段**（`cd X` 这类只有包装+参数、不含真正程序的段）
 * → 取首个「非包装、非 flag、非赋值、非路径、非引号」的词作 program（最多看前 3 段）。
 * 都取不到 → undefined（透明，不计不重置）。**宁可漏判，不可误停**（本闸是熔断闸）。
 */
export function classOf(toolName: string, input: unknown): string | undefined {
  const command = (input as Record<string, unknown> | null | undefined)?.command
  if (typeof command !== 'string') return undefined
  for (const segment of command.split(/&&|\|\||;|\||\n/).slice(0, 3)) {
    const program = programOf(segment)
    if (program) return `${toolName}:${program}`
  }
  return undefined
}

/** 包装前缀 / 内建：它们不构成「这一类操作」的类指纹。 */
const WRAPPER_PROGRAMS = new Set([
  'cd', 'pushd', 'popd', 'env', 'time', 'timeout', 'nohup', 'sudo', 'doas', 'command', 'exec',
  'nice', 'ionice', 'setsid', 'stdbuf', 'unbuffer', 'export', 'set', 'unset', 'source', 'builtin',
])

function basenameOf(token: string): string {
  return token.split('/').pop() ?? token
}

/**
 * 从单个命令段取「可信 program」：跳过包装前缀（`cd X` 的 X 是路径不是程序；`timeout 30` 的 30 是数字）、
 * flag、赋值；第一个剩下的词即程序（**允许绝对路径形态**，如 `/usr/bin/grep`）。
 * 段首就不是可信形态（引号/赋值/flag）→ undefined（该段无程序，继续看下一段；宁可漏判不可误停）。
 */
function programOf(segment: string): string | undefined {
  const tokens = segment.trim().split(/\s+/).filter(Boolean)
  let i = 0
  while (i < tokens.length) {
    const base = basenameOf(tokens[i]!)
    if (!WRAPPER_PROGRAMS.has(base)) break
    // cd/pushd 的**目标路径**要一起跳过；其余包装只跳自己的 flag/赋值/纯数字参数
    if (base === 'cd' || base === 'pushd' || base === 'popd') {
      i += 2
      continue
    }
    i += 1
    while (i < tokens.length) {
      const t = tokens[i]!
      if (t.startsWith('-') || t.includes('=') || /^\d+$/.test(t)) i += 1
      else break
    }
  }
  const tok = tokens[i]
  if (tok === undefined) return undefined
  if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('-') || tok.includes('=')) return undefined
  return basenameOf(tok) || undefined
}

/**
 * 观测时随调用一起送进来的**工具元数据**（tool-dispatch 从注册表取，不新增通道）。
 * `shell` 决定该调用是否参与 class 档（决策 9.1）。
 */
export interface RepeatCallMeta {
  shell?: boolean
}

export interface RepeatReminderConfig {
  /** 触发提醒的连续重复次数（缺省 [3,5,8]；须为 ≥2 的整数、非空、无重复，否则 fail loud）。 */
  thresholds?: readonly number[]
  /** 追踪的工具名 `*` 通配 pattern；空 = 全部追踪。 */
  include?: readonly string[]
  /** 对链透明的工具名 pattern（既不计数也不重置）。 */
  exclude?: readonly string[]
  /** detailed 提醒引用的规范化参数最大字符（缺省 500）。 */
  argumentsPreviewChars?: number
  /** class 档提醒阈值（缺省 `DEFAULT_CLASS_WARN`；须为 ≥2 的整数，否则 fail loud）。 */
  classWarnThreshold?: number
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

/** class 档提醒（同工具、参数各不相同但同类）：点名**类**与次数，说明「换参数不等于换方法」。 */
function classReminder(className: string, count: number): string {
  return '检测到连续的同一种类操作：\n'
    + `- class: ${className}\n`
    + `- consecutive_calls: ${count}\n`
    + '这些调用参数各不相同，但属于同一类操作，已连续多次没有产生进展。'
    + '换参数不等于换方法——请先分析上几次的结果：要么换一种完全不同的做法，要么结束任务。'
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

/** 连续重复链：最后被追踪调用的 identity key + 工具名 + 运行长度。 */
interface Chain {
  key: string
  toolName: string
  count: number
}

/** 连续**同类**链（决策 9）：最后被追踪调用的类指纹 + 工具名 + 运行长度。 */
interface ClassChain {
  className: string
  toolName: string
  count: number
}

/** 当前重复链（熔断判据的输入）：工具名 + 连续次数。 */
export interface RepeatStreak {
  toolName: string
  count: number
}

/** 当前**同类**链（决策 9）：类指纹 + 工具名 + 连续次数。 */
export interface ClassStreak {
  className: string
  toolName: string
  count: number
}

/** 熔断记录（`repeat-guard` step 置、runner 读来生成终止说明与 stopReason）。 */
export interface RepeatStop {
  /** 命中的档：exact（参数完全相同，含 `RepeatStreak` 字段）或 class（同工具同类，含 `className`）。 */
  kind: 'exact' | 'class'
  toolName: string
  /** class 档的类指纹（`bash:rm` 等）；exact 档无。 */
  className?: string
  count: number
  /** 本次装配的熔断档（说明里要给具体数字；class 档在活跃目标下是放宽后的值）。 */
  stopAt: number
}

/**
 * 熔断的终止说明（写进返回文本——调用方/用户一眼看到「为什么停在这儿」，
 * 与 `describeBudgetStop` 同形：点名哪条闸 + 具体阈值 + 后续怎么办）。
 */
export function describeRepeatStop(stop: RepeatStop): string {
  const what = stop.kind === 'exact'
    ? `工具 ${stop.toolName} 被以完全相同的参数连续调用了 ${stop.count} 次`
    : `工具 ${stop.toolName} 的同类操作（class=${stop.className}）被连续调用了 ${stop.count} 次`
  return `⛔ 检测到无进展的死循环：${what}（熔断阈值 ${stop.stopAt}），这些调用没有产生新信息——本次执行已被停止。`
    + '请换一种方法、改一处参数之外的东西，或由人工介入调整任务后重试。'
}

/**
 * 重复调用追踪器（每会话/每次 run 一个实例——用户介入即新 run，天然重置链）。
 * 观测点推进计数：无论下游结果如何都推进（被拒的调用同样值得打断）。
 */
export class RepeatCallTracker {
  private readonly thresholds: number[]
  private readonly thresholdSet: Set<number>
  private readonly classWarnThreshold: number
  private readonly includePatterns: RegExp[]
  private readonly excludePatterns: RegExp[]
  private readonly argumentsPreviewChars: number
  /** exact 链的**判据本体**（等待语义在这里；与 `doom-loop` 共用同一台状态机）。 */
  private readonly 判定器 = new 重复判定器()
  private chain: Chain | undefined
  private classChain: ClassChain | undefined

  constructor(config: RepeatReminderConfig = {}) {
    this.thresholds = validateThresholds(config.thresholds ?? DEFAULT_THRESHOLDS)
    this.thresholdSet = new Set(this.thresholds)
    this.includePatterns = (config.include ?? []).map(wildcardToRegExp)
    this.excludePatterns = (config.exclude ?? []).map(wildcardToRegExp)
    const classWarn = config.classWarnThreshold ?? DEFAULT_CLASS_WARN
    if (!Number.isInteger(classWarn) || classWarn < 2) {
      throw new Error(`repeat-tool-reminder: 非法 classWarnThreshold ${classWarn} —— 须为 ≥2 的整数`)
    }
    this.classWarnThreshold = classWarn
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
    this.判定器.重置()
    this.chain = undefined
    this.classChain = undefined
  }

  /** 当前重复链（exact，无链 → undefined）；熔断 step 读它判「是否已无进展」。 */
  lastChain(): RepeatStreak | undefined {
    return this.chain === undefined ? undefined : { toolName: this.chain.toolName, count: this.chain.count }
  }

  /** 当前同类链（class，决策 9）；熔断 step 读它判「同类操作是否已无进展」。 */
  lastClassChain(): ClassStreak | undefined {
    return this.classChain === undefined
      ? undefined
      : { className: this.classChain.className, toolName: this.classChain.toolName, count: this.classChain.count }
  }

  /**
   * 执行**后**回喂：这次调用的结果有没有自报「在等」（`ToolOutcome.success.unchanged`）。
   *
   * 为什么观测在**执行前**而结论在**执行后**：观测点前置是为了让提醒在下一轮 request 里可见
   * （决策 6）；但「是不是在等」只有跑完才知道。故判据分两步——`observe` 判「算不算重复」，
   * 本方法把结果记给下一次 `observe` 用。**不传/漏传一律按「没在等」**（默认不豁免）。
   */
  记结果(在等: boolean): void {
    this.判定器.记结果(在等)
  }

  /**
   * 推进 exact 与 class 两条链各一次；命中阈值时返回要送达的提醒文本，否则 undefined。
   *
   * 两条链**互相独立**：exact 链被「换参数」打断时 class 链继续增长（这正是 class 档的用途）。
   * 提醒优先级 exact > class（更具体）。命中 exact `thresholds[0]` → gentle；更高档 → detailed。
   */
  observe(toolName: string, input: unknown, meta: RepeatCallMeta = {}): string | undefined {
    if (!this.tracked(toolName)) return undefined
    const canonical = canonicalize(input)
    const key = JSON.stringify([toolName, canonical])
    const 判定 = this.判定器.判(key)
    const exactCount = 判定.次数
    // 等待中（次数 0）：**不留链**。`lastChain()` 是熔断 step 的输入，留一条 count=0 的链等于
    // 给下游一个「存在但没到阈值」的假事实；undefined 才是诚实的「这轮没发生重复」。
    this.chain = exactCount > 0 ? { key, toolName, count: exactCount } : undefined

    // **等待对两条链都透明**（决策 10）：exact 已经由判定器挡住，class 也得挡住——否则
    // `bash("<poll>")` 连打 20 次照样攒满 class 12 提醒 / 16 熔断，issue #1 的形态就地复发。
    // 且**不动 class 链**（不 +1 也不接着旧值）：留着旧值等于说「等待那 20 次是同一条连续链的一部分」，
    // 那是假事实——等待是一段间隔，回来后同类操作从 1 重新数。
    if (判定.等待) {
      this.classChain = undefined
      return 判定.等待次数 === WAIT_NOTICE[0] || 判定.等待次数 === WAIT_NOTICE[1]
        ? waitReminder(判定.等待次数)
        : undefined
    }

    // class 档**只对 shell 工具**计数（决策 9.1）：非 shell / 提取不到 program → 对 class 链透明
    // （既不计数也不重置——与 exclude 同语义）。只读探索（read/grep ×N）是进展，不是同类打转。
    const className = meta.shell === true ? classOf(toolName, input) : undefined
    let classCount: number | undefined
    if (className !== undefined) {
      classCount = this.classChain !== undefined && this.classChain.className === className
        ? this.classChain.count + 1
        : 1
      this.classChain = { className, toolName, count: classCount }
    }

    if (this.thresholdSet.has(exactCount)) {
      return exactCount === this.thresholds[0]
        ? GENTLE_REMINDER
        : detailedReminder(toolName, exactCount, previewArguments(canonical, this.argumentsPreviewChars))
    }
    if (className !== undefined && classCount === this.classWarnThreshold) return classReminder(className, classCount)
    return undefined
  }
}
