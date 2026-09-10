/**
 * 会话检索（spec/session-search.md）：跨会话只读派生检索——扫 cwd/.daluo/sessions/*.jsonl，
 * 抽 user/assistant 文本，复用 memory 的 splitQueryTerms（latin 词 + CJK bigram）打分。
 * **只读派生**（三原则① reconcile）：不写任何日志、不建索引文件、不落缓存——命中以 file+seq 指回既有事件日志（真相仍在 JSONL）。
 * 目录由构造注入（工具不暴露路径给 LLM）；损坏文件进 skipped 不炸（同 ls 的 [corrupt] 语义）。
 */
import { readdir, stat, readFile } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { loadEvents } from './storage/jsonl.ts'
import { isTextPart, type SessionEvent } from './event/schema.ts'
import { splitQueryTerms } from '../memory/memory.ts'

export interface SessionSearchHit {
  /** 会话日志 basename（供 daluo chat --resume）。 */
  file: string
  sessionId?: string
  seq: number
  ts: string
  role: 'user' | 'assistant'
  snippet: string
  score: number
}

export interface SessionSearchOptions {
  /** 会话目录（cwd/.daluo/sessions）。 */
  dir: string
  query: string
  /** 最多返回条数（缺省 20）。 */
  limit?: number
  /** 最多扫描文件数（按 mtime 降序取，缺省 50）。 */
  maxFiles?: number
  /** 排除当前会话（可选，缺省包含）。 */
  excludeFile?: string
}

/** 单条可检索文档（user 文本 / assistant text 块）。 */
interface Doc {
  file: string
  sessionId?: string
  seq: number
  ts: string
  role: 'user' | 'assistant'
  text: string
}

/** 从事件日志抽可检索文档（message/user content + message/assistant text 块；不含 tool/result）。 */
function extractDocs(events: readonly SessionEvent[], file: string): Doc[] {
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
    }
  }
  return docs
}

/** query terms 命中文本的得分（content 整句命中加权；term 命中累加；user 命中 +1——用户消息是意图/指令，比 assistant 回复更有检索价值）。 */
function scoreText(text: string, terms: readonly string[], query: string, role: 'user' | 'assistant'): number {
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
      if (i >= 0) { idx = i; break }
    }
  }
  if (idx < 0) idx = 0
  const start = Math.max(0, idx - 40)
  const end = Math.min(text.length, idx + 80)
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '')
}

/**
 * 跨会话检索。扫 dir 下 *.jsonl（mtime 降序取 maxFiles），抽文档打分排序，返回 top-limit。
 * 损坏文件进 skipped 不抛（loadEvents throw → 记录 basename 继续）。
 */
export async function searchSessions(opts: SessionSearchOptions): Promise<{ hits: SessionSearchHit[]; filesScanned: number; skipped: string[] }> {
  const limit = opts.limit ?? 20
  const maxFiles = opts.maxFiles ?? 50
  const query = opts.query.trim()
  if (!query) return { hits: [], filesScanned: 0, skipped: [] }

  let names: string[]
  try {
    names = (await readdir(opts.dir)).filter((n) => n.endsWith('.jsonl') && n !== opts.excludeFile)
  } catch {
    return { hits: [], filesScanned: 0, skipped: [] } // 目录不存在
  }
  // mtime 降序取前 maxFiles
  const withMtime = await Promise.all(
    names.map(async (n) => ({ name: n, mtime: await stat(join(opts.dir, n)).then((s) => s.mtimeMs).catch(() => 0) })),
  )
  withMtime.sort((a, b) => b.mtime - a.mtime)
  const picked = withMtime.slice(0, maxFiles)

  const terms = splitQueryTerms(query)
  const hits: SessionSearchHit[] = []
  const skipped: string[] = []
  for (const { name } of picked) {
    let events: SessionEvent[]
    try {
      events = await loadEvents(join(opts.dir, name))
    } catch {
      skipped.push(name)
      continue
    }
    const docs = extractDocs(events, name)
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
  }
  hits.sort((a, b) => (b.score - a.score) || (b.ts.localeCompare(a.ts)))
  return { hits: hits.slice(0, limit), filesScanned: picked.length, skipped }
}

/** 渲染命中为可读文本（session_search 工具回显）。 */
export function renderHits(hits: readonly SessionSearchHit[]): string {
  if (hits.length === 0) return '(无匹配会话)'
  return hits.map((h) => `[${h.role}] ${h.file}#${h.seq} — ${h.snippet}`).join('\n')
}
