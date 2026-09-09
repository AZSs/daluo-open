/**
 * 记忆工具 remember/recall（spec/a4-memory.md）：跨会话项目记忆——agent 记/查项目约定。
 * 工厂注入 MemoryLog 单例（进程内共享——CLI 建一次跨 run/会话复用；并发 append 串行在 MemoryLog 内部）。
 */
import type { Tool } from '../tool.ts'
import type { MemoryLog } from '../../memory/memory.ts'
import { REMEMBER, RECALL } from './names.ts'

/** remember：把一条稳定的项目约定写入项目记忆（跨会话持久，同 key 覆盖更新）。 */
export function rememberTool(store: MemoryLog): Tool {
  return {
    name: REMEMBER,
    description:
      '把一条稳定的项目约定/知识写入项目记忆（跨会话持久）。获知项目的测试命令、目录结构、代码惯例等稳定信息后调用，供未来会话复用。key 用语义键（如 test-cmd），同 key 再次 remember 覆盖更新。',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '语义键（如 test-cmd / build / 目录约定 / 命名惯例）' },
        content: { type: 'string', description: '约定正文（未来 recall 复用的内容）' },
      },
      required: ['key', 'content'],
    },
    async run(input) {
      const key = typeof input.key === 'string' ? input.key : ''
      const content = typeof input.content === 'string' ? input.content : ''
      if (!key || !content) return { kind: 'error', message: 'remember: 缺 key/content 参数' }
      try {
        await store.remember({ key, content })
        return { kind: 'success', output: `已记住：${key}` }
      } catch (error) {
        return { kind: 'error', message: `remember: 写入失败（${error instanceof Error ? error.message : String(error)}）` }
      }
    },
  }
}

/** recall：检索项目记忆（跨会话累积）中与 query 相关的约定。 */
export function recallTool(store: MemoryLog): Tool {
  return {
    name: RECALL,
    description:
      '检索项目记忆中与 query 相关的约定/知识（key 或正文匹配，跨会话累积）。新会话开工前先 recall 项目既有约定（测试命令/目录/惯例），避免重复打探。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词（如 test / 目录 / lint）' },
      },
      required: ['query'],
    },
    async run(input) {
      const query = typeof input.query === 'string' ? input.query : ''
      if (!query) return { kind: 'error', message: 'recall: 缺 query 参数' }
      const hits = store.recall(query)
      if (hits.length === 0) return { kind: 'success', output: '无相关记忆' }
      const text = hits.map((h) => `- ${h.key}: ${h.content}`).join('\n')
      return { kind: 'success', output: text }
    },
  }
}
