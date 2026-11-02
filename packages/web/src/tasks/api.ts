/**
 * 任务区的 HTTP 层（唯一出口）：
 * - `GET  /tasks`（`server.ts:2513`）→ `{tasks: [...]}`；
 * - `POST /task-stop`（`server.ts:2542`）body `{taskId}` → 取后台注册表的 stop 结果。
 *
 * 失败**如实回**：旧页 `loadTasks` 的 catch 直接 `renderTasks([])`（把「取不到」画成「没有任务」），
 * 新实现把它区分开——`ok:false` 带服务端/网络的原话，空态行直接写「取不到任务：…」。
 */

import { getJson, postJson } from '../lib/api.ts'

import { parseTasks } from './tasks.ts'

import type { TaskInfo } from './types.ts'

/** 一次拉取的结果：成功带行，失败带原因（调用方据此画空态，不把失败当空列表）。 */
export type TasksLoad = { ok: true; tasks: TaskInfo[] } | { ok: false; message: string }

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

/** `GET /tasks`。 */
export async function loadTasks(): Promise<TasksLoad> {
  try {
    const payload = await getJson<unknown>('/tasks')
    return { ok: true, tasks: parseTasks(payload) }
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
}

/** `POST /task-stop`；服务端收下才算停（`stopped` 字段由注册表给，这里只认 HTTP 成功）。 */
export async function stopTask(taskId: string): Promise<boolean> {
  if (taskId === '') return false
  try {
    await postJson<unknown>('/task-stop', { taskId })
    return true
  } catch {
    return false
  }
}
