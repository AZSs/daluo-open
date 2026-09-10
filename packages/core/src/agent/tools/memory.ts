/**
 * 记忆工具 remember/recall（spec/a4-memory.md）：跨会话项目记忆——agent 记/查项目约定。
 * 工厂注入 MemoryLog 单例（进程内共享——CLI 建一次跨 run/会话复用；并发 append 串行在 MemoryLog 内部）。
 */
import type { Tool } from '../tool.ts'
import type { MemoryLog, MemoryType } from '../../memory/memory.ts'
import { MEMORY_TYPES } from '../../memory/memory.ts'
import { REMEMBER, RECALL } from './names.ts'

/** 记忆作用域（对齐 sirius scope 三级；sessions 由 session_search 工具承担，此处只 projects/global）。 */
export type MemoryScopeParam = 'projects' | 'global'

/** 记忆存储装配：projects（项目级，现状）+ global（全局，跨项目，缺省未装配）。 */
export interface MemoryStores {
  projects: MemoryLog
  global?: MemoryLog
}

/** 解析 scope 参数 → 目标 MemoryLog（缺省 projects；global 未装配 → throw fail loud）。 */
function resolveStore(stores: MemoryStores, scope: unknown): MemoryLog {
  if (scope === 'global') {
    if (!stores.global) throw new Error('remember/recall: global 记忆未装配（scope=global 但无全局 MemoryLog）')
    return stores.global
  }
  return stores.projects
}

/** 解析 memoryType 参数（合法类型才返回，否则 undefined = 缺省 project/全类型）。 */
function parseMemoryType(v: unknown): MemoryType | undefined {
  return typeof v === 'string' && (MEMORY_TYPES as readonly string[]).includes(v) ? (v as MemoryType) : undefined
}

/** remember：把一条稳定的知识写入记忆（跨会话持久，同 key 覆盖更新）。scope 选 projects/global。 */
export function rememberTool(stores: MemoryStores): Tool {
  return {
    name: REMEMBER,
    readOnly: false,
    capability: 'memory',
    description:
      '把一条稳定的知识写入记忆（跨会话持久）。获知项目的测试命令、目录结构、代码惯例等稳定信息后调用，供未来会话复用。key 用语义键（如 test-cmd），同 key 再次 remember 覆盖更新。',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '语义键（如 test-cmd / build / 目录约定 / 命名惯例）' },
        content: { type: 'string', description: '记忆正文（未来 recall 复用的内容）' },
        memoryType: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'], description: '记忆类型（缺省 project=项目约定；user=用户偏好；feedback=用户指导/教训；reference=外部资源指针）' },
        confidence: { type: 'number', description: '置信度 0-1（缺省 0.5；越高越优先召回）', minimum: 0, maximum: 1 },
        scope: { type: 'string', enum: ['projects', 'global'], description: '作用域（缺省 projects=项目记忆；global=全局记忆，跨项目共享）' },
      },
      required: ['key', 'content'],
    },
    async run(input) {
      const key = typeof input.key === 'string' ? input.key : ''
      const content = typeof input.content === 'string' ? input.content : ''
      if (!key || !content) return { kind: 'error', message: 'remember: 缺 key/content 参数' }
      const memoryType = parseMemoryType(input.memoryType)
      const confidence = typeof input.confidence === 'number' && input.confidence >= 0 && input.confidence <= 1 ? input.confidence : undefined
      try {
        const store = resolveStore(stores, input.scope)
        await store.remember({ key, content, ...(memoryType ? { memoryType } : {}), ...(confidence !== undefined ? { confidence } : {}) })
        return { kind: 'success', output: `已记住：${key}${memoryType ? `（${memoryType}）` : ''}` }
      } catch (error) {
        return { kind: 'error', message: `remember: 写入失败（${error instanceof Error ? error.message : String(error)}）` }
      }
    },
  }
}

/** recall：检索记忆中与 query 相关的知识（key 或正文匹配，跨会话累积）。scope 选 projects/global（sessions 用 session_search）。 */
export function recallTool(stores: MemoryStores): Tool {
  return {
    name: RECALL,
    readOnly: true,
    capability: 'memory',
    description:
      '检索记忆中与 query 相关的知识（key 或正文匹配，跨会话累积）。新会话开工前先 recall 既有记忆（测试命令/目录/惯例），避免重复打探。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词（如 test / 目录 / lint）' },
        memoryType: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'], description: '按类型过滤（缺省全类型检索）' },
        scope: { type: 'string', enum: ['projects', 'global'], description: '作用域（缺省 projects=项目记忆；global=全局记忆；历史会话用 session_search）' },
      },
      required: ['query'],
    },
    async run(input) {
      const query = typeof input.query === 'string' ? input.query : ''
      if (!query) return { kind: 'error', message: 'recall: 缺 query 参数' }
      const memoryType = parseMemoryType(input.memoryType)
      const store = resolveStore(stores, input.scope)
      const ranked = store.recallRanked(query, memoryType)
      if (ranked.length === 0) return { kind: 'success', output: '无相关记忆' }
      // 相关性排序 + 预算滤噪：取前 MAX_RECALL_HITS、单条截断（防命中一堆噪音全文灌给 LLM）
      const shown = ranked.slice(0, MAX_RECALL_HITS)
      const text = shown.map((h) => `- ${h.key}: ${truncateRecallContent(h.content)}`).join('\n')
      const extra = ranked.length > shown.length ? `\n…另有 ${ranked.length - shown.length} 条未显示（收窄 query 缩小范围）。` : ''
      return { kind: 'success', output: text + extra }
    },
  }
}

/** recall 结果条数上限（滤噪）。 */
export const MAX_RECALL_HITS = 8
/** recall 单条正文截断字符（防超长记忆占满上下文）。 */
const MAX_RECALL_CONTENT_CHARS = 400

function truncateRecallContent(content: string): string {
  return content.length > MAX_RECALL_CONTENT_CHARS
    ? `${content.slice(0, MAX_RECALL_CONTENT_CHARS)}…（截断）`
    : content
}
