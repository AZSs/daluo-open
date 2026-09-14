/**
 * session_search 工具（spec/session-search.md）：跨会话只读检索历史会话内容。
 * 工厂注入目录（安全靠构造——目录由装配方传入，不暴露给 LLM 防任意目录扫描）。
 * 只读派生：命中以 file+seq 指回事件日志，不写日志（三原则①）。
 *
 * 可选 `index`（spec/derived-index.md 第一实例）：提供则走 FTS5 派生索引召回，不可用自动回落扫描。
 */
import type { Tool } from '../tool.ts'
import { SESSION_SEARCH } from './names.ts'
import { searchSessions, renderHits } from '../../session/search.ts'
import type { SessionIndex } from '../../session/search-index.ts'

export interface SessionSearchToolOptions {
  /** 可选派生索引；不可用时自动回落扫描（fail-soft）。 */
  index?: SessionIndex
}

export function createSessionSearchTool(dir: string, opts: SessionSearchToolOptions = {}): Tool {
  return {
    name: SESSION_SEARCH,
    readOnly: true,
    // dispatch 级截止（spec/tool-registry.md 演进）：sqlite 检索无内部超时
    timeoutMs: 30_000,
    capability: 'session-search', // 装配 session_search 行为指引（SESSION_SEARCH_PROMPT，主动引导防闲置）
    description:
      '检索历史会话内容（跨会话关键词搜索 user/assistant 文本）。用于找回之前会话里讨论过的结论/约定/代码片段。命中项以 file#seq 指回日志，可用 daluo chat --resume <file> 恢复查看。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词（支持中文/latin 词元）' },
        limit: { type: 'number', description: '最多返回条数（缺省 20）', minimum: 1 },
      },
      required: ['query'],
    },
    maxResultSizeChars: 20_000,
    async run(input) {
      const query = typeof input.query === 'string' ? input.query.trim() : ''
      if (!query) return { kind: 'error', message: `${SESSION_SEARCH}: 缺 query` }
      const limit = typeof input.limit === 'number' && input.limit >= 1 ? Math.floor(input.limit) : undefined
      try {
        const { hits, skipped } = await searchSessions({
          dir,
          query,
          ...(limit ? { limit } : {}),
          ...(opts.index ? { index: opts.index } : {}),
        })
        const body = renderHits(hits)
        const skippedNote = skipped.length > 0 ? `\n（跳过 ${skipped.length} 个损坏会话：${skipped.join(', ')}）` : ''
        return { kind: 'success', output: body + skippedNote }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
