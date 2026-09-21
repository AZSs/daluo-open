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
  /** 每个工具的 schema 指纹（含 name/description/parameters 的序列化）。 */
  perToolHashes: Readonly<Record<string, string>>
  model: string
  /**
   * 投影后的消息条数。**只增 = 追加（安全）；减少 = 历史被重写**（本仓唯一的形态是压缩）。
   * 为什么不用历史哈希：投影是**只追加**构造的（`request-invariant.ts` 逐条比对重建结果），
   * 条数不减即视为只追加；另存一份历史哈希就是第二份真相。
   */
  messageCount: number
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
  messageCount: number
}): PromptFingerprint {
  const toolNames: string[] = []
  const perToolHashes: Record<string, string> = {}
  for (const t of input.tools) {
    const name = nameOf(t)
    if (name === undefined) continue
    toolNames.push(name)
    perToolHashes[name] = fileHash(JSON.stringify(t))
  }
  return {
    systemHash: fileHash(input.system),
    toolsHash: fileHash(JSON.stringify(input.tools)),
    toolNames,
    perToolHashes,
    model: input.model,
    messageCount: input.messageCount,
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
    }
    // 名字没变但整体指纹变了 ⇒ 某个 schema 变了：**点名是哪个**（77% 的工具断裂属于这一类）
    for (const name of next.toolNames) {
      const before = prev.perToolHashes[name]
      const after = next.perToolHashes[name]
      if (before !== undefined && after !== undefined && before !== after) {
        findings.push({ field: 'tool-schema', before, after, detail: name })
      }
    }
  }
  if (prev.model !== next.model) {
    findings.push({ field: 'model', before: prev.model, after: next.model })
  }
  if (next.messageCount < prev.messageCount) {
    findings.push({ field: 'history-rewritten', before: String(prev.messageCount), after: String(next.messageCount) })
  }
  return { findings, appendOnly: findings.length === 0 && next.messageCount > prev.messageCount }
}

/** 人话一句（供 `daluo usage` 与事件复盘渲染；字段名用本仓的领域词）。 */
export function describeCacheBreak(findings: readonly CacheBreakFinding[]): string {
  const 词: Record<CacheBreakField, string> = {
    system: '静态 system',
    tools: '工具清单',
    'tool-schema': '工具 schema',
    model: '模型',
    'history-rewritten': '历史被重写',
  }
  return findings
    .map((f) => (f.field === 'tool-schema' ? `${词[f.field]}（${f.detail ?? '?'}）变了` : f.detail === undefined ? `${词[f.field]}变了` : `${词[f.field]}${f.detail}`))
    .join('；')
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
