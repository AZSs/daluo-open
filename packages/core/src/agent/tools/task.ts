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
      task_id: { type: 'string', description: `后台任务 ID（bash 返回的 task-1；也接受 ${TASK_LIST} 里的 bash:task-1 形态）` },
    },
    required: ['task_id'],
  },
  async run(input) {
    const 原 = typeof input.task_id === 'string' ? input.task_id.trim() : ''
    /**
     * **ID 形态要宽容、失败要出声**（`U-18`，2026-11-27 对抗审查）。
     *
     * 现场：`${TASK_LIST}` 的 `task=` 参数用 **`bash:task-1`** 形态，而本工具只认裸 `task-1` ——
     * 模型把 `task_list` 里看到的 ID 直接传进来，得到的是**一句轻描淡写的「不存在」且 `kind: success`**，
     * 它会以为「停过了 / 它早就不在了」而不去查。空串更糟：回「任务  不存在」也照样 success。
     */
    if (原 === '') return { kind: 'error', message: `${TASK_STOP}: task_id 不能为空（形如 task-1）` }
    // 宽容 `bash:` / `bash` 前缀（`task_list` 与 `task` 工具用的是那种形态）
    const taskId = 原.replace(/^bash:/u, '')
    const 存在 = backgroundRegistry().get(taskId)
    if (存在 === undefined) {
      return {
        kind: 'error',
        message: `${TASK_STOP}: 没有 ID 为 ${原} 的任务。用 ${TASK_LIST}（不带 task=）列出全部任务，`
          + `ID 形如 task-1（${TASK_LIST} 的 task= 参数用 bash:task-1，两者都接受）。`,
      }
    }
    const { stopped } = backgroundRegistry().stop(taskId)
    if (!stopped) {
      // **已非运行中 ≠ 停成功**：如实说它的当前状态，别让模型以为这次调用做了什么
      return { kind: 'success', output: `任务 ${taskId} 已不在运行中（当前：${存在.status}），本次没有需要停止的东西` }
    }
    return {
      kind: 'success',
      output: `已请求停止任务 ${taskId}（SIGTERM → 宽限后 SIGKILL；退出后 ${TASK_LIST} 显示「已停止」）`,
    }
  },
}
