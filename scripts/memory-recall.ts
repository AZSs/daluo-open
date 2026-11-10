/**
 * 记忆自动召回的**用量报告**（`G4-54`）。数据源是会话日志本身（append-only JSONL，唯一真相）
 * 加记忆库（`memory.jsonl`，取每条 key 的最新正文当对照池）。
 *
 * **为什么需要它**：`G4-14` 的裁定是「改排序要有证据」，而证据一直是空的。`context/injected`
 * 只写「注入了哪几条」，**不写「模型用了哪条」**——没有使用信号，「召回有用吗」就只能靠印象。
 * 本脚本把三件可算的事固定下来，让这个数从一次性分析变成可复现的命令：
 *
 *   ① **规模与成本**：注入了多少条次、覆盖多少会话、多少字符。
 *   ② **词汇重合（事实类）**：注入事实的 n-gram 与「注入之后模型的全部输出」的重合率，
 *      并给**两组对照** —— 同主题但未注入的事实、不相关的事实。没有同主题对照，任何「重合」
 *      都会被「召回的事实本来就切题」解释掉（2026-11-10 实测：注入 2.04% / 同主题未注入 2.02%）。
 *   ③ **行为再犯率（规则类）**：规则类记忆的签名不是词汇而是「不再犯某件事」。对一个可结构判定
 *      的违规信号，比较「此前已注入该规则」与「未注入」两组的**再犯率**。
 *
 * **判据只认结构化字段**（2026-11-10 的教训）：第一版用「文本里出现『工作目录之外』」找违规，
 * 报出 95 条假阳性——记忆正文自己就含这几个字，而 recall 的输出又落进 `tool/result`。
 * 现在只认 `tool/result` 的 `output` 是**对象**且 `output.error` 命中；字符串输出（工具正文）
 * 与 `{matches,total}`（grep 结果）一律不看。
 *
 * 用法（只读，不写任何文件）：
 *   node scripts/memory-recall.ts                        # 统计 <cwd>/.daluo/{sessions,memory.jsonl}
 *   node scripts/memory-recall.ts --sessions <dir> --memory <file>
 *   node scripts/memory-recall.ts --json                 # 机器可读
 *
 * 样本局限要如实读：这只是**一台机器上真跑过的任务**。词面重合是「同义改写的粗代理」，只给下界；
 * 规则类只有**标了结构化信号**的那几条规则可算，且样本常常小到不足以下结论（报告里逐条给 n）。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** 一组重合率样本（0–1 的分位数，报告里按百分比印）。 */
export interface RecallSample {
  mean: number
  median: number
  /** 落在 >0 的比例——「一个字都没重」的条目有多少。 */
  nonzeroRate: number
  n: number
}

/** 规则类记忆的**可结构判定**的违规信号。 */
export interface RuleSignal {
  /** 记忆 key（`context/injected` 的 `- key: ` 前缀）。 */
  key: string
  label: string
  /** 打在 `output.error` 上的正则（只认结构化 error，不看工具正文）。 */
  violation: RegExp
  /** 「再犯」的观察窗口（事件 seq 差值）。 */
  window: number
}

export interface RuleGroup {
  violations: number
  repeats: number
}

export interface RuleOutcome {
  key: string
  label: string
  /** 违规发生**之前**该规则已注入过（规则本应生效）。 */
  afterInjection: RuleGroup
  /** 违规发生前没注入过该规则。 */
  beforeInjection: RuleGroup
}

/**
 * 「注入之后模型有没有去 `recall` 看全文」——**动作面**信号，比词面重合硬。
 *
 * 读法：`afterInjection` 的比例低 ⇒ 注入的那点内容就够用了（或模型根本没理会它，两者要靠
 * `hitInjected` 分开看）；`hitInjected` 高 ⇒ 模型**注意到了**刚注入的条目但仍想看更多
 * （正文被 `MAX_AUTO_RECALL_FACT_CHARS` 截断了）。
 */
export interface RecallUse {
  /** 全库 `recall` 调用数（含会话开头的泛查询）。 */
  calls: number
  /** 其中落在某个注入块之后（块已生效、下一块未到）的。 */
  afterInjection: number
  /** 其中 query 与**本窗口已注入**的任一正文有 4-gram 重合（= 想看的正是刚注入的那条）。 */
  hitInjected: number
  /**
   * 对照组：同一批 query 撞上**别人的**注入块的概率（每次稳定抽 5 块取均值）。
   *
   * 注入块有几百个 4-gram，短 query 随手撞上的概率本来就不低 —— 没有这个数，
   * 「5/5 都命中」根本读不出来是「模型在想那条」还是「撞谁都能撞上」。
   */
  hitOtherBlockRate: number
}

export interface MemoryRecallReport {
  sessions: number
  blocks: number
  factInjections: number
  distinctKeys: number
  /** 注入进上下文的字符总量（截断后的实际量）。 */
  injectedChars: number
  perKey: { key: string; count: number; sessions: number }[]
  overlap: {
    injected: RecallSample
    sameTopic: RecallSample
    unrelated: RecallSample
    /**
     * **对照组的取样波动区间**（换取样规模 k 与哈希盐重算若干次得到的 min–max）。
     *
     * 这是本报告最容易被忽略、也最重要的一个数：注入值是**全量**（没有抽样误差），而对照组
     * 是从事实池里抽几条——换一批对照，均值能摆动零点几个百分点。注入值落在区间内 ⇒ 这个仪器
     * **没有分辨率**，那点差值可以被抽样解释掉，不能当结论。
     *
     * 一条切题的对照都取不到时是 `undefined` —— 不许印成 `[0%, 0%]`（那是「缺账」冒充「测得零」）。
     */
    controlRange: { min: number; max: number; runs: number } | undefined
  }
  rules: RuleOutcome[]
  /** 注入后模型是否去 `recall` 看全文（动作面信号，比词面重合硬）。 */
  recall: RecallUse
  /** 事实池里读到的 key 数（对照组的规模，样本太小要看见）。 */
  factPool: number
}

/**
 * 默认规则信号表：**只有标过的规则才算**，没标的不猜。
 *
 * 加一条的门槛：这句规则失败时有**结构化**的失败回执（`output.error` 带可匹配的文案），
 * 否则只能退回词汇重合——那是事实类的口径，套到规则上会给出假答案。
 */
export const RULE_SIGNALS: readonly RuleSignal[] = [
  {
    key: 'tool_path_rejection_handling',
    label: '工具因路径越界被权限拒绝（规则：被拒后别换参数重试同类越界）',
    violation: /权限拒绝：(路径在允许的工作目录之外|bash 命令试图逃逸工作目录)/,
    window: 30,
  },
]

const 年龄后缀 = /（(?:今天|昨天|\d+ (?:天|个月|年)前)记录）$/
const 记忆块 = /\[context:memory\]\n([\s\S]*?)(?=\n\n\[context:|\s*$)/

/** 归一化：去掉所有空白（中文里换行/缩进不该影响重合判定）。 */
function 归一化(text: string): string {
  return text.replace(/\s+/g, '')
}

/** n-gram 集合（n=4：中文四字短语的量级，既能扛住标点差异又不会被常用词淹没）。 */
/**
 * 切 n-gram（缺省 4）。
 *
 * **为什么不复用 `core/src/search/gram.ts`**：那是 FTS5 短语索引的**二元组**，靠「相邻且有序」表达
 * 子串语义；这里是相似度代理，要的是「两段文字共用了多少字面」，二元组在这种用途上基线太高
 * （任何同主题文本都有大量「我们」「这个」式共享），4-gram 才有分辨力。两者口径不同，不能合并。
 */
function grams(text: string, n = 4): Set<string> {
  const t = 归一化(text)
  const out = new Set<string>()
  for (let i = 0; i + n <= t.length; i += 1) out.add(t.slice(i, i + n))
  return out
}

/** 集合 A 被 B 覆盖的比例（0 = 一个字都没重，1 = 全部重合）。 */
function 覆盖率(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0) return 0
  let hit = 0
  for (const g of a) if (b.has(g)) hit += 1
  return hit / a.size
}

function 汇总样本(values: readonly number[]): RecallSample {
  if (values.length === 0) return { mean: 0, median: 0, nonzeroRate: 0, n: 0 }
  const sorted = [...values].sort((x, y) => x - y)
  const mid = sorted.length % 2 === 0
    ? ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2
    : (sorted[Math.floor(sorted.length / 2)] ?? 0)
  return {
    mean: values.reduce((a, b) => a + b, 0) / values.length,
    median: mid,
    nonzeroRate: values.filter((v) => v > 0).length / values.length,
    n: values.length,
  }
}

/** 稳定哈希（对照组的取样必须**可复现**：同一份日志跑两次结果一致，才能进结论）。 */
function 稳定哈希(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h
}

/**
 * 从候选里稳定地取 n 个（不依赖 `Math.random`：同一份日志跑两次必须得到同一组数字）。
 *
 * `salt` 存在只为**敏感性检查**：换一批对照算一次，看结论经不经得起取样波动。
 */
function 稳定取样(candidates: readonly string[], n: number, salt = 0): string[] {
  const 键 = (x: string): number => 稳定哈希(salt === 0 ? x : `${salt}:${x}`)
  return [...candidates]
    .sort((a, b) => 键(a) - 键(b) || (a < b ? -1 : 1))
    .slice(0, n)
}

/** 一个注入窗口：模型在这一块之后产出了什么（已切 n-gram）、当时用户在问什么、注入了哪些 key。 */
interface 注入窗口 {
  out: ReadonlySet<string>
  query: ReadonlySet<string>
  keys: readonly string[]
}

/**
 * 取一组对照并算重合率（同一个窗口集合、不同 `k`/`salt` ⇒ 不同的对照样本）。
 *
 * 单独成函数是为了让**抽样波动可以被量出来**：注入值是全量，对照是抽样，两者的比较必须
 * 知道自己站在多宽的地面上。
 */
function 取样对照(
  windows: readonly 注入窗口[],
  池: ReadonlyMap<string, ReadonlySet<string>>,
  k: number,
  salt: number,
): { sameTopic: RecallSample; unrelated: RecallSample } {
  const same: number[] = []
  const diff: number[] = []
  for (const w of windows) {
    const 已注入 = new Set(w.keys)
    const 同主题: string[] = []
    const 不相关: string[] = []
    for (const [key, g] of 池) {
      if (已注入.has(key) || g.size === 0) continue
      let shared = false
      for (const gram of g) {
        if (w.query.has(gram)) {
          shared = true
          break
        }
      }
      if (shared) 同主题.push(key)
      else 不相关.push(key)
    }
    for (const key of 稳定取样(同主题, k, salt)) {
      const g = 池.get(key)
      if (g !== undefined) same.push(覆盖率(g, w.out))
    }
    for (const key of 稳定取样(不相关, k, salt)) {
      const g = 池.get(key)
      if (g !== undefined) diff.push(覆盖率(g, w.out))
    }
  }
  return { sameTopic: 汇总样本(same), unrelated: 汇总样本(diff) }
}

interface 事件 {
  type?: string
  seq?: number
  content?: unknown
  output?: unknown
  toolCallId?: string
}

/** 解析日志行（跳过格式头与 torn tail，与日志恢复层同口径）。 */
function 解析事件(content: string): 事件[] {
  const out: 事件[] = []
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('{"$daluoFormat"')) continue
    try {
      out.push(JSON.parse(line) as 事件)
    } catch {
      continue
    }
  }
  return out
}

/** 从一个 `context/injected` 块里抠出记忆条（`- key: content（…记录）`）。 */
export function 解析记忆条(block: string): { key: string; content: string }[] {
  const m = 记忆块.exec(block)
  if (m === null) return []
  const out: { key: string; content: string }[] = []
  for (const line of (m[1] ?? '').split('\n')) {
    const mm = /^- ([^:]+): (.*)$/.exec(line)
    if (mm === null) continue
    out.push({ key: mm[1] ?? '', content: (mm[2] ?? '').replace(年龄后缀, '') })
  }
  return out
}

/** 一条 `tool/result` 是不是该规则信号的违规（**只认结构化 error**）。 */
export function 是违规(event: 事件, signal: RuleSignal): boolean {
  if (event.type !== 'tool/result') return false
  const out = event.output
  if (typeof out !== 'object' || out === null || !('error' in out)) return false
  return signal.violation.test(String((out as { error?: unknown }).error))
}

/** 把一条 assistant 消息里「模型产出的一切」（正文 + 工具入参）拼成可比较的文本。 */
function 模型输出文本(event: 事件): string {
  const parts = Array.isArray(event.content) ? event.content : []
  const chunks: string[] = []
  for (const part of parts) {
    const p = part as { type?: string; text?: string; input?: unknown }
    if (p.type === 'text' && typeof p.text === 'string') chunks.push(p.text)
    else if (p.type === 'tool-call') chunks.push(JSON.stringify(p.input ?? {}))
  }
  return chunks.join('\n')
}

/** query 的 4-gram 与某块有没有交集。 */
function 撞上(q: ReadonlySet<string>, set: ReadonlySet<string>): boolean {
  for (const g of q) if (set.has(g)) return true
  return false
}

/**
 * 对照：这批 query 撞上**别人的**注入块的概率（每次稳定抽 5 块，逐块判「撞没撞」再取均值）。
 *
 * 一次只抽一块会得到 0/1 的粗糙读数；抽 5 块才看得出「随手撞上」有多容易。
 */
function 撞别的块的概率(
  calls: readonly { q: ReadonlySet<string>; 本块: ReadonlySet<string> }[],
  块列表: readonly ReadonlySet<string>[],
): number {
  if (calls.length === 0) return 0
  let 命中 = 0
  let 机会 = 0
  for (const c of calls) {
    const 别的 = 块列表.filter((b) => b !== c.本块)
    if (别的.length === 0) continue
    const 抽 = 稳定取样(
      别的.map((_, i) => `#${i}`),
      Math.min(5, 别的.length),
      c.q.size,
    )
    for (const tag of 抽) {
      const b = 别的[Number(tag.slice(1))]
      if (b === undefined) continue
      机会 += 1
      if (撞上(c.q, b)) 命中 += 1
    }
  }
  return 机会 === 0 ? 0 : 命中 / 机会
}

/**
 * 汇总一批会话日志（纯函数：同一批输入 → 同一组数字，可对着真实日志复算）。
 *
 * `factPool` 是 key → 最新正文（对照组从这里取）；没有它就只算规模与规则，重叠那节标 `n=0`。
 */
export function summarizeMemoryRecall(
  sessionContents: readonly string[],
  factPool: ReadonlyMap<string, string>,
  signals: readonly RuleSignal[] = RULE_SIGNALS,
): MemoryRecallReport {
  const perKeyCount = new Map<string, number>()
  const perKeySessions = new Map<string, number>()
  const 规则组 = new Map<string, { afterInjection: RuleGroup; beforeInjection: RuleGroup }>(
    signals.map((s) => [s.key, { afterInjection: { violations: 0, repeats: 0 }, beforeInjection: { violations: 0, repeats: 0 } }]),
  )
  const 池 = new Map<string, ReadonlySet<string>>()
  for (const [key, content] of factPool) 池.set(key, grams(content))

  const windows: 注入窗口[] = []
  // 先记下「谁在什么时候调了 recall、query 是什么」，跑完再算命中率（要拿别人的块当对照）。
  const recallCalls: { q: ReadonlySet<string>; 本块: ReadonlySet<string> }[] = []
  let recallTotal = 0
  const 块列表: ReadonlySet<string>[] = []
  let blocks = 0
  let factInjections = 0
  let injectedChars = 0

  for (const content of sessionContents) {
    const events = 解析事件(content).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
    let 末条用户 = ''
    let 窗口: { keys: string[]; 产出: string[] } | undefined
    // 当前生效的注入块（给 recall 信号判「这条注入已被看到」）：新块到达即替换，会话结束自然失效。
    let 当前块: ReadonlySet<string> | undefined
    const 注入记录 = new Map<string, number[]>()

    const 结算 = (): void => {
      if (窗口 === undefined || 窗口.产出.length === 0) return
      const out = grams(窗口.产出.join('\n'))
      if (out.size === 0) return
      windows.push({ out, query: grams(末条用户), keys: 窗口.keys })
    }

    for (const event of events) {
      if (event.type === 'message/user') {
        const c = event.content
        末条用户 = typeof c === 'string' ? c : JSON.stringify(c ?? '')
        continue
      }
      if (event.type === 'context/injected') {
        结算()
        窗口 = undefined
        const block = typeof event.content === 'string' ? event.content : ''
        const facts = 解析记忆条(block)
        if (facts.length === 0) continue
        blocks += 1
        factInjections += facts.length
        const 本会话 = new Set<string>()
        for (const f of facts) {
          injectedChars += f.content.length
          perKeyCount.set(f.key, (perKeyCount.get(f.key) ?? 0) + 1)
          本会话.add(f.key)
          const list = 注入记录.get(f.key) ?? []
          list.push(event.seq ?? 0)
          注入记录.set(f.key, list)
        }
        for (const key of 本会话) perKeySessions.set(key, (perKeySessions.get(key) ?? 0) + 1)
        窗口 = { keys: facts.map((f) => f.key), 产出: [] }
        当前块 = grams(facts.map((f) => `${f.key} ${f.content}`).join('\n'))
        块列表.push(当前块)
        continue
      }
      if (event.type === 'message/assistant') {
        const parts = Array.isArray(event.content) ? event.content : []
        for (const part of parts) {
          const p = part as { type?: string; toolName?: string; input?: { query?: unknown } }
          if (p.type !== 'tool-call' || p.toolName !== 'recall') continue
          recallTotal += 1
          if (当前块 === undefined) continue
          const q = typeof p.input?.query === 'string' ? p.input.query : ''
          recallCalls.push({ q: grams(q), 本块: 当前块 })
        }
        if (窗口 !== undefined) 窗口.产出.push(模型输出文本(event))
      }
    }
    结算()

    // 规则类：每个违规事件问两件事——此前注入了没？窗口内还犯吗？
    for (const signal of signals) {
      const 违规seq = events.filter((e) => 是违规(e, signal)).map((e) => e.seq ?? 0)
      if (违规seq.length === 0) continue
      const 注入seq = 注入记录.get(signal.key) ?? []
      const group = 规则组.get(signal.key)
      if (group === undefined) continue
      for (const seq of 违规seq) {
        const 已注入 = 注入seq.some((s) => s < seq)
        const 再犯 = 违规seq.some((s) => s > seq && s <= seq + signal.window)
        const g = 已注入 ? group.afterInjection : group.beforeInjection
        g.violations += 1
        if (再犯) g.repeats += 1
      }
    }
  }

  const recall: RecallUse = {
    calls: recallTotal,
    afterInjection: recallCalls.length,
    hitInjected: recallCalls.filter((c) => 撞上(c.q, c.本块)).length,
    hitOtherBlockRate: 撞别的块的概率(recallCalls, 块列表),
  }
  void recall

  // 注入组是**全量**（没有抽样误差），对照组是抽样 ⇒ 要把对照的波动量出来一起报。
  const injectedValues: number[] = []
  for (const w of windows) {
    for (const key of w.keys) {
      const g = 池.get(key)
      if (g !== undefined) injectedValues.push(覆盖率(g, w.out))
    }
  }
  const 默认 = 取样对照(windows, 池, 5, 0)
  const 波动: number[] = []
  for (const k of [5, 10]) {
    for (const salt of [0, 12345, 99999]) {
      const r = 取样对照(windows, 池, k, salt)
      if (r.sameTopic.n > 0) 波动.push(r.sameTopic.mean)
    }
  }

  const perKey = [...perKeyCount.entries()]
    .map(([key, count]) => ({ key, count, sessions: perKeySessions.get(key) ?? 0 }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1))

  return {
    sessions: sessionContents.length,
    blocks,
    factInjections,
    distinctKeys: perKeyCount.size,
    injectedChars,
    perKey,
    overlap: {
      injected: 汇总样本(injectedValues),
      sameTopic: 默认.sameTopic,
      unrelated: 默认.unrelated,
      // 少于 2 组就报不出「波动」：1 组的区间宽度恒为 0，看起来像「零抖动」，其实是没测。
      controlRange:
        波动.length < 2 ? undefined : { min: Math.min(...波动), max: Math.max(...波动), runs: 波动.length },
    },
    recall,
    rules: signals.map((s) => ({
      key: s.key,
      label: s.label,
      afterInjection: 规则组.get(s.key)?.afterInjection ?? { violations: 0, repeats: 0 },
      beforeInjection: 规则组.get(s.key)?.beforeInjection ?? { violations: 0, repeats: 0 },
    })),
    factPool: factPool.size,
  }
}

/** 读记忆库：key → 最新 `memory/write` 的正文（与 fold 的「后者胜」同口径）。 */
export function 读事实池(file: string): Map<string, string> {
  const pool = new Map<string, string>()
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return pool
  }
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('{"$daluoFormat"')) continue
    try {
      const e = JSON.parse(line) as { type?: string; key?: string; content?: string }
      if (e.type === 'memory/write' && typeof e.key === 'string' && typeof e.content === 'string') pool.set(e.key, e.content)
    } catch {
      continue
    }
  }
  return pool
}

/** 读日志目录并汇总。 */
export function collectMemoryRecall(sessionsDir: string, memoryFile: string, signals = RULE_SIGNALS): MemoryRecallReport {
  let files: string[] = []
  try {
    files = readdirSync(sessionsDir).filter((f) => f.endsWith('.jsonl'))
  } catch {
    files = []
  }
  const contents = files.map((f) => readFileSync(join(sessionsDir, f), 'utf8'))
  return summarizeMemoryRecall(contents, 读事实池(memoryFile), signals)
}

const pct = (v: number): string => `${(v * 100).toFixed(2)}%`

function main(argv: readonly string[]): void {
  const at = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const cwd = process.cwd()
  const sessionsDir = resolve(at('--sessions') ?? join(cwd, '.daluo', 'sessions'))
  const memoryFile = resolve(at('--memory') ?? join(cwd, '.daluo', 'memory.jsonl'))
  const report = collectMemoryRecall(sessionsDir, memoryFile)
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ sessionsDir, memoryFile, ...report }, null, 2))
    return
  }
  console.log(`日志目录：${sessionsDir}\n记忆库：${memoryFile}`)
  console.log(`\n=== 规模 ===`)
  console.log(`  ${report.sessions} 会话 / ${report.blocks} 个注入块 / ${report.factInjections} 条次 / ${report.distinctKeys} 个不同 key`)
  console.log(`  注入字符 ${report.injectedChars}（截断后的实际量）`)

  console.log(`\n=== 每条被注入的次数（前 15）===`)
  for (const row of report.perKey.slice(0, 15)) {
    const 会话比 = report.sessions > 0 ? `${((row.sessions / report.sessions) * 100).toFixed(0)}%` : '-'
    console.log(`  ${String(row.count).padStart(4)} 次 / 覆盖 ${String(row.sessions).padStart(3)} 会话（${会话比}）  ${row.key}`)
  }

  const { injected, sameTopic, unrelated, controlRange } = report.overlap
  console.log(`\n=== 词汇重合（事实类，4-gram 覆盖率；三组对照）===`)
  const line = (name: string, s: typeof injected): string =>
    `  ${name}  均值 ${pct(s.mean).padStart(7)}  中位 ${pct(s.median).padStart(7)}  非零 ${(s.nonzeroRate * 100).toFixed(0).padStart(3)}%  n=${s.n}`
  console.log(line('注入的', injected))
  console.log(line('同主题未注入', sameTopic))
  console.log(line('不相关未注入', unrelated))
  console.log(`  （对照组来自记忆库 ${report.factPool} 条；稳定取样每组每块 ≤5 条）`)
  // 仪器先自检：对照换一批样本能摆多宽？注入值在区间内就别拿这组数下结论。
  if (controlRange === undefined) {
    console.log('\n  敏感性：**无法自检** —— 记忆库里没有切题的未注入事实可当对照，')
    console.log('     下面三组数之间没有可比的分辨率，当参考看，别当结论。')
  } else {
    console.log(`\n  敏感性：换 ${controlRange.runs} 组对照取样，同主题组的均值落在 ${pct(controlRange.min)} – ${pct(controlRange.max)}`)
    const 有分辨率 = injected.mean < controlRange.min || injected.mean > controlRange.max
    console.log(有分辨率
      ? `  ⇒ 注入 ${pct(injected.mean)} 落在区间外，这组数**有分辨率**（可以接着看方向与实际差多大）`
      : `  ⇒ 注入 ${pct(injected.mean)} 落在区间**内**：这个仪器在 n=${injected.n} 下分辨不出注入与「同主题未注入」的差别，`
        + `\n     那点差值可以被抽样解释掉 —— 别用这组数下结论（要结论得靠规则类的行为信号或消融实验）`)
  }

  // 动作面：注入之后模型有没有主动去 recall 看全文。稀疏但**有分辨率**（是/否可数，不受抽样摆动）。
  const ru = report.recall
  console.log('\n=== 注入后模型是否去 recall 看全文（动作面信号）===')
  console.log(`  recall 调用 ${ru.calls} 次，其中 ${ru.afterInjection} 次发生在某个注入块之后`)
  console.log(`  那 ${ru.afterInjection} 次里，query 指向**刚注入的那条**的：${ru.hitInjected} 次`)
  console.log(`  对照：同一批 query 撞上**别人的**注入块的概率：${(ru.hitOtherBlockRate * 100).toFixed(0)}%`)
  const 命中率 = ru.afterInjection === 0 ? 0 : ru.hitInjected / ru.afterInjection
  if (ru.afterInjection === 0) {
    console.log('  ⇒ 没有一次落在注入块之后：要么注入的内容从来够用，要么模型压根不理会它 —— 这个仪器分不开，')
    console.log('     但它确实说明了「注入后没有『想看全文』的动作」这一事实本身。')
  } else if (命中率 <= ru.hitOtherBlockRate) {
    console.log('  ⇒ 撞别人的块和撞本块一样多：短 query 撞上几百个 4-gram 里的任意一个本来就不难，')
    console.log('     这组数**没有分辨率**，不能当成「模型在看刚注入的那条」。')
  } else if (命中率 === 0) {
    console.log('  ⇒ 有 recall 但 query 从不指向刚注入的条目：这些调用是会话开头的泛检索（工具描述要求的），')
    console.log('     不是「注入不够用」的补救 —— 别把两者算成同一件事。')
  } else {
    console.log(`  ⇒ 命中 ${(命中率 * 100).toFixed(0)}% vs 撞运气 ${(ru.hitOtherBlockRate * 100).toFixed(0)}%：`)
    console.log(`     方向看着对，但 n=${ru.afterInjection} 太少 —— 按撞运气 ${(ru.hitOtherBlockRate * 5).toFixed(1)}/5 的期望，`)
    console.log(`     这次恰好全中也说得通。要当证据得样本到几十次，或者换个更硬的读数。`)
  }

  console.log(`\n=== 规则类再犯率（只算标了结构化信号的规则）===`)
  for (const r of report.rules) {
    const 率 = (g: RuleGroup): string => (g.violations === 0 ? 'n=0' : `${g.repeats}/${g.violations} = ${((g.repeats / g.violations) * 100).toFixed(0)}%`)
    console.log(`  ${r.key}`)
    console.log(`    ${r.label}`)
    console.log(`    此前已注入该规则：违规 ${率(r.afterInjection)}`)
    console.log(`    此前未注入：      违规 ${率(r.beforeInjection)}`)
    if (r.afterInjection.violations < 10) {
      console.log(`    注意：已注入组只有 ${r.afterInjection.violations} 个点 —— 这个差值不足以当结论（样本小到可以被运气解释）`)
    }
  }
  if (report.rules.length === 0) console.log('  （无）')

  console.log('\n判读提醒：')
  console.log('  · 词面重合是「同义改写的粗代理」，只给**下界**；真正要看的是它**相对同主题对照**有没有优势。')
  console.log('  · 注入与同主题对照打平 = 词汇层面看不到注入的增量（差距全部由「切题」解释）。')
  console.log('  · 规则类要看 n：已注入组的点数少到十位以下时，再漂亮的百分比也可能是运气。')
  console.log('  · 这只统计「一台机器上真跑过的任务」；样本构成（任务类型）与新旧同样要看。')
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '')) {
  main(process.argv.slice(2))
}
