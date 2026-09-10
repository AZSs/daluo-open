/**
 * session_search 工具（spec/session-search.md）：跨会话只读检索历史会话内容。
 * 工厂注入目录（安全靠构造——目录由装配方传入，不暴露给 LLM 防任意目录扫描）。
 * 只读派生：命中以 file+seq 指回事件日志，不写日志、不建索引（三原则①）。
 */
import type { Tool } from '../tool.ts'
import { SESSION_SEARCH } from './names.ts'
import { searchSessions, renderHits } from '../../session/search.ts'

export function createSessionSearchTool(dir: string): Tool {
  return {
    name: SESSION_SEARCH,
    readOnly: true,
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
      if (!query) return { kind: 'error', message: 'session_search: 缺 query' }
      const limit = typeof input.limit === 'number' && input.limit >= 1 ? Math.floor(input.limit) : undefined
      try {
        const { hits, skipped } = await searchSessions({ dir, query, ...(limit ? { limit } : {}) })
        const body = renderHits(hits)
        const skippedNote = skipped.length > 0 ? `\n（跳过 ${skipped.length} 个损坏会话：${skipped.join(', ')}）` : ''
        return { kind: 'success', output: body + skippedNote }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
