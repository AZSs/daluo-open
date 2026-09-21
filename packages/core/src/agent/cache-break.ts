/**
 * 缓存断裂归因（spec/llm-transport.md 演进「断裂归因」，G1-04）。
 *
 * **缺陷对象**：本仓有命中率数字（`session/cache-observability.ts` 的稳态命中率、短前缀/缺账判定），
 * 但**答不出「这次为什么没命中」**——上一轮 `TODO.md` 那份「87% → 98%」的实测是**人工探针**，
 * 不是产品内建归因。
 *
 * **参考实现**：claudecode `services/api/promptCacheBreakDetection.ts:30-70`——逐字段存 hash
 * （system / tools / **每个工具 schema** / model / betas / effort / extraBody…）与上一次 diff，
 * 并把「哪个工具的 description 变了」写成可复盘的 diff 文件。它的生产数据显示：工具面断裂里
 * **77% 是「工具名没变、某个 schema 变了」**——所以 per-tool 指纹不是锦上添花，是主判据。
 *
 * **本仓的取舍**：①只盯**本仓真有的字段**（system / 工具面 / 每工具 schema / model / 历史条数），
 * 不照抄 betas/effort/extraBody（那是 Anthropic 专有请求参数，本仓没有）；②「落盘」= **事件日志**
 * （append-only、唯一真相）：另写一份 `.diff` 文件等于在日志外再造一份派生物（原则①），
 * 复盘者拿事件里的 `prevSystemSeq` 指针即可取回前后两份**原文**。
 */
import { fileHash } from './content-hash.ts'

/** 一次请求的缓存相关指纹（**逐字段**——整体只给一个 hash 就归不了因）。 */
export interface PromptFingerprint {
  systemHash: string
  toolsHash: string
  /** 工具名列表（用于区分「工具增删」与「同名工具的 schema 变了」）。 */
  toolNames: readonly string[]
  /**
   * 每个工具的 schema 指纹，**拆两半**：`descriptionHash:parametersHash`。
   * 拆开是为了能说出「是哪个工具的**哪一半**变了」——参考实现的原话就是「点名哪个工具的 description 变了」，
   * 而笼统一句「grep 的 schema 变了」在复盘时不可行动（`2026-09-21` 自审 M3）。
   */
  perToolHashes: Readonly<Record<string, string>>
  model: string
  /**
   * 投影后的消息条数。只增 = 追加（安全）；**减少或与历史指纹不符 = 历史被重写**。
   */
  messageCount: number
  /** 投影整体的指纹（逐条字节）。条数相同但内容被换掉时靠它看出来。 */
  historyHash: string
  /**
   * 投影**第一条**的指纹。历史头（`[前文摘要] …`）被压缩换掉时它必变，**与追加无关**——
   * 这是「连续两次压缩、条数恰好相同」那种形态的唯一可靠信号（自审 S1）。
   */
  headHash: string
}

export type CacheBreakField = 'system' | 'tools' | 'tool-schema' | 'model' | 'history-rewritten'

/** 一条断裂点：**字段 + 前后值**（值 = 指纹或名字；正文由复盘者按 seq 取）。 */
export interface CacheBreakFinding {
  field: CacheBreakField
  before: string
  after: string
  /** 点名对象（工具名 / 增删的工具清单）。 */
  detail?: string
}

export interface CacheBreakReport {
  findings: readonly CacheBreakFinding[]
  /** 本次只是**追加**（历史变长、其余字段都没动）——不算断裂，暖前缀仍可复用。 */
  appendOnly: boolean
}

/** 算这一份「将要发给 provider 的东西」的指纹。纯函数：喂真形状可直测。 */
export function fingerprintPrompt(input: {
  system: string
  tools: readonly unknown[]
  model: string
  /** 投影后的消息（`chatMessages`）——条数、整体、头都从它派生。 */
  messages: readonly unknown[]
}): PromptFingerprint {
  const toolNames: string[] = []
  const perToolHashes: Record<string, string> = {}
  const 有序键: string[] = []
  for (const [i, t] of input.tools.entries()) {
    // **未具名条目给合成键**（原始 schema 形状）：跳过它会让「工具面变了但没名字」的形态
    // 整体指纹变了、逐条却零差异 ⇒ 一个 finding 都不产生（自审 M2）
    const 真名 = nameOf(t)
    const 键 = 真名 ?? `#${i}`
    // 形状两套都要认：LLM 工具定义是 `{type,function:{name,description,parameters}}`，
    // 原始 schema 可能直接平铺（`{name,description,parameters}`）——只读一边就会把 description 当空串。
    const shape = t as { description?: unknown; parameters?: unknown; function?: { description?: unknown; parameters?: unknown } }
    const description = shape.description ?? shape.function?.description
    const parameters = shape.function?.parameters ?? shape.parameters
    toolNames.push(键)
    // 三段：name/entry · description · parameters。**未具名条目把整条塞进第一半**——
    // 否则两条原始 schema 都叫 `#0`、哈希一样 ⇒「工具面变了却逐条零差异」（自审 M2 的洞）。
    perToolHashes[键] = [
      fileHash(真名 ?? `#${i}:${JSON.stringify(t)}`),
      fileHash(String(description ?? '')),
      fileHash(JSON.stringify(parameters ?? null)),
    ].join(':')
    有序键.push(`${键}=${perToolHashes[键]}`)
  }
  const 头 = input.messages[0]
  return {
    systemHash: fileHash(input.system),
    // **由有序的「名字=逐工具指纹」派生**（不是 `JSON.stringify(tools)`）：顺序对调也算变，
    // 且与逐工具指纹同源（自审 M2 的两条洞由这一处一起补）
    toolsHash: fileHash(有序键.join('\n')),
    toolNames,
    perToolHashes,
    model: input.model,
    messageCount: input.messages.length,
    historyHash: fileHash(JSON.stringify(input.messages)),
    headHash: fileHash(JSON.stringify(头 ?? null)),
  }
}

function nameOf(t: unknown): string | undefined {
  const fn = (t as { function?: { name?: unknown } } | null)?.function
  return typeof fn?.name === 'string' ? fn.name : undefined
}

/**
 * 与上一次请求比，这次有没有把暖前缀弄断、断在哪。
 *
 * 逐条列全（不合并成一句「变了」）——归因的价值就在于**点名**：
 * 「工具 `read_file` 的 schema 变了」比「工具有变化」可行动得多。
 */
export function diffPromptFingerprints(prev: PromptFingerprint, next: PromptFingerprint): CacheBreakReport {
  const findings: CacheBreakFinding[] = []
  if (prev.systemHash !== next.systemHash) {
    findings.push({ field: 'system', before: prev.systemHash, after: next.systemHash })
  }
  if (prev.toolsHash !== next.toolsHash) {
    const added = next.toolNames.filter((n) => !prev.toolNames.includes(n))
    const removed = prev.toolNames.filter((n) => !next.toolNames.includes(n))
    const 同名但顺序不同 =
      added.length === 0 && removed.length === 0 && prev.toolNames.join(',') !== next.toolNames.join(',')
    if (added.length > 0 || removed.length > 0) {
      findings.push({
        field: 'tools',
        before: prev.toolNames.join(','),
        after: next.toolNames.join(','),
        detail: [
          ...(added.length > 0 ? [`新增：${added.join('、')}`] : []),
          ...(removed.length > 0 ? [`移除：${removed.join('、')}`] : []),
        ].join('；'),
      })
    } else if (同名但顺序不同) {
      // 顺序也是前缀的一部分（schema 在 token 流里的先后变了 ⇒ 从那里起全失效）
      findings.push({
        field: 'tools',
        before: prev.toolNames.join(','),
        after: next.toolNames.join(','),
        detail: '工具顺序变了',
      })
    }
    // 名字没变但整体指纹变了 ⇒ 某个 schema 变了：**点名是哪个**（77% 的工具断裂属于这一类）
    for (const name of next.toolNames) {
      const before = prev.perToolHashes[name]
      const after = next.perToolHashes[name]
      if (before !== undefined && after !== undefined && before !== after) {
        findings.push({ field: 'tool-schema', before, after, detail: `${name}（${描述哪半变了(before, after)}）` })
      }
    }
  }
  if (prev.model !== next.model) {
    findings.push({ field: 'model', before: prev.model, after: next.model })
  }
  // **历史被重写**（自审 S1）：条数减少（压缩）**或**条数没变而头/整体换了（连续压缩的形态）。
  // 只判「减少」会让最该出现的场景静默——投影恒收敛到 keepMessages+1 条，两次压缩条数相同。
  if (
    next.messageCount < prev.messageCount
    || next.headHash !== prev.headHash
    || (next.messageCount === prev.messageCount && next.historyHash !== prev.historyHash)
  ) {
    findings.push({ field: 'history-rewritten', before: String(prev.messageCount), after: String(next.messageCount) })
  }
  return { findings, appendOnly: findings.length === 0 && next.messageCount > prev.messageCount }
}

/** 逐工具指纹三段（`name:description:parameters` 各自的 hash）⇒ 说得出是哪一半变了。 */
function 描述哪半变了(before: string, after: string): string {
  const 半名 = ['name/entry', 'description', 'parameters'] as const
  const 前 = before.split(':')
  const 后 = after.split(':')
  const 哪几半 = 半名.filter((_, i) => 前[i] !== 后[i])
  return `${哪几半.length === 0 ? 'schema' : 哪几半.join(' 与 ')} 变了`
}

/** 人话一句（供 `daluo usage` 与事件复盘渲染；字段名用本仓的领域词）。 */
export function describeCacheBreak(findings: readonly CacheBreakFinding[]): string {
  return findings.map(描述一条).join('；')
}

/** 单条断裂的人话（**数字要留下来**：`history-rewritten` 的 `40→3` 比「变了」有用得多）。 */
function 描述一条(f: CacheBreakFinding): string {
  switch (f.field) {
    case 'system':
      return '静态 system 变了'
    case 'tools':
      return f.detail === undefined || f.detail === '' ? '工具清单变了' : `工具清单变了（${f.detail}）`
    case 'tool-schema':
      return `工具 schema 变了（${f.detail ?? '未知工具'}）`
    case 'model':
      return `模型变了（${f.before} → ${f.after}）`
    case 'history-rewritten':
      return `历史被重写（${f.before} → ${f.after} 条）`
  }
}

/**
 * 上一次请求的指纹（**进程内运行态**，原则①豁免：进程死即灭、不参与 fold）。
 *
 * 为什么不用日志推导：日志里有 system 正文与工具面的**整体**指纹（`prompt/system` 事件），
 * 但**没有每个工具的 schema**⇒ 跨进程只能说出「工具面变了」，说不出是哪个工具。
 * 进程内留一份才能点名。**代价如实说**：重启进程后第一次请求只建基线、不归因。
 */
const baselines = new Map<string, PromptFingerprint>()

/** 表上限（同 claudecode `MAX_TRACKED_SOURCES` 的思路）：子代理撒开时不许无界增长。 */
export const MAX_TRACKED_SESSIONS = 10

export function cacheBreakBaselineFor(sessionId: string): PromptFingerprint | undefined {
  return baselines.get(sessionId)
}

export function rememberPromptFingerprint(sessionId: string, fingerprint: PromptFingerprint): void {
  // 先删再插：让 Map 的插入序 = 最近使用序，淘汰时丢「最久没动过」的那个
  baselines.delete(sessionId)
  baselines.set(sessionId, fingerprint)
  while (baselines.size > MAX_TRACKED_SESSIONS) {
    const oldest = baselines.keys().next().value
    if (oldest === undefined) break
    baselines.delete(oldest)
  }
}

/** 测试隔离用（模块级单例，同 background/sandbox 的既有做法）。 */
export function resetCacheBreakBaselines(): void {
  baselines.clear()
}
