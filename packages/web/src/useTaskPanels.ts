import { useCallback, useEffect, useRef, useState } from 'react'

import {
  fetchBackgroundTasks,
  fetchSubagents,
  fetchTeam,
  type BackgroundTaskData,
  type SubagentData,
  type TeamPanelData,
  type TeamTaskFilter,
} from './api.ts'

export interface TaskPanelsState {
  /** 团队读面（`/team`）；session=null 时 null。 */
  readonly team: TeamPanelData | null
  /** 子智能体（进程内；缺省空数组 = 「没有」而不是「不知道」）。 */
  readonly agents: readonly SubagentData[]
  /** 后台任务（进程内）。 */
  readonly jobs: readonly BackgroundTaskData[]
  /** 最近一次拉取的错误（页面在弹层里如实显示，不静默）。 */
  readonly error: string | null
  readonly reload: (opts?: { readonly silent?: boolean }) => Promise<void>
  readonly filter: TeamTaskTabFilter
  readonly setFilter: (filter: TeamTaskTabFilter) => void
}

/** 任务板筛选（tab 由组件映射成 `/team` 查询；这里只存 status/ready）。 */
export type TeamTaskTabFilter = TeamTaskFilter

const 轮询毫秒 = 4000

/**
 * 模块 13 的数据：团队读面 + 子智能体 + 后台任务，一起轮询。
 *
 * 为什么轮询而不是事件驱动：三个来源里只有 `team` 有日志事件（`/events` 能推）；子智能体与
 * 后台任务是**进程内运行态**（原则①豁免，没有日志事件可等）。为它们再开一条 SSE 是给可丢弃的
 * 形态造一条持久通道——4s 一次三个 GET 更便宜，也天然自愈（断开后下一次就恢复）。
 *
 * 静默刷新（`silent`）不置 loading：弹层开着时每 4s 闪一次骨架是坏体验。
 */
export function useTaskPanels(session: string | null): TaskPanelsState {
  const [team, setTeam] = useState<TeamPanelData | null>(null)
  const [agents, setAgents] = useState<readonly SubagentData[]>([])
  const [jobs, setJobs] = useState<readonly BackgroundTaskData[]>([])
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<TeamTaskTabFilter>({})
  const sessionRef = useRef(session)
  sessionRef.current = session
  const filterRef = useRef(filter)
  filterRef.current = filter
  const alive = useRef(true)

  const reload = useCallback(async (opts?: { readonly silent?: boolean }): Promise<void> => {
    const name = sessionRef.current
    const silent = opts?.silent === true
    try {
      const [teamResult, agentResult, jobResult] = await Promise.allSettled([
        name === null ? Promise.resolve(null) : fetchTeam(name, filterRef.current),
        fetchSubagents(),
        fetchBackgroundTasks(),
      ])
      if (!alive.current || sessionRef.current !== name) return
      // 三路**各自尽力**：一路失败不该把另外两路读数也清成空（屏上「0 个」比「未知」更误导）。
      if (teamResult.status === 'fulfilled') setTeam(teamResult.value)
      if (agentResult.status === 'fulfilled') setAgents(agentResult.value.agents)
      if (jobResult.status === 'fulfilled') setJobs(jobResult.value.tasks)
      const failure = [teamResult, agentResult, jobResult].find((result) => result.status === 'rejected')
      setError(failure === undefined ? null : failure.reason instanceof Error ? failure.reason.message : String(failure.reason))
      if (silent) return
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // 换会话：先清掉上一个会话的团队读数（避免把 A 的成员画在 B 的顶栏上），再拉一次。
  useEffect(() => {
    setTeam(null)
    setError(null)
    void reload()
  }, [session, reload])

  // 换筛选：只重拉团队（子智能体/后台任务与筛选无关）。
  useEffect(() => {
    void reload({ silent: true })
  }, [filter, reload])

  useEffect(() => {
    if (session === null) return
    const id = setInterval(() => { void reload({ silent: true }) }, 轮询毫秒)
    return () => {
      clearInterval(id)
    }
  }, [session, reload])

  return { team, agents, jobs, error, reload, filter, setFilter }
}
