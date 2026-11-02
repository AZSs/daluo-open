/**
 * 任务区的服务端契约（**手写投影**，字段逐字取自 `packages/server/src/server.ts:2513` 的 `GET /tasks`）：
 *
 * ```
 * { tasks: [{ taskId, command, status, startedAt, exitCode?, truncated?, outputTail, outputBytes }] }
 * ```
 *
 * 三条边界（旧页注释原话）：
 * - 注册表是**进程级**的：列的是「这个服务进程里的任务」，不是「这个会话的」——记录里没有归属栏，不假装有；
 * - 输出只给**尾巴**（服务端 `TASK_OUTPUT_TAIL_CHARS = 4KB`，`truncated` 说明还截过）；
 * - `exitCode` 只在有值时出现（跑着的时候没有这栏），`truncated` 同理。
 */

export interface TaskInfo {
  taskId: string
  command: string
  status: string
  startedAt: string
  /** 有值才算跑完了（跑着的时候服务端不给这栏）。 */
  exitCode?: number
  /** 输出还截过（只留了最新的 4KB）。 */
  truncated?: boolean
  /** 输出尾巴（服务端已截到 4KB；空串 = 还没有输出）。 */
  outputTail: string
  /** 累计输出字节数（服务端给的是完整长度）。 */
  outputBytes: number
}
