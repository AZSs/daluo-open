/**
 * task_output / task_stop 工具（spec/bash-background.md）：查询 / 停止后台任务。
 * 静态工具——访问模块级单例 registry（进程内运行态），与 bash run_in_background 共享同一 registry。
 * 查询/停止结果经 tool/result 落日志（工具调用真相可重放）；registry 本身豁免进日志（原则①豁免）。
 */
import type { Tool } from '../tool.ts'
import { backgroundRegistry, BACKGROUND_MAX_BUFFER_CHARS, type BackgroundTask } from '../background.ts'
import { TASK_LIST, TASK_STOP } from './names.ts'
import { FROM_BACKGROUND, statusLabel } from '../task-status.ts'

/** 渲染任务状态 + 输出（`task_list` 的 bash 明细用它）。 */
export function renderTask(task: BackgroundTask): string {
  // 文案走统一词汇（agent/task-status.ts）——不再各写一份映射（stopped/error 曾与别处用词打架）
  // 否定退出码附人话标签（G2-20）：「已完成 exit 1」单看会像故障，标签说明「1 是『没找到』」
  const head =
    `[${task.taskId}] ${statusLabel(FROM_BACKGROUND[task.status])}` +
    `${task.exitCode !== undefined ? ` exit ${task.exitCode}` : ''}` +
    `${task.exitLabel === undefined ? '' : `｜${task.exitLabel}`}`
  const tail = task.truncated ? '\n…[输出超限已截断，仅保留最新部分]' : ''
  return `${head}\n${task.output || '(无输出)'}${tail}`
}

export const taskStopTool: Tool = {
  name: TASK_STOP,
  readOnly: false,
  description: `停止后台任务（bash run_in_background 启动的任务）。先 SIGTERM、宽限后 SIGKILL；**进程退出后** ${TASK_LIST} 才显示「已停止」（停止请求刚发出时可能仍显示运行中——不肯撒谎）。`,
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
    return {
      kind: 'success',
      output: stopped ? `已请求停止任务 ${taskId}（SIGTERM → 宽限后 SIGKILL；退出后 ${TASK_LIST} 显示「已停止」）` : `(任务 ${taskId} 不存在或已非运行中)`,
    }
  },
}
