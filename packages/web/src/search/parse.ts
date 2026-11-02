/**
 * `GET /search` 回包解析（纯函数，坏形状不炸）。
 *
 * 为什么「坏形状」不能退化成「没有命中」：旧页的呈现是 `正文命中 N 条` / `正文里没有匹配「q」的内容`
 * （`page.js:1274-1288`）——把解析失败画成空命中，就是把「不知道」说成「确实没有」。
 * 所以这里只有两种结果：**能认**（返回结构）或**认不出**（`null`，调用方按「内容检索失败」报）。
 *
 * 逐条清洗：缺 `file`/`seq` 的命中丢掉（画出来就是「第 undefined 条」）；`role` 只有 `user` 算
 * 用户，其余按旧页口径落 `assistant`（`page.js:1285` 只用 `=== 'user'` 判）；`snippet` 非串补空串。
 * 全部命中都被丢掉（而服务端明明给了非空数组）⇒ 整包认不出（`null`），不静默变空。
 */
import type { SearchHit, SearchResponse } from './types.ts'

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function hitOf(value: unknown): SearchHit | null {
  const record = recordOf(value)
  if (record === null) return null
  const file = record.file
  const seq = record.seq
  if (typeof file !== 'string' || file === '') return null
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return null
  return {
    file,
    seq,
    role: record.role === 'user' ? 'user' : 'assistant',
    snippet: stringOf(record.snippet),
    ...(typeof record.sessionId === 'string' ? { sessionId: record.sessionId } : {}),
    ...(typeof record.ts === 'string' ? { ts: record.ts } : {}),
    ...(typeof record.score === 'number' ? { score: record.score } : {}),
  }
}

/** 200 的 body → `SearchResponse`；认不出（不是对象 / 没有 `hits` 数组 / 命中全坏）⇒ `null`。 */
export function parseSearchResponse(raw: unknown): SearchResponse | null {
  const record = recordOf(raw)
  if (record === null) return null
  const rawHits = record.hits
  if (!Array.isArray(rawHits)) return null
  const hits: SearchHit[] = []
  for (const item of rawHits) {
    const hit = hitOf(item)
    if (hit !== null) hits.push(hit)
  }
  // 服务端给了非空数组、却没有一条能认：这是回包坏了，不是「没有命中」。
  if (rawHits.length > 0 && hits.length === 0) return null
  const rawSkipped = record.skipped
  return {
    hits,
    filesScanned: typeof record.filesScanned === 'number' ? record.filesScanned : 0,
    skipped: Array.isArray(rawSkipped)
      ? rawSkipped.filter((name): name is string => typeof name === 'string' && name !== '')
      : [],
  }
}
