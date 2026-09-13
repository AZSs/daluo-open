/**
 * task_output / task_stop 工具（spec/bash-background.md）：查询 / 停止后台任务。
 * 静态工具——访问模块级单例 registry（进程内运行态），与 bash run_in_background 共享同一 registry。
 * 查询/停止结果经 tool/result 落日志（工具调用真相可重放）；registry 本身豁免进日志（原则①豁免）。
 */
import type { Tool } from '../tool.ts'
import { backgroundRegistry, BACKGROUND_MAX_BUFFER_CHARS, type BackgroundTask } from '../background.ts'
import { TASK_OUTPUT, TASK_STOP } from './names.ts'
import { FROM_BACKGROUND, statusLabel } from '../task-status.ts'

/** 渲染任务状态 + 输出（agent 看到的回显）。 */
export function renderTask(task: BackgroundTask): string {
  // 文案走统一词汇（agent/task-status.ts）——不再各写一份映射（stopped/error 曾与别处用词打架）
  const head = `[${task.taskId}] ${statusLabel(FROM_BACKGROUND[task.status])}${task.exitCode !== undefined ? ` exit ${task.exitCode}` : ''}`
  const tail = task.truncated ? '\n…[输出超限已截断，仅保留最新部分]' : ''
  return `${head}\n${task.output || '(无输出)'}${tail}`
}

export const taskOutputTool: Tool = {
  name: TASK_OUTPUT,
  readOnly: true,
  maxResultSizeChars: BACKGROUND_MAX_BUFFER_CHARS, // 对齐后台缓冲上限，防 result-budget 50KB 二次截断（轮询需看尾部）
  description: '查询后台任务的状态与输出（bash run_in_background 启动的任务）。运行中返回当前累积输出；退出返回全量输出 + exit code。',
  parameters: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '后台任务 ID（bash run_in_background 返回）' },
    },
    required: ['task_id'],
  },
  async run(input) {
    const taskId = input.task_id as string
    const task = backgroundRegistry().get(taskId)
    if (!task) return { kind: 'success', output: `(任务 ${taskId} 不存在或已随进程退出)` }
    return { kind: 'success', output: renderTask(task) }
  },
}

export const taskStopTool: Tool = {
  name: TASK_STOP,
  readOnly: false,
  description: '停止后台任务（bash run_in_background 启动的任务）。停止后 task_output 显示「已停止」。',
  parameters: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '后台任务 ID（bash run_in_background 返回）' },
    },
    required: ['task_id'],
  },
  async run(input) {
    const taskId = input.task_id as string
    const { stopped } = backgroundRegistry().stop(taskId)
    return { kind: 'success', output: stopped ? `已停止任务 ${taskId}` : `(任务 ${taskId} 不存在或已非运行中)` }
  },
}
