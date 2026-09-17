/**
 * todo_write 工具（spec/todo.md）：agent 维护多步任务进度清单。
 * 依赖注入（非纯工具——append todo/update 事件需主会话 EventLog，由 AgentRunner.run 装配时工厂创建）：
 *  - annotateTodo：把整表 todos append 为 todo/update 事件（装配方注入 makeAnnotator 适配）。
 * 全量替换语义：每次调用覆盖 state.todos（fold 整表覆盖），模型须保持 id 稳定。
 */
import type { Tool } from '../tool.ts'
import type { Todo } from '../../session/event/schema.ts'
import { TODO_WRITE } from './names.ts'

/** 渲染清单为可读文本（模型看到的进度回显）。 */
export function renderTodos(todos: readonly Todo[]): string {
  if (todos.length === 0) return '(清单为空)'
  const mark: Record<Todo['status'], string> = {
    pending: '[ ]',
    in_progress: '[→]',
    completed: '[x]',
  }
  return todos.map((t) => `${mark[t.status]} ${t.content}`).join('\n')
}

/**
 * 工具行的自述标题（spec/tool-registry.md 的 `present` 约定：执行旋钮、不喂 LLM）：
 * `更新任务清单：3/8 已完成 · 写图标库 +1`——进度计数与**正在进行的那一条**是这一行最有信息量的部分，
 * 并列进行中的条数作 `+N` 追加（dsh TodoRow 的 summary 同款：`{done}/{total} 已完成 · {activeContent}`）。
 * 纯函数（只看入参）：present 会落日志，不纯的话重放就对不上了。
 */
export function todoPresentTitle(input: Record<string, unknown>): { title: string; kind: string } {
  const raw = Array.isArray(input.todos) ? input.todos : []
  let done = 0
  let activeContent: string | null = null
  let activeExtra = 0
  for (const item of raw) {
    const t = item as { content?: unknown; status?: unknown }
    if (t?.status === 'completed') done += 1
    else if (t?.status === 'in_progress') {
      if (activeContent === null) activeContent = String(t.content ?? '')
      else activeExtra += 1
    }
  }
  const head = `${done}/${raw.length} 已完成`
  const text = activeContent === null ? head : `${head} · ${activeContent}${activeExtra > 0 ? ` +${activeExtra}` : ''}`
  return { title: `更新任务清单：${text}`, kind: 'todo' }
}

/** 校验 todos 载荷（dispatch 已按 schema 校验 status enum；这里补 id/content 非空语义）。 */
function normalizeTodos(input: unknown): { todos: Todo[] } | { error: string } {
  if (!Array.isArray(input)) return { error: `${TODO_WRITE}: todos 须为数组` }
  const todos: Todo[] = []
  for (const item of input) {
    const t = item as Record<string, unknown>
    const id = typeof t?.id === 'string' ? t.id.trim() : ''
    const content = typeof t?.content === 'string' ? t.content : ''
    const status = t?.status as Todo['status']
    if (!id) return { error: `${TODO_WRITE}: 每条须有非空 id（整表替换语义下保持 id 稳定）` }
    if (!content) return { error: `${TODO_WRITE}: 每条须有非空 content` }
    if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') {
      return { error: `${TODO_WRITE}: 非法 status '${String(status)}'（pending/in_progress/completed）` }
    }
    todos.push({ id, content, status })
  }
  return { todos }
}

export function createTodoWriteTool(annotateTodo: (todos: Todo[]) => Promise<void>): Tool {
  return {
    name: TODO_WRITE,
    readOnly: true, // 会话元数据写（仅 append 事件，无外部副作用）——plan 模式只读护栏放行（spec/plan-mode.md）
    capability: 'todo',
    description:
      '维护当前任务的步骤进度清单（跨轮持久）。多步任务开工前规划并写下 todos；进行中逐项更新 status（pending/in_progress/completed）。整表替换语义——重写时沿用已有 id。',
    parameters: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description: '完整步骤清单（全量替换）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '步骤稳定标识（重写时沿用）' },
              content: { type: 'string', description: '步骤描述' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'], description: '进度状态' },
            },
            required: ['id', 'content', 'status'],
          },
        },
      },
      required: ['todos'],
    },
    maxResultSizeChars: 10_000,
    present: (input) => todoPresentTitle(input),
    async run(input) {
      const norm = normalizeTodos(input.todos)
      if ('error' in norm) return { kind: 'error', message: norm.error }
      await annotateTodo(norm.todos) // 先落事件（真相），再回显
      return { kind: 'success', output: renderTodos(norm.todos) }
    },
  }
}
