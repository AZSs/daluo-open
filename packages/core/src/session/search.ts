/**
 * 会话检索（spec/session-search.md）：跨会话只读派生检索——扫 cwd/.daluo/sessions/*.jsonl，
 * 抽 user/assistant 文本，复用 memory 的 splitQueryTerms（latin 词 + CJK bigram）打分。
 * **只读派生**（三原则① reconcile）：不写任何日志；命中以 file+seq 指回既有事件日志（真相仍在 JSONL）。
 * 目录由构造注入（工具不暴露路径给 LLM）；损坏文件进 skipped 不炸（同 ls 的 [corrupt] 语义）。
 *
 * **召回/排序解耦**（spec/derived-index.md 第一实例）：可选 `index` 提供 FTS5 召回，
 * `scoreDocs` 排序逻辑与内存扫描路径**完全相同**——索引只替换召回来源，不改变排序语义。
 * 索引不可用/失败 → 回落 `scanDocs`（fail-soft，功能零降级）。
 */
import { readdir, stat } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { loadEvents } from './storage/jsonl.ts'
import { 是会话日志名 } from './compress.ts'
import { isTextPart, type SessionEvent } from './event/schema.ts'
import { splitQueryTerms } from './search-terms.ts'
import type { SessionIndex } from './search-index.ts'

export interface SessionSearchHit {
  /** 会话日志 basename（供 daluo chat --resume）。 */
  file: string
  sessionId?: string
  seq: number
  ts: string
  role: 'user' | 'assistant' | 'tool'
  snippet: string
  score: number
}

/** 单条可检索文档（user 文本 / assistant text 块 / **tool/result 正文**）。两条召回路径的公共单位。 */
export interface Doc {
  file: string
  sessionId?: string
  seq: number
  ts: string
  role: 'user' | 'assistant' | 'tool'
  text: string
}

export interface SessionSearchOptions {
  /** 会话目录（cwd/.daluo/sessions）。 */
  dir: string
  query: string
  /** 最多返回条数（缺省 20）。 */
  limit?: number
  /** 最多扫描文件数（按 mtime 降序取，缺省 50）。仅扫描回落路径生效——索引覆盖全部文件。 */
  maxFiles?: number
  /** 排除当前会话（可选，缺省包含）。 */
  excludeFile?: string
  /** 可选派生索引；提供则优先用其召回，失败回落扫描。 */
  index?: SessionIndex
}

/**
 * 单条 tool/result 进索引的正文上限（字符）：与**单条结果预算**同量级（`spec/result-budget.md` 缺省 50k）。
 *
 * 为什么不能只留头部几 KB：报错/结论常在大段输出的**中段**——头截断会让「明明搜得到的关键词搜不到」，
 * 而检索正是折叠后回查的唯一入口。超预算的原文在写入侧已被换成落盘 stub（`<persisted-output>`），
 * 所以这里实际很少截断；截断只防异常大的历史日志把索引撑爆。
 */
export const SEARCH_TOOL_RESULT_MAX_CHARS = 50_000

/**
 * tool/result 的检索正文：字符串原样、其它 JSON 串化；超上限截断（够召回即可，找回原文走 seq）。
 *
 * 为什么**必须**收进检索面（`P0-5`）：压缩/裁剪后摘要只说「原文还在日志里」，而 `session_search`
 * 此前**不索引 tool/result** ⇒ 模型只能看到 user/assistant 文本，被折叠的工具输出（构建日志、
 * 报错、命令回显——恰恰是最需要回查的那类证据）永远搜不到。那是「指路行过度承诺」的真因。
 */
function toolResultSearchText(output: unknown): string {
  let text: string
  if (typeof output === 'string') text = output
  else {
    try {
      text = JSON.stringify(output) ?? String(output)
    } catch {
      text = String(output)
    }
  }
  return text.length > SEARCH_TOOL_RESULT_MAX_CHARS ? text.slice(0, SEARCH_TOOL_RESULT_MAX_CHARS) : text
}

/** 从事件日志抽可检索文档（message/user content + message/assistant text 块 + tool/result 正文）。 */
export function extractDocs(events: readonly SessionEvent[], file: string): Doc[] {
  const docs: Doc[] = []
  let sessionId: string | undefined
  for (const e of events) {
    if (e.type === 'session/created') {
      sessionId = e.sessionId
      continue
    }
    if (e.type === 'message/user') {
      if (e.content.trim()) docs.push({ file, sessionId, seq: e.seq, ts: e.ts, role: 'user', text: e.content })
    } else if (e.type === 'message/assistant') {
      const text = e.content.filter(isTextPart).map((p) => p.text).join('\n').trim()
      if (text) docs.push({ file, sessionId, seq: e.seq, ts: e.ts, role: 'assistant', text })
    } else if (e.type === 'tool/result') {
      // 错误结果也收：报错原文往往正是要回查的证据
      const text = toolResultSearchText(e.output).trim()
      if (text) docs.push({ file, sessionId, seq: e.seq, ts: e.ts, role: 'tool', text })
    }
  }
  return docs
}

/**
 * 扫描目录重放（索引不可用时的回落路径）。
 *
 * **`filesScanned` 与 `totalFound` 是两回事**（`G4-13`）：回落路径按 mtime 降序**只取最近 `maxFiles` 个**
 * （缺省 50），所以目录里更早的会话**根本没参与**这次检索 —— 不把它报出来，「没搜到」就会被读成
 * 「历史上没有」（而真相是「没扫到那一批」）。
 */
export async function scanDocs(
  dir: string,
  excludeFile: string | undefined,
  maxFiles: number,
): Promise<{ docs: Doc[]; filesScanned: number; totalFound: number; skipped: string[] }> {
  let names: string[]
  try {
    names = (await readdir(dir)).filter((n) => 是会话日志名(n) && n !== excludeFile)
  } catch {
    return { docs: [], filesScanned: 0, totalFound: 0, skipped: [] } // 目录不存在
  }
  // mtime 降序取前 maxFiles
  const withMtime = await Promise.all(
    names.map(async (n) => ({ name: n, mtime: await stat(join(dir, n)).then((s) => s.mtimeMs).catch(() => 0) })),
  )
  withMtime.sort((a, b) => b.mtime - a.mtime)
  const picked = withMtime.slice(0, maxFiles)

  const docs: Doc[] = []
  const skipped: string[] = []
  for (const { name } of picked) {
    try {
      docs.push(...extractDocs(await loadEvents(join(dir, name)), name))
    } catch {
      skipped.push(name) // 损坏文件不炸整次检索
    }
  }
  return { docs, filesScanned: picked.length, totalFound: names.length, skipped }
}

/** query terms 命中文本的得分（content 整句命中加权；term 命中累加；user 命中 +1——用户消息是意图/指令，比 assistant 回复更有检索价值）。 */
function scoreText(text: string, terms: readonly string[], query: string, role: 'user' | 'assistant' | 'tool'): number {
  const lower = text.toLowerCase()
  let score = 0
  if (lower.includes(query.toLowerCase())) score += 3
  for (const t of terms) {
    if (lower.includes(t.toLowerCase())) score += 1
  }
  if (score > 0 && role === 'user') score += 1
  return score
}

/** 首个命中位置 ±80 字符的 snippet。 */
function snippetOf(text: string, terms: readonly string[], query: string): string {
  const lower = text.toLowerCase()
  let idx = lower.indexOf(query.toLowerCase())
  if (idx < 0) {
    for (const t of terms) {
      const i = lower.indexOf(t.toLowerCase())
      if (i >= 0) {
        idx = i
        break
      }
    }
  }
  if (idx < 0) idx = 0
  const start = Math.max(0, idx - 40)
  const end = Math.min(text.length, idx + 80)
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '')
}

/** 排序（两条召回路径共用）：打分 → score desc + ts desc tiebreak → top-limit。 */
export function scoreDocs(docs: readonly Doc[], query: string, limit: number): SessionSearchHit[] {
  const terms = splitQueryTerms(query)
  const hits: SessionSearchHit[] = []
  for (const d of docs) {
    const score = scoreText(d.text, terms, query, d.role)
    if (score <= 0) continue
    hits.push({
      file: basename(d.file),
      ...(d.sessionId ? { sessionId: d.sessionId } : {}),
      seq: d.seq,
      ts: d.ts,
      role: d.role,
      snippet: snippetOf(d.text, terms, query),
      score,
    })
  }
  hits.sort((a, b) => (b.score - a.score) || (b.ts.localeCompare(a.ts)))
  return hits.slice(0, limit)
}

/**
 * 跨会话检索。优先用索引召回（FTS5），索引不可用/失败 → 回落全量扫描（fail-soft）。
 * 损坏文件进 skipped 不抛（loadEvents throw → 记录 basename 继续）。
 */
export async function searchSessions(
  opts: SessionSearchOptions,
): Promise<{ hits: SessionSearchHit[]; filesScanned: number; totalFound: number; skipped: string[] }> {
  const limit = opts.limit ?? 20
  const query = opts.query.trim()
  if (!query) return { hits: [], filesScanned: 0, totalFound: 0, skipped: [] }

  // 索引召回 —— 失败/不可用返回 null，回落扫描
  const retrieved = opts.index ? await opts.index.retrieve(query, opts.dir, opts.excludeFile) : null
  const { docs, filesScanned, totalFound, skipped } =
    retrieved ?? (await scanDocs(opts.dir, opts.excludeFile, opts.maxFiles ?? 50))

  return { hits: scoreDocs(docs, query, limit), filesScanned, totalFound, skipped }
}

/**
 * 命中行的时间只到**分钟**（`P1-42`）：`ts` 是 ISO 串，秒/毫秒对「这条结论是新的还是旧的」
 * 没有信息量却要多占字符；形状不像 ISO（短串）就原样透出——渲染层不猜。
 */
function 短时间(ts: string): string {
  return ts.length >= 16 ? ts.slice(0, 16).replace('T', ' ') : ts
}

/**
 * 渲染命中为可读文本（session_search 工具回显）。每行都带 `@时间`：检索回的结论有新旧之别，
 * 缺了时间「上次说的可用方案」与「三年前的同名方案」在输出上无法区分 ⇒ 模型无法判它是否已过期。
 */
export function renderHits(hits: readonly SessionSearchHit[]): string {
  if (hits.length === 0) return '(无匹配会话)'
  return hits.map((h) => `[${h.role}] ${h.file}#${h.seq} @${短时间(h.ts)} — ${h.snippet}`).join('\n')
}
