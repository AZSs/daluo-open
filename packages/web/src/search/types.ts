/**
 * 会话正文检索（`GET /search`，`spec/session-search.md`）的呈现侧类型。
 *
 * 服务端契约（唯一真相 `packages/server/src/server.ts:1511-1536`）：
 * `GET /search?q=<非空>&limit=<1..100>` →
 * - 200 `{ hits, filesScanned, skipped }`（`:1535`）；
 * - 400 `{ error, code: 'bad-request' }`（空 q / 坏 limit，`:1520`/`:1526`）；
 * - 默认 limit 20、上限 100（`:465-466`）。
 *
 * `hits` 的元素形状来自 core 的 `SessionSearchHit`（`packages/core/src/session/search.ts:16-27`，
 * 由 `scoreDocs` `:135-155` 产出）：`file` 是会话日志的 **basename**（`xxx.jsonl`），
 * `seq` 指回事件日志里的那一条（真相仍在 JSONL；检索只是只读派生）。
 */
export interface SearchHit {
  /** 会话日志 basename（`s-<ts>.jsonl`）——点开命中时用它打开会话。 */
  file: string
  sessionId?: string
  /** 命中的那条事件的 seq。 */
  seq: number
  ts?: string
  role: 'user' | 'assistant'
  /** 首个命中位置 ±80 字符的摘录（服务端已压过空白）。 */
  snippet: string
  score?: number
}

export interface SearchResponse {
  hits: readonly SearchHit[]
  /** 参与扫描的会话文件数（回落扫描路径只扫最近 maxFiles 个）。 */
  filesScanned: number
  /** 读不到/损坏、**没有参与检索**的会话文件名（要如实提示，不许吞）。 */
  skipped: readonly string[]
}

/** 命中的点击出口：旧页 `subscribe(hit.file, hit.seq)`（`page.js:1286`）。 */
export interface OpenHit {
  file: string
  seq: number
}
