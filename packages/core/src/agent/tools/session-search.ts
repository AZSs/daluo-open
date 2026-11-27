/**
 * session_search 工具（spec/session-search.md）：跨会话只读检索历史会话内容。
 * 工厂注入目录（安全靠构造——目录由装配方传入，不暴露给 LLM 防任意目录扫描）。
 * 只读派生：命中以 file+seq 指回事件日志，不写日志（三原则①）。
 *
 * 可选 `index`（spec/derived-index.md 第一实例）：提供则走 FTS5 派生索引召回，不可用自动回落扫描。
 */
import type { Tool } from '../tool.ts'
import { SESSION_READ, SESSION_SEARCH } from './names.ts'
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
      `检索历史会话内容（跨会话关键词搜索 user/assistant 文本与**工具输出**）。用于找回之前会话里讨论过的结论/约定/代码片段，以及被压缩/裁剪掉的工具输出（构建日志、报错原文）。命中项以 file#seq 指回日志：要原文就用 ${SESSION_READ} 按同一个 seq 读回（或用 daluo chat --resume <file> 恢复整段会话）。`,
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
      /**
       * **非法 `limit` 要报错，不许静默回落缺省 20**（`U-26`）：模型传 `limit: 0` / 负数时
       * 原来按「没传」处理 ⇒ 它以为只拿 0 条、实际拿到 20 条。与 `monitor` 的负数超时同一类。
       */
      if (input.limit !== undefined && (typeof input.limit !== 'number' || !Number.isFinite(input.limit) || input.limit < 1)) {
        return { kind: 'error', message: `${SESSION_SEARCH}: limit 必须是 ≥1 的整数（收到 ${String(input.limit)}）；不传就用缺省` }
      }
      const limit = typeof input.limit === 'number' ? Math.floor(input.limit) : undefined
      try {
        const { hits, skipped, filesScanned, totalFound } = await searchSessions({
          dir,
          query,
          ...(limit ? { limit } : {}),
          ...(opts.index ? { index: opts.index } : {}),
        })
        const body = renderHits(hits)
        /**
         * **召回面如实回显**（`G4-13`）：这次检索到底看了多大范围 —— 缺了这句，「没搜到」会被读成
         * 「历史上没有」，而真相可能是「回落扫描只取了最近的 N 个会话，更早的没参与」。
         * 索引路径覆盖全部文件（`filesScanned === totalFound`），只有回落扫描才会出现「只扫了最近这些」。
         */
        const 召回面 =
          totalFound > filesScanned
            ? `\n（召回面：**只扫了最近 ${filesScanned} 个 / 共 ${totalFound} 个**会话文件——更早的没参与这次检索；索引可用时走全量）`
            : `\n（召回面：扫描 ${filesScanned} 个会话文件）`
        const skippedNote = skipped.length > 0 ? `\n（跳过 ${skipped.length} 个损坏会话：${skipped.join(', ')}）` : ''
        return { kind: 'success', output: body + 召回面 + skippedNote }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
