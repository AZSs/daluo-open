/**
 * 异步 subagent registry（spec/async-subagent.md）：subagent run_in_background + subagent_stop + subagent_send（resume 续写）的承载；**查询统一走 `task_list`**（2026-09-13）。
 * **进程内运行态（原则①豁免）**——进程死即灭、不需冷恢复，不进事件日志、不参与 fold/snapshot/compaction。
 * 对齐批5 BackgroundRegistry 模式（模块级单例 + reset），但任务类型是「子代理」非「child 进程」——独立 registry 不泛化。
 * agentId 进程级递增唯一（agent-1/agent-2/…）。
 */
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { currentHost } from './host-scope.ts'
import { SUBAGENT_STOP, TASK_LIST } from './tools/names.ts'
import type { SubagentIdentity } from './subagent-identity.ts'
import type { Tool } from './tool.ts'

/** 子代理持久 session 目录（resume 续写用——进程内持久可寻址，比 mkdtemp 临时目录可续写；进程死即灭由 OS 清理）。 */
export const SUBAGENTS_DIR = join(tmpdir(), 'daluo-subagents')

/**
 * **后台子代理并发上限**（G5-04）。默认 20（对齐 claudecode 的「同一会话 20 个子代理并发」，
 * `.scratch/agent-gap-research/C-competitors.md:51`）；`DALUO_MAX_CONCURRENT_SUBAGENTS` 可改。
 *
 * **为什么需要**：`subagent(run_in_background)` 一次返回就撒手不管，模型可以一口气起几十个后台子代理，
 * 每个都在跑 LLM 请求 + 写自己的 JSONL ⇒ 并发槽、身份/速率上限、磁盘一起炸，而且**没有人看得见**。
 * 上游的结论是「超限就明说」（`Concurrent subagent limit reached`），我们照此**fail loud**。
 *
 * **只约束后台**：前台子代理是内联跑的、不经过本 registry（既不占槽也不受限）——
 * 上限的靶子是「模型一次撒一堆」。
 */
export const DEFAULT_MAX_CONCURRENT_SUBAGENTS = 20

/** 上限的环境变量名。 */
export const MAX_CONCURRENT_SUBAGENTS_ENV = 'DALUO_MAX_CONCURRENT_SUBAGENTS'

/**
 * 超出并发上限（**具名错误**）。文案只有一处来源：`AsyncAgentRegistry.capacityError()`
 * ——工具层据此转成人话的 error result（模型要能照着做），不另拼一份（两份文案必然漂移）。
 */
export class SubagentLimitError extends Error {
  readonly max: number
  readonly running: number

  constructor(max: number, running: number) {
    super(
      `子代理并发上限已达（${running}/${max} 个后台子代理在跑）——先 ${SUBAGENT_STOP} 停掉不再需要的、`
      + `或等它们完成（${TASK_LIST} task=subagent:<id> 查进度）再起新的`,
    )
    this.name = 'SubagentLimitError'
    this.max = max
    this.running = running
  }
}

/**
 * 解析上限（显式参数优先于 env）。**非法值 fail loud**，不静默回落默认——
 * 静默回落会让「我明明设了 2 怎么还在跑 20 个」变成一个查不出来的谜。
 * 口径：未设 / 空串 = 用默认；写了但**不是 ≥1 的整数** = 抛。
 */
function resolveMaxConcurrent(explicit: number | undefined, raw: string | undefined): number {
  if (explicit !== undefined) {
    if (!Number.isInteger(explicit) || explicit < 1) {
      throw new Error(`子代理并发上限非法：${explicit}（须为 ≥1 的整数）`)
    }
    return explicit
  }
  const text = raw?.trim() ?? ''
  if (text === '') return DEFAULT_MAX_CONCURRENT_SUBAGENTS
  const parsed = Number(text)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${MAX_CONCURRENT_SUBAGENTS_ENV} 非法：${JSON.stringify(raw)}（须为 ≥1 的整数；不设则默认 ${DEFAULT_MAX_CONCURRENT_SUBAGENTS}）`)
  }
  return parsed
}

/**
 * 异步子代理的**执行态**（来源词表之一）：「停了」叫 `stopped`（与 bash 后台一致），
 * 「失败」叫 `failed`（与 bash 的 `error` 不同）——统一映射见 `agent/task-status.ts`。
 */
export type AsyncAgentStatus = 'running' | 'completed' | 'failed' | 'stopped'

export interface AsyncAgentTask {
  /**
   * **哪个 host 起的**（`D-18` 多窗口收口）：与后台任务同一个口径 ——
   * 多窗口下 A 不该看见/停掉 B 的子代理（同一块面板、同一类串味）。
   */
  owner?: string
  agentId: string
  status: AsyncAgentStatus
  /** 子代理最终 reply（completed/failed 时有）。 */
  reply?: string
  /** 子代理 session 路径（供 subagent_send 续写）。 */
  logFile: string
  /**
   * 起来的时间（ISO）与结束时间（终态时写）——**进程内展示字段**（原则①豁免：进程死即灭，
   * 不进事件日志、不参与 fold/snapshot）。页面「N 个子智能体」要显示「已运行 12 分 26 秒」，
   * 没有它就只能显示「运行中」——那是另一句信息量更低的话。
   */
  startedAt: string
  finishedAt?: string
  /**
   * 给人看的一小段（刀73b）：角色名优先，没有角色就是派活那句话。**只给屏上的常驻读数用**
   * （状态栏「还有几个在跑」、`/status` 的一条一行）——`agentId` 是排障用的，屏上没人靠它认识任务。
   */
  label?: string
  /**
   * **发起时的身份摘要**（`P1-c`）：续跑（`subagent_send`）前据此比对——同 logFile 换了 cwd/工具集
   * 就拒绝续跑（见 `subagent-identity.ts`）。进程内运行态（豁免语义）：进程死即灭，续跑本来也只在
   * 同进程内可用。旧任务没有它 ⇒ 比对跳过（零迁移，不把「不知道」当成「不匹配」）。
   */
  identity?: SubagentIdentity
  /**
   * **起它时用的工具集**（issue #68）：`subagent_send` 续跑时原样传回 `runSubagent`——
   * 否则续跑那一轮工具面为空（模型看得到历史、却没有 read/edit/bash）。
   * 进程内运行态（原则①豁免）：进程死即灭，续跑本来也只在同进程内可用。
   */
  tools?: readonly Tool[]
}

/** 执行器：跑一个子代理，返回结果。signal = 外部取消（stop abort）；logFile = 持久 session 路径（resume 续写）。 */
export type AsyncAgentRun = (signal: AbortSignal, logFile: string) => Promise<{ status: 'completed' | 'failed'; reply: string }>

export class AsyncAgentRegistry {
  private readonly tasks = new Map<string, AsyncAgentTask>()
  private readonly controllers = new Map<string, AbortController>()
  /** 运行中续写的消息邮箱（agentId → 待处理消息 FIFO，进程内运行态豁免）。 */
  private readonly inbox = new Map<string, string[]>()
  private seq = 0
  /** 后台子代理并发上限（G5-04）；`maxConcurrent` 之外的任务数由 `runningCount()` 数出来。 */
  readonly maxConcurrent: number

  constructor(maxConcurrent?: number, env: NodeJS.ProcessEnv = process.env) {
    this.maxConcurrent = resolveMaxConcurrent(maxConcurrent, env[MAX_CONCURRENT_SUBAGENTS_ENV])
  }

  /** 运行中的任务数（**只有 running 占槽**；终态自动释放）。 */
  runningCount(): number {
    let n = 0
    for (const task of this.tasks.values()) if (task.status === 'running') n += 1
    return n
  }

  /**
   * 还能不能起新的——超限时返回那条**可行动**错误，否则 undefined。
   * 工具层**在 annotate 之前**调它：超限时不能留下「一条 `subagent/start` 却没有对应任务」的半截状态。
   */
  capacityError(): SubagentLimitError | undefined {
    const running = this.runningCount()
    return running >= this.maxConcurrent ? new SubagentLimitError(this.maxConcurrent, running) : undefined
  }

  /**
   * **接管一个「已在飞」的前台子代理**（`P1-b`，spec/a3-subagent.md 演进「前台→后台交接」）。
   *
   * 场景：前台子代理运行中用户按了中断。若直接 abort，前面干完的活全丢——所以把**同一个** run
   * 原样交给本 registry 继续跑（调用方已经用 `agentId`/`logFile` 起了子会话，这里只登记与挂完成回调）。
   *
   * 三条不变量：①**容量上限照旧**（交接不是后门，超限 ⇒ 抛 `SubagentLimitError`，调用方据此如实中止）；
   * ②**stop 仍有效**（controller 进 `controllers`，`subagent_stop` 能打断它）；③完成后 `task_list`
   * 查得到最终 reply（与 spawn 的完成语义同源，共用 `挂完成`）。
   */
  adoptInFlight(input: {
    agentId: string
    logFile: string
    controller: AbortController
    run: Promise<{ status: 'completed' | 'failed'; reply: string }>
    label?: string
    startedAt?: string
    identity?: SubagentIdentity
    /** 起它时用的工具集（issue #68；交接后 `subagent_send` 续跑要用）。 */
    tools?: readonly Tool[]
  }): void {
    const 超限 = this.capacityError()
    if (超限) throw 超限
    if (this.tasks.has(input.agentId)) throw new Error(`接管失败：agentId '${input.agentId}' 已在任务表里`)
    mkdirSync(SUBAGENTS_DIR, { recursive: true })
    const task: AsyncAgentTask = {
      agentId: input.agentId,
      status: 'running',
      logFile: input.logFile,
      startedAt: input.startedAt ?? new Date().toISOString(),
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.identity !== undefined ? { identity: input.identity } : {}),
      ...(input.tools !== undefined ? { tools: input.tools } : {}),
    }
    this.tasks.set(input.agentId, task)
    this.controllers.set(input.agentId, input.controller)
    this.挂完成(input.agentId, task, input.controller, input.run)
  }

  /** 完成回调（spawn / adoptInFlight 共用）：只在仍 running 时写终态——被 stop 过就保持 stopped。 */
  private 挂完成(
    _agentId: string,
    task: AsyncAgentTask,
    controller: AbortController,
    run: Promise<{ status: 'completed' | 'failed'; reply: string }>,
  ): void {
    void (async () => {
      try {
        const r = await run
        if (task.status === 'running') {
          task.status = r.status
          task.reply = r.reply
          task.finishedAt = new Date().toISOString()
        }
      } catch (error) {
        // 被打断（stop abort）→ 保持 stopped，不覆盖为 failed
        if (task.status === 'running' && !controller.signal.aborted) {
          task.status = 'failed'
          task.reply = error instanceof Error ? error.message : String(error)
          task.finishedAt = new Date().toISOString()
        }
      }
    })()
  }

  /** 启动异步子代理（同步返回 agentId，子代理异步跑）。agentId 可注入（subagent 工具传 subagentId 关联事件溯源）。 */
  spawn(run: AsyncAgentRun, agentId?: string, label?: string, identity?: SubagentIdentity, tools?: readonly Tool[]): { agentId: string } {
    // 上限是**不变量**（G5-04）：工具层有更早、更友好的一次预检，但任何调用方都不该绕过它。
    const 超限 = this.capacityError()
    if (超限) throw 超限
    this.seq += 1
    const id = agentId ?? `agent-${this.seq}`
    mkdirSync(SUBAGENTS_DIR, { recursive: true })
    const logFile = join(SUBAGENTS_DIR, `${id}.jsonl`)
    const task: AsyncAgentTask = {
      agentId: id,
      status: 'running',
      // 归属在**唯一一处**取：显式给了用它，否则从当前 host 作用域取（与 `background.spawn` 同一个教训 ——
      // 让调用方传总有人忘）
      ...((currentHost()) !== undefined ? { owner: currentHost() } : {}),
      logFile,
      startedAt: new Date().toISOString(),
      ...(label !== undefined ? { label } : {}),
      ...(identity !== undefined ? { identity } : {}),
      ...(tools !== undefined ? { tools } : {}),
    }
    this.tasks.set(id, task)
    const controller = new AbortController()
    this.controllers.set(id, controller)

    this.挂完成(id, task, controller, run(controller.signal, logFile))

    return { agentId: id }
  }

  /** **等这些子代理出现终态**（`task_wait` 用，`P2`）：进程内 25ms 轮询，零 LLM/工具往返。 */
  async waitFor(agentIds: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<{ done: AsyncAgentTask[]; pending: AsyncAgentTask[] }> {
    const 截止 = Date.now() + Math.max(0, timeoutMs)
    const 取样 = (): { done: AsyncAgentTask[]; pending: AsyncAgentTask[] } => {
      const 目标 = agentIds.map((id) => this.tasks.get(id)).filter((t): t is AsyncAgentTask => t !== undefined)
      return { done: 目标.filter((t) => t.status !== 'running'), pending: 目标.filter((t) => t.status === 'running') }
    }
    for (;;) {
      const s = 取样()
      if (s.pending.length === 0 || Date.now() >= 截止 || signal?.aborted === true) return s
      await new Promise<void>((r) => setTimeout(r, 25))
    }
  }

  get(agentId: string): AsyncAgentTask | undefined {
    return this.tasks.get(agentId)
  }

  /**
   * 清掉**已结束**的子代理条目（issue #65；与 `BackgroundRegistry.clearFinished` 对称）。
   * 为什么需要：registry 是进程级单例、没有 TTL ⇒ 长驻进程（TUI/serve）里 `task_list` 的历史子代理
   * 条目只增不减，`controllers`/`inbox` 也一直持着已结束任务的引用。**运行中的不删**（同后台语义）。
   * @returns 清掉的条数（页面可据以显示「已清空 N 条」）。
   */
  clearFinished(opts: { owner?: string } = {}): number {
    let removed = 0
    for (const [agentId, task] of this.tasks) {
      if (task.status === 'running') continue
      // 归属口径与后台任务一致：自己的 + 无归属的（无归属的谁也都能看见 ⇒ 谁也都能清）
      if (opts.owner !== undefined && task.owner !== opts.owner && task.owner !== undefined) continue
      this.tasks.delete(agentId)
      this.controllers.delete(agentId)
      this.inbox.delete(agentId)
      removed += 1
    }
    return removed
  }

  /** 停止运行中任务（真 abort——触发 AbortSignal 打断子代理 LLM 调用 + 标记 stopped）；非运行中/不存在 → stopped:false。 */
  stop(agentId: string): { stopped: boolean } {
    const task = this.tasks.get(agentId)
    const controller = this.controllers.get(agentId)
    if (!task || task.status !== 'running') return { stopped: false }
    /**
     * **先 abort、成了才写状态**（`2026-12-04` 外部审计 `session-runtime.md`）。反过来的顺序有两个病：
     * `abort()` 会同步跑监听器（LLM fetch 的 abort 处理就在里面），监听器抛错 ⇒ 异常冒到调用方，
     * 而 `status` 已经写成 `stopped` —— 任务其实还在烧 LLM 调用，却已经不是 running 了：`prune`
     * 会把它连同 `controllers`/`inbox` 一起删掉，之后再没有任何手段能停它。
     * 现在的语义：没 abort 成功就**不声称停过**，如实回 `stopped: false`，状态留 `running`。
     */
    try {
      controller?.abort() // 真 abort：打断子代理 request step 的 LLM 调用
    } catch {
      return { stopped: false }
    }
    task.status = 'stopped'
    task.finishedAt = new Date().toISOString()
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

  list(opts: { owner?: string } = {}): AsyncAgentTask[] {
    const 全 = [...this.tasks.values()]
    if (opts.owner === undefined) return 全
    // 与 `BackgroundRegistry.list` 同口径：自己的 + 无归属的
    return 全.filter((t) => t.owner === opts.owner || t.owner === undefined)
  }
}

let singleton: AsyncAgentRegistry | undefined

/** 进程级单例（进程内所有会话共享；进程死即灭——豁免语义）。上限在**首次取用时**按 env 定死。 */
export function asyncAgentRegistry(): AsyncAgentRegistry {
  if (!singleton) singleton = new AsyncAgentRegistry()
  return singleton
}

/** 重置单例（测试隔离用）。 */
export function resetAsyncAgentRegistry(): void {
  singleton = undefined
}

/** 在跑的后台子代理（刀73b 的**窄读面**：只有 id 与 label，给状态栏与 `/status` 当常驻读数）。 */
export interface RunningSubagentReadout {
  /** 与 `task_list task=subagent:<id>` 同一个 id（排障/停它时用）。 */
  id: string
  /** 屏上印的那一小段（角色名或派活那句话）；发起方没给就没有。 */
  label?: string
}

/**
 * **此刻还在跑的后台子代理**（刀73b）。
 *
 * 为什么单独开一个函数、而不是让 UI 直接摸 `asyncAgentRegistry()`：registry 的手上有 `stop` / `send` /
 * `spawn`——那是模型工具的权，屏上的读数不该拿到它们（一个只想画「2」的地方不该能顺手停掉任务）。
 * 所以对外只给「谁、叫什么」这一层，且**只读 running**：终态的任务留在 registry 里给 `task_list` 定性，
 * 但屏上的「还有几个在跑」不该把跑完的也算进去（那是另一句假话：数字不降，用户以为卡住了）。
 *
 * 口径是**当下进程内**的运行态（豁免语义，见文件头）：重启后为空，与 `task_list` 的「重启即灭」一致。
 */
export function runningBackgroundSubagents(): RunningSubagentReadout[] {
  return asyncAgentRegistry().list()
    .filter((t) => t.status === 'running')
    .map((t) => ({ id: t.agentId, ...(t.label !== undefined ? { label: t.label } : {}) }))
}
