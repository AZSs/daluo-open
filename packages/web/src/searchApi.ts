/**
 * 会话内容检索的 Web 客户端（模块 22）：`GET /search?q=&all=1`。
 *
 * 跨工作区检索的命中带 `workspace`/`root`（服务端从工作区登记表取）；页面据此自动切根再打开。
 * 默认（不带 `all=1`）仍只搜活动根——这是既有契约，不改。
 */
import { 请求 } from './apiHttp.ts'

export interface SearchHitData {
  readonly file: string
  readonly sessionId?: string
  readonly seq: number
  readonly ts: string
  readonly role: 'user' | 'assistant'
  readonly snippet: string
  readonly score: number
  readonly workspace: string
  readonly root: string
}

export interface SearchAllResult {
  readonly hits: readonly SearchHitData[]
  readonly filesScanned: number
  readonly skipped: readonly string[]
}

/** 跨工作区内容检索（只在搜索框有非空查询时调；空查询由页面直接短路）。 */
export function fetchAllWorkspaceSearch(query: string, limit = 20): Promise<SearchAllResult> {
  return 请求<SearchAllResult>(`/search?all=1&limit=${String(limit)}&q=${encodeURIComponent(query)}`)
}
