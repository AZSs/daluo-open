/**
 * 任务区的**纯函数**：`GET /tasks` 回包 → 行模型；轮询判定；空态/失败文案；输出尾巴展开文案。
 *
 * 行文案的口径逐字复用 `core/jobs.ts`（旧页 `jobs-core` 的原样移植：状态词「运行中/已完成/已停止/失败/未知」、
 * 用时「30s / 11m / 3h」、坏时间给空串）。这里只加「一行 = 标题 + 状态·用时」的拼装与轮询判定。
 */

import { taskElapsed, taskStatusLabel } from '../core/jobs.ts'

import type { TaskInfo } from './types.ts'

/** 轮询间隔（旧页 `syncTaskPoll` 的 3000ms）。 */
export const TASK_POLL_MS = 3000
/** 空态文案（旧页 `renderTaskSection` 的 '还没有任务'）。 */
export const TASK_EMPTY_TEXT = '还没有任务'
/** 展开时输出为空的文案（旧页 `renderTasks` 的 '（还没有输出）'）。 */
export const TASK_NO_OUTPUT_TEXT = '（还没有输出）'
/** 截断提示（旧页展开行尾那句）。 */
export const TASK_TRUNCATED_TEXT = '（输出超限，只留了最新的部分）'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * `{tasks: [...]}` → 行数组。**坏条目丢掉**（缺 taskId 的行没法操作，画出来只会让「停止」点错对象）；
 * 回包整个不认识 ⇒ 空数组（调用方按「没任务」画空态，与旧页 `(j && j.tasks) || []` 同口径）。
 */
export function parseTasks(payload: unknown): TaskInfo[] {
  if (!isObject(payload) || !Array.isArray(payload.tasks)) return []
  const rows: TaskInfo[] = []
  for (const raw of payload.tasks) {
    if (!isObject(raw)) continue
    const taskId = typeof raw.taskId === 'string' ? raw.taskId : ''
    if (taskId === '') continue
    const row: TaskInfo = {
      taskId,
      command: typeof raw.command === 'string' ? raw.command : '',
      status: typeof raw.status === 'string' ? raw.status : 'unknown',
      startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
      outputTail: typeof raw.outputTail === 'string' ? raw.outputTail : '',
      outputBytes: typeof raw.outputBytes === 'number' && isFinite(raw.outputBytes) ? raw.outputBytes : 0,
    }
    if (typeof raw.exitCode === 'number' && isFinite(raw.exitCode)) row.exitCode = raw.exitCode
    if (raw.truncated === true) row.truncated = true
    rows.push(row)
  }
  return rows
}

/** 状态 → 词（认不出的状态也回词：行不许空白）。 */
export function statusLabel(status: string): string {
  return String(taskStatusLabel(status))
}

/** 起跑到现在多久（人话）；时间是坏值时给空串（不画 NaN）。 */
export function elapsedText(startedAt: string, nowMs: number): string {
  return String(taskElapsed(startedAt, nowMs))
}

/** 一条任务的行视图（侧栏段与菜单共用；菜单多出来的「停止/展开」由组件叠）。 */
export interface TaskRowView {
  info: TaskInfo
  /** `data-state` 用（`running` / `error` 有配色）。 */
  state: string
  /** `.tcmd` 的正文：命令；没有命令就用 taskId（旧页 `task.command || task.taskId`）。 */
  command: string
  /** 状态词（认不出也回「未知」）。 */
  statusLabel: string
  /** 用时（坏时间给空串）。 */
  elapsed: string
  /** `.tmeta` 的正文：`运行中 · 12s`（用时为空就只留状态词，不画悬空的 ` · `）。 */
  meta: string
}

/** 任务数组 → 行视图（`nowMs` 由调用方给：判据可钉死时间）。 */
export function taskRows(tasks: readonly TaskInfo[], nowMs: number): TaskRowView[] {
  return tasks.map((info) => {
    const label = statusLabel(info.status)
    const elapsed = elapsedText(info.startedAt, nowMs)
    return {
      info,
      state: info.status,
      command: info.command === '' ? info.taskId : info.command,
      statusLabel: label,
      elapsed,
      meta: elapsed === '' ? label : `${label} · ${elapsed}`,
    }
  })
}

/** 计数文案（侧栏段 `.taskCount`；0 就不画数字——旧页 `tasks.length === 0 ? '' : String(...)`）。 */
export function taskCountText(count: number): string {
  return count === 0 ? '' : String(count)
}

/**
 * 轮询只在**有人看的时候**转（旧页 `syncTaskPoll`）：菜单开着，或还有在跑的任务。
 * 两处并成一条判定：底部段常驻，跑完不停会一直每 3 秒空转。
 */
export function shouldPoll(tasks: readonly TaskInfo[], watching: boolean): boolean {
  return watching || tasks.some((task) => task.status === 'running')
}

/** 空态文案（有错就说错——旧页会静默当空列表，这里按新要求如实说）。 */
export function emptyText(error: string | null): string {
  return error === null ? TASK_EMPTY_TEXT : `取不到任务：${error}`
}

/** 展开的输出（空输出给「（还没有输出）」；截断过就在末尾补一句）。 */
export function outputText(task: TaskInfo): string {
  const base = task.outputTail === '' ? TASK_NO_OUTPUT_TEXT : task.outputTail
  return task.truncated === true ? `${base}\n${TASK_TRUNCATED_TEXT}` : base
}

/** 按钮文案（`#tasks`：`任务 N`；0 个时按钮不出现——由接线方按 `count === 0` 隐藏）。 */
export function taskButtonText(count: number): string {
  return `任务 ${count}`
}

/** 按钮 title（旧页 `'后台任务（这个服务进程里的 ' + tasks.length + ' 个）'`）。 */
export function taskButtonTitle(count: number): string {
  return `后台任务（这个服务进程里的 ${count} 个）`
}
