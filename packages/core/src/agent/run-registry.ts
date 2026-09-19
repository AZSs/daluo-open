/**
 * **run 注册表**（R10；spec/run-registry.md）：让"某条任务在跑吗 / 什么状态 / 能不能取消"从
 * **只有服务端内部知道**变成**基座服务**。
 *
 * 改前实测：`server.ts` 里 `runningAborts` 是个**内部 Map**，外部拿不到；`GET /running` 只答
 * 「这个 session 是否在跑」一个布尔；想知道"哪个 run、谁启的、什么时候起的、结果怎样"，
 * 只能自己去 follow JSONL 并按 seq 解析（清单原话）。于是产品那句「按钮触发后能查这条记录的
 * 任务在跑吗/进度/结果；能取消；刷新页面不丢」没有任何基座支撑。
 *
 * **进程内、纯内存、无 IO**：进程死即灭（同 `backgroundRegistry` 的豁免语义）。跨进程观测
 * 仍然只有会话日志那条路——这是**有意的边界**，写进 spec，不假装它是分布式的。
 */
import { randomUUID } from 'node:crypto'

/** 一次 run 的生命周期状态。 */
export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled'

export interface RunRecord {
  /** `run-<hex>`：对外稳定标识（`/runs/:id` 用它）。 */
  id: string
  /** 会话 id 与它落盘的日志文件（`logFile` 是"这次 run 写哪本账"的唯一坐标）。 */
  sessionId: string
  logFile: string
  startedAtMs: number
  endedAtMs?: number
  status: RunStatus
  /**
   * **谁启的**（R5 principal）：本机 launch token 那条路恒为 `'local'`；
   * 产品接了自己的 verifier 之后，"我启的 run"才真的有区分度（`list({ principalId })` / `?mine=1`）。
   */
  principalId?: string
  /** 任意标签（R14 的预热：run ←→ 业务实体）。基座不看内容，只负责原样带出来。 */
  meta?: Readonly<Record<string, string>>
  /** 失败时的原因（status='failed' 才有）。 */
  error?: string
}

export interface StartRunInput {
  sessionId: string
  logFile: string
  principalId?: string
  meta?: Readonly<Record<string, string>>
  /** 注入时钟（判据要确定性；不摸 `Date.now()`）。 */
  nowMs?: number
}

export interface RunHandle {
  id: string
  /** 中断控制器：`cancel()` 就是 abort 它；run 内部按既有语义收尾（不会半途丢日志）。 */
  abort: AbortController
}

export type RunFilter = {
  /** 会话 **id**（`s-1789…`，不带 `.jsonl`）。 */
  sessionId?: string
  /**
   * **日志文件名**（`s-1789….jsonl`）。与 `sessionId` 分开两个过滤项是**有意**的：
   * 仓里这两样东西在别处都叫 `session`（`/running?session=` 要的是文件名、`/runs?session=` 是本 id），
   * 同名不同义最容易咬人。这里各给各的名字，**不做"两个都试试"的宽容匹配**。
   */
  logFile?: string
  status?: RunStatus
  principalId?: string
  /**
   * **按标签子集匹配**（R14；`spec/run-registry.md`）：给的每一对都要与 record 的 `meta` 相等；
   * `{}` = 不过滤；record 没有 `meta` 时只被空过滤命中。
   *
   * 这是"业务实体 → run"那一半——业务库存在产品那边（R19），基座只回答"哪些 run 带着这一对标签"。
   * **匹配是快照上的**：`meta` 记的是开跑那一刻的关联，标签后来改了也不回填（决策 1）。
   */
  meta?: Readonly<Record<string, string>>
}

/**
 * 进程级 run 注册表。**不持有 run 本身的引用**——只有身份、状态与那个中断器；
 * 进度与结果仍然从**会话日志**读（日志是唯一真相，这条不因为多了一张表而改变）。
 */
export class RunRegistry {
  private readonly runs = new Map<string, RunRecord>()
  private readonly aborts = new Map<string, AbortController>()
  private readonly listeners = new Set<(record: RunRecord) => void>()

  /** 登记一次 run（并给出它的中断器）。 */
  start(input: StartRunInput): RunHandle {
    const id = `run-${randomUUID().replace(/-/gu, '').slice(0, 12)}`
    const abort = new AbortController()
    const record: RunRecord = {
      id,
      sessionId: input.sessionId,
      logFile: input.logFile,
      startedAtMs: input.nowMs ?? Date.now(),
      status: 'running',
      ...(input.principalId !== undefined ? { principalId: input.principalId } : {}),
      ...(input.meta !== undefined ? { meta: input.meta } : {}),
    }
    this.runs.set(id, record)
    this.aborts.set(id, abort)
    this.通知(record)
    return { id, abort }
  }

  /** 收尾（`cancelled` 也走这里——取消不特殊，它只是另一个终止原因）。 */
  finish(id: string, outcome: { status: Exclude<RunStatus, 'running'>; error?: string; nowMs?: number }): void {
    const 旧 = this.runs.get(id)
    if (旧 === undefined) return // 已下架/不认识的 id：静默（收尾路径不该抛）
    if (旧.status !== 'running') return // 已经收过尾：幂等，不覆盖第一个终止原因
    const 新: RunRecord = {
      ...旧,
      status: outcome.status,
      endedAtMs: outcome.nowMs ?? Date.now(),
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
    }
    this.runs.set(id, 新)
    this.aborts.delete(id)
    this.通知(新)
  }

  /** 查一个（认不出回 undefined——调用方据此回 404）。 */
  get(id: string): RunRecord | undefined {
    return this.runs.get(id)
  }

  /** 列（按开始时间倒序：最近的在最前，与界面"最近活动在前"同约定）。 */
  list(filter: RunFilter = {}): RunRecord[] {
    return [...this.runs.values()]
      .filter((r) => (filter.sessionId === undefined ? true : r.sessionId === filter.sessionId))
      .filter((r) => (filter.logFile === undefined ? true : r.logFile.endsWith(filter.logFile)))
      .filter((r) => (filter.status === undefined ? true : r.status === filter.status))
      .filter((r) => (filter.principalId === undefined ? true : r.principalId === filter.principalId))
      // R14：子集匹配（`Object.entries({})` 是空数组 ⇒ `every` 恒真 ⇒ `{}` 天然 = 不过滤）
      .filter((r) => (filter.meta === undefined ? true : Object.entries(filter.meta).every(([k, v]) => r.meta?.[k] === v)))
      .sort((a, b) => b.startedAtMs - a.startedAtMs)
  }

  /** 该会话当前**在跑**的那一条（同会话串行 ⇒ 至多一条）。 */
  runningOf(sessionId: string): RunRecord | undefined {
    return this.list({ sessionId, status: 'running' })[0]
  }

  /**
   * 按会话日志文件取消。回 `{cancelled, record?}`——**幂等**：
   * 没在跑就回 `cancelled:false` 而不是抛/报错（"取消失败"与"本来就没跑"是两件事，
   * 但它们对调用方的含义相同：现在没有在跑的东西了）。
   */
  cancelByLogFile(logFile: string): { cancelled: boolean; record?: RunRecord } {
    const 命中 = this.list({ status: 'running' }).find((r) => r.logFile === logFile)
    if (命中 === undefined) return { cancelled: false }
    return this.cancel(命中.id)
  }

  /**
   * 按 run id 取消。**取消是协作式的**——`abort()` 只是发出请求，run 自己收尾（finally 里落 'cancelled'）。
   * 所以 `cancelled` 的含义定死为「**这次调用**让一个还在跑、且尚未被取消过的 run 进入取消」：
   * 第二次调回 `false`（这一次没做任何新事），但 `record` 照给——调用方据此知道现在是什么状态。
   *
   * 幂等由**两个条件**实现（原先还多写了一句 `status !== 'running'` 的检查，变异证明它**删掉行为不变**——
   * `aborts` 在收尾时就删了、且 `signal.aborted` 也判得出"已被取消过"，那句话是死分支，故删除）：
   * ①跑完的 run 在 `finish` 里已从 `aborts` 下架 ⇒ `abort === undefined`；
   * ②还在跑但已被取消过的 ⇒ `abort.signal.aborted === true`。
   */
  cancel(id: string): { cancelled: boolean; record?: RunRecord } {
    const 命中 = this.runs.get(id)
    if (命中 === undefined) return { cancelled: false }
    const abort = this.aborts.get(id)
    if (abort === undefined || abort.signal.aborted) return { cancelled: false, record: 命中 }
    abort.abort('user-interrupt')
    return { cancelled: true, record: 命中 }
  }

  /**
   * 订阅状态变化（登记 / 收尾）。回退订函数。
   *
   * **订阅是进程内的**：载体（server/CLI）若要把它推给浏览器，走它自己的通道
   * （server 侧已有按会话的 `/events` SSE）——本片**不新开**一条 run 的 SSE 端点，
   * 因为"刷新页面不丢"由"重新查一次 `/runs`"就已经满足。
   */
  subscribe(listener: (record: RunRecord) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private 通知(record: RunRecord): void {
    for (const l of this.listeners) {
      // 订阅者的异常不该影响 run 本身（同 `backgroundRegistry` 的隔离语义）
      try {
        l(record)
      } catch {
        /* 吞掉：订阅者自己负责 */
      }
    }
  }
}

/**
 * **不做进程级单例**（与 `backgroundRegistry` 有意不同）：那个是"进程里所有会话共享的后台任务台账"，
 * 而 run 注册表是**每个载体自己的视图**——一个进程里若有两个 server（测试里遍地都是），
 * 单例会让 A 的 `/runs` 列出 B 的 run（跨实例串台）。载体自己持有一个（server 建在
 * `createDaluoFetch` 里并经 `handle.runs` 暴露），要共享就在装配处把同一个实例传出去。
 */
