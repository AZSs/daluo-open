/**
 * `docs_search` 工具（`spec/doc-retrieval.md`）：按自然语言检索仓库文档，命中回 `path:line`。
 *
 * 与 `grep` 的分工：`grep` 要你先知道关键词的**准确写法**；这里要的是「我想找讲了某件事的那份文档」。
 * 与 `code-graph` 的分工：那个只覆盖代码符号，这个覆盖 Markdown / 文本。
 *
 * 只读派生：不写事件日志（C5）。索引可选；不可用时回落扫描，但**必须把 `via` 说出来**——
 * 「索引没建」和「文档里没有」在输出上不能长得一样。
 */
import { DOCS_SEARCH, READ_FILE } from './names.ts'
import type { Tool } from '../tool.ts'
import { DOC_EXTENSIONS, 搜索文档, type DocIndex, type 检索结果 } from '../../docs/doc-index.ts'

export interface DocsSearchToolOptions {
  /** 可选派生索引；不可用时自动回落扫描（fail-soft）。 */
  readonly index?: DocIndex
}

const 缺省条数 = 8

function 渲染结果(result: 检索结果, query: string): string {
  const 路 = result.via === 'index' ? '派生索引（FTS）' : '内存扫描'
  const 头 =
    result.hits.length === 0
      ? `没找到「${query}」：扫了 ${String(result.filesScanned)} 份文档（召回=${路}）。`
      : `${String(result.hits.length)} 条命中（扫了 ${String(result.filesScanned)} 份文档，召回=${路}）：`
  const 行 = result.hits.map((hit) => `${hit.path}:${String(hit.line)}  ${hit.snippet}`)
  const 注记: string[] = []
  if (result.indexError !== undefined) 注记.push(`索引说明：${result.indexError}`)
  if (result.truncated) 注记.push('⚠ 预算用尽，还有文档没扫——结果可能不全（调大预算或缩小目录）')
  if (result.skipped.length > 0) {
    const 前几条 = result.skipped.slice(0, 3).join('；')
    注记.push(`跳过 ${String(result.skipped.length)} 份：${前几条}${result.skipped.length > 3 ? ' …' : ''}`)
  }
  return [头, ...行, ...(注记.length === 0 ? [] : ['', ...注记])].join('\n')
}

export function createDocsSearchTool(cwd: string, opts: DocsSearchToolOptions = {}): Tool {
  return {
    name: DOCS_SEARCH,
    readOnly: true,
    // dispatch 级截止（sqlite 检索 + 扫描都没有内部超时）
    timeoutMs: 30_000,
    description:
      `检索仓库文档（${DOC_EXTENSIONS.join(' / ')} 等纯文本），用于回答「spec/文档里对某件事是怎么规定的」。` +
      `命中给出 \`相对路径:行号\` 与摘要，可直接用 ${READ_FILE} 打开那一行核对原文。` +
      '与 grep 的区别：grep 要你先知道关键词的准确写法，这里可以用一句话描述你想找的内容。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要找的内容：关键词或一句话（中文/英文均可）' },
        limit: { type: 'number', description: `最多返回条数（缺省 ${String(缺省条数)}）`, minimum: 1 },
      },
      required: ['query'],
    },
    maxResultSizeChars: 20_000,
    async run(input) {
      const query = typeof input.query === 'string' ? input.query.trim() : ''
      if (!query) return { kind: 'error', message: `${DOCS_SEARCH}: 缺 query` }
      // 非法 limit 必须报错：静默回落缺省会让模型以为"只拿了 0 条"（`U-26` 同类）
      if (input.limit !== undefined && (typeof input.limit !== 'number' || !Number.isFinite(input.limit) || input.limit < 1)) {
        return {
          kind: 'error',
          message: `${DOCS_SEARCH}: limit 必须是 ≥1 的整数（收到 ${String(input.limit)}）；不传就用缺省 ${String(缺省条数)}`,
        }
      }
      const limit = typeof input.limit === 'number' ? Math.floor(input.limit) : 缺省条数
      try {
        const result = await 搜索文档(cwd, query, limit, opts.index)
        return { kind: 'success', output: 渲染结果(result, query) }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
