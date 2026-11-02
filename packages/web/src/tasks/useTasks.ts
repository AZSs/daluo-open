/**
 * 任务区唯一的状态源（hooks）：拉 `/tasks`、按旧页的条件轮询、停止一条任务后立刻重拉。
 *
 * 轮询判定（`shouldPoll`）：菜单开着（`watching`）**或**还有在跑的任务——两处并一条。
 * 为什么：底部段常驻，如果只按「菜单开着」轮询，跑着的任务在页面里永远不动；只按「有 running」
 * 又会在全部跑完后还每 3 秒空转。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'

import { loadTasks, stopTask } from './api.ts'
import { TASK_POLL_MS, shouldPoll, taskRows } from './tasks.ts'

import type { TaskInfo } from './types.ts'
import type { TaskRowView } from './tasks.ts'

export interface TasksFeed {
  /** 行视图（已按 `nowMs` 拼好状态·用时）。 */
  rows: TaskRowView[]
  /** 取不到任务的原因；null = 最近一次成功。 */
  error: string | null
  /** 最近一次拉取是否成功过（首帧还没回来时是 false：空态先别下结论）。 */
  loaded: boolean
  /** 手动重拉（菜单打开、任务结束后用）。 */
  reload: () => void
  /** 停一条任务；服务端收下才重拉（停失败就保留原行，不假装停掉了）。 */
  stop: (taskId: string) => void
}

/** 任务区的状态与轮询。 */
export function useTasks(options: { watching?: boolean } = {}): TasksFeed {
  const watching = options.watching === true
  const [tasks, setTasks] = useState<TaskInfo[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    const result = await loadTasks()
    if (result.ok) {
      setTasks(result.tasks)
      setError(null)
    } else {
      setTasks([])
      setError(result.message)
    }
    setLoaded(true)
  }, [])

  const reload = useCallback((): void => {
    void load()
  }, [load])

  useEffect(() => {
    void load()
  }, [load])

  const polling = shouldPoll(tasks, watching)
  useEffect(() => {
    if (!polling) return
    const timer = window.setInterval(() => {
      void load()
    }, TASK_POLL_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [polling, load])

  const stop = useCallback(
    (taskId: string): void => {
      void stopTask(taskId).then((ok) => {
        if (ok) void load()
      })
    },
    [load],
  )

  const rows = useMemo(() => taskRows(tasks, Date.now()), [tasks])
  return { rows, error, loaded, reload, stop }
}
