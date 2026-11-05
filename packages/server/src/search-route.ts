/**
 * `GET /search` 的实现（模块 22 从 server.ts 抽出：载体只留一行 spread/调用）。
 *
 * 两种口径：
 * - 默认（既有契约）：只搜**活动根**的 `sessions/`，可走派生索引；
 * - `all=1`（模块 22）：当前根 + 工作区登记表里的根，逐根扫盘（索引按根建，跨根不混用），
 *   命中带 `workspace`/`root` 供页面切根打开。
 */
import {
  WorkspaceLog,
  globalWorkspaceRegistryFile,
  searchSessions,
  sessionsDirOf,
  type SessionIndex,
} from '@daluo/core/internal'
import { projectNameOf } from './project.ts'

const DEFAULT_SEARCH_LIMIT = 20
const MAX_SEARCH_LIMIT = 100
const NOSNIFF = { 'x-content-type-options': 'nosniff' }

export interface SearchRouteDeps {
  readonly url: URL
  readonly activeRoot: string
  readonly configDir: string
  readonly buildTools: () => Promise<{ readonly sessionIndex?: SessionIndex }>
}

function 响应(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...NOSNIFF },
  })
}

export async function 搜索响应(deps: SearchRouteDeps): Promise<Response> {
  const query = (deps.url.searchParams.get('q') ?? '').trim()
  // 空查询**拒绝**（不是空结果）：空结果看起来像「搜过了、确实没有」
  if (query === '') return 响应(400, { error: '缺 q（非空查询串）', code: 'bad-request' })
  const rawLimit = deps.url.searchParams.get('limit')
  const limit = rawLimit === null ? DEFAULT_SEARCH_LIMIT : Number(rawLimit)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
    return 响应(400, { error: `limit 必须是 1..${MAX_SEARCH_LIMIT} 的整数`, code: 'bad-request' })
  }

  if (deps.url.searchParams.get('all') === '1') {
    // 跨工作区检索：已登记工作区 + 当前根，各扫自己的 sessions 目录。
    // 索引是按根建的——跨根检索不走索引（否则会把别根的向量/字典混进来），扫盘 fail-soft。
    const registry = await WorkspaceLog.restore(globalWorkspaceRegistryFile(deps.configDir))
    const roots = [...new Set([deps.activeRoot, ...registry.list().map((w) => w.root)])]
    const 各根 = await Promise.all(roots.map(async (root) => ({
      root,
      name: projectNameOf(root),
      result: await searchSessions({ dir: sessionsDirOf(root), query, limit }),
    })))
    const hits = 各根
      .flatMap(({ root, name, result }) => result.hits.map((hit) => ({ ...hit, workspace: name, root })))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
    return 响应(200, {
      hits,
      filesScanned: 各根.reduce((sum, item) => sum + item.result.filesScanned, 0),
      skipped: 各根.flatMap((item) => item.result.skipped),
    })
  }

  const { sessionIndex } = await deps.buildTools()
  const { hits, filesScanned, skipped } = await searchSessions({
    dir: sessionsDirOf(deps.activeRoot),
    query,
    limit,
    ...(sessionIndex ? { index: sessionIndex } : {}),
  })
  return 响应(200, { hits, filesScanned, skipped })
}
