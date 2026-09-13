/**
 * 异步 subagent registry（spec/async-subagent.md）：subagent run_in_background + subagent_stop + subagent_send（resume 续写）的承载；**查询统一走 `task_list`**（2026-09-13）。
 * **进程内运行态（原则①豁免）**——进程死即灭、不需冷恢复，不进事件日志、不参与 fold/snapshot/compaction。
 * 对齐批5 BackgroundRegistry 模式（模块级单例 + reset），但任务类型是「子代理」非「child 进程」——独立 registry 不泛化。
 * agentId 进程级递增唯一（agent-1/agent-2/…）。
 */
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 子代理持久 session 目录（resume 续写用——进程内持久可寻址，比 mkdtemp 临时目录可续写；进程死即灭由 OS 清理）。 */
export const SUBAGENTS_DIR = join(tmpdir(), 'daluo-subagents')

/**
 * 异步子代理的**执行态**（来源词表之一）：「停了」叫 `stopped`（与 bash 后台一致），
 * 「失败」叫 `failed`（与 bash 的 `error` 不同）——统一映射见 `agent/task-status.ts`。
 */
export type AsyncAgentStatus = 'running' | 'completed' | 'failed' | 'stopped'

export interface AsyncAgentTask {
  agentId: string
  status: AsyncAgentStatus
  /** 子代理最终 reply（completed/failed 时有）。 */
  reply?: string
  /** 子代理 session 路径（供 subagent_send 续写）。 */
  logFile: string
}

/** 执行器：跑一个子代理，返回结果。signal = 外部取消（stop abort）；logFile = 持久 session 路径（resume 续写）。 */
export type AsyncAgentRun = (signal: AbortSignal, logFile: string) => Promise<{ status: 'completed' | 'failed'; reply: string }>

export class AsyncAgentRegistry {
  private readonly tasks = new Map<string, AsyncAgentTask>()
  private readonly controllers = new Map<string, AbortController>()
  /** 运行中续写的消息邮箱（agentId → 待处理消息 FIFO，进程内运行态豁免）。 */
  private readonly inbox = new Map<string, string[]>()
  private seq = 0

  /** 启动异步子代理（同步返回 agentId，子代理异步跑）。agentId 可注入（subagent 工具传 subagentId 关联事件溯源）。 */
  spawn(run: AsyncAgentRun, agentId?: string): { agentId: string } {
    this.seq += 1
    const id = agentId ?? `agent-${this.seq}`
    mkdirSync(SUBAGENTS_DIR, { recursive: true })
    const logFile = join(SUBAGENTS_DIR, `${id}.jsonl`)
    const task: AsyncAgentTask = { agentId: id, status: 'running', logFile }
    this.tasks.set(id, task)
    const controller = new AbortController()
    this.controllers.set(id, controller)

    void (async () => {
      try {
        const r = await run(controller.signal, logFile)
        if (task.status === 'running') {
          task.status = r.status
          task.reply = r.reply
        }
      } catch (error) {
        // 被打断（stop abort）→ 保持 stopped，不覆盖为 failed
        if (task.status === 'running' && !controller.signal.aborted) {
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

  /** 停止运行中任务（真 abort——触发 AbortSignal 打断子代理 LLM 调用 + 标记 stopped）；非运行中/不存在 → stopped:false。 */
  stop(agentId: string): { stopped: boolean } {
    const task = this.tasks.get(agentId)
    const controller = this.controllers.get(agentId)
    if (!task || task.status !== 'running') return { stopped: false }
    task.status = 'stopped'
    controller?.abort() // 真 abort：打断子代理 request step 的 LLM 调用
    return { stopped: true }
  }

  /** 给运行中的子代理投递消息（入队消息邮箱，非阻塞）；非运行中/不存在 → false。 */
  send(agentId: string, message: string): boolean {
    const task = this.tasks.get(agentId)
    if (!task || task.status !== 'running') return false
    const q = this.inbox.get(agentId) ?? []
    q.push(message)
    this.inbox.set(agentId, q)
    return true
  }

  /** 取一条待处理消息（FIFO）；无消息返回 undefined。子代理 request step 每轮 request 前调用。 */
  takeMessage(agentId: string): string | undefined {
    const q = this.inbox.get(agentId)
    if (!q || q.length === 0) return undefined
    return q.shift()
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
