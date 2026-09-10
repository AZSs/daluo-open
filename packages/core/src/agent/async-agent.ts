/**
 * 异步 subagent registry（spec/async-subagent.md）：subagent run_in_background + subagent_query/subagent_stop 的承载。
 * **进程内运行态（原则①豁免）**——进程死即灭、不需冷恢复，不进事件日志、不参与 fold/snapshot/compaction。
 * 对齐批5 BackgroundRegistry 模式（模块级单例 + reset），但任务类型是「子代理」非「child 进程」——独立 registry 不泛化。
 * agentId 进程级递增唯一（agent-1/agent-2/…）。
 */

export interface AsyncAgentTask {
  agentId: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  /** 子代理最终 reply（completed/failed 时有）。 */
  reply?: string
}

/** 执行器：跑一个子代理，返回结果（异步 subagent 的 run）。 */
export type AsyncAgentRun = () => Promise<{ status: 'completed' | 'failed'; reply: string }>

export class AsyncAgentRegistry {
  private readonly tasks = new Map<string, AsyncAgentTask>()
  private seq = 0

  /** 启动异步子代理（同步返回 agentId，子代理异步跑）。agentId 可注入（subagent 工具传 subagentId 关联事件溯源）。 */
  spawn(run: AsyncAgentRun, agentId?: string): { agentId: string } {
    this.seq += 1
    const id = agentId ?? `agent-${this.seq}`
    const task: AsyncAgentTask = { agentId: id, status: 'running' }
    this.tasks.set(id, task)

    void (async () => {
      try {
        const r = await run()
        if (task.status === 'running') {
          task.status = r.status
          task.reply = r.reply
        }
      } catch (error) {
        if (task.status === 'running') {
          task.status = 'failed'
          task.reply = error instanceof Error ? error.message : String(error)
        }
      }
    })()

    return { agentId: id }
  }

  get(agentId: string): AsyncAgentTask | undefined {
    return this.tasks.get(agentId)
  }

  /** 停止运行中任务（标记 stopped，v1 不真 abort）；非运行中/不存在 → stopped:false。 */
  stop(agentId: string): { stopped: boolean } {
    const task = this.tasks.get(agentId)
    if (!task || task.status !== 'running') return { stopped: false }
    task.status = 'stopped'
    return { stopped: true }
  }

  list(): AsyncAgentTask[] {
    return [...this.tasks.values()]
  }
}

let singleton: AsyncAgentRegistry | undefined

/** 进程级单例（进程内所有会话共享；进程死即灭——豁免语义）。 */
export function asyncAgentRegistry(): AsyncAgentRegistry {
  if (!singleton) singleton = new AsyncAgentRegistry()
  return singleton
}

/** 重置单例（测试隔离用）。 */
export function resetAsyncAgentRegistry(): void {
  singleton = undefined
}
