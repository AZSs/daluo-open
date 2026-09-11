/**
 * Agent Teams 服务（spec/agent-team.md）：对等多 agent 协作的三件套**纯逻辑**。
 *
 * - **roster**：扁平花名册（名字唯一、不可重用、只有 Lead 能创建）
 * - **mailbox**：对等消息（任意成员↔任意成员，落日志可重放）
 * - **task board**：共享任务 + CAS revision + blockedBy DAG（主动认领，非 planner 下发）
 *
 * **原则①**：本服务不持有真相——所有状态经 `log.append` 落事件、从 `log.state.team` 读回投影。
 * 进程崩了重建服务即复原（有测试保证）。**不使用**进程内 registry 存协作态（那会让 Teams 重启失忆）。
 *
 * 对齐上游：dsh（三件套均进 Root Session 日志、CAS `TEAM_TASK_STALE_REVISION`、
 * failed 成员永久占名、`TEAM_SELF_MESSAGE`）+ claudecode（扁平花名册「roster is flat」）。
 */
import type { EventLog } from '../../session/event-log.ts'
import type { SessionEvent } from '../../session/event/schema.ts'

/** 团队配置（对齐 dsh Config 缺省）。 */
export interface TeamConfig {
  maxMembers: number
  maxTasks: number
}

export const TEAM_DEFAULTS: TeamConfig = { maxMembers: 8, maxTasks: 256 }

/** 团队错误（带机器可读码，对齐 dsh TeamError）。 */
export class TeamError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'TeamError'
    this.code = code
  }
}

export interface SpawnTeammateInput {
  name: string
  prompt: string
  /**
   * 成员会话的**上下文来源**（**不是模型供应商**——曾名 `provider`，与「模型 provider」
   * 撞义，2026-09-11 改名；模型用 `model` 字段配）。
   *
   * 当前 `fork` **等价于 `fresh`**：未实现「继承 Root 已完成轮次的历史」，peer 一律全新
   * 会话（各自独立 logFile）。保留枚举是为留演进位（审计 A5 标其为未实现的参数）。
   */
  context?: 'fresh' | 'fork'
  /**
   * 该成员跑在哪个模型上（缺省 = 会话模型）。**异构议事会**的基础（spec 决策 9）：
   * 让约束/审查席位用不同模型，避免与提案席位共享同一盲区（同模型自审等于没审）。
   * 对齐 Tianshu `CouncilSeat.model`（`council-routing.ts:23-24`）。
   */
  model?: string
}

export interface TeamServiceOptions extends Partial<TeamConfig> {
  /**
   * 起成员会话（由 runner 注入——解循环依赖，对齐 subagent 的 deps seam）。
   * **返回该成员首轮回复**——Lead 据此收集成员产出（否则「派了活拿不到结果」）。
   */
  spawnPeer: (name: string, prompt: string, context: 'fresh' | 'fork', model?: string) => Promise<string>
  /**
   * 落一条 team 事件——**必须与主会话其它事件共用同一个串行器**。
   *
   * 为什么是注入而不是本服务自建 promise chain：Root 日志有**多个写入方**
   * （runner 的 request/dispatch、todo/goal 工具走 annotator、本服务的 team/*）。
   * 各自维护一条链 = 多条链并发读同一个 `snapshot()` 算 seq = **撞号**。
   *
   * 真实事故（2026-09-11 组队审查）：并发 spawn 时 `seq=13` 被写两次
   * （`goal/set` 与 `team/member` 各算了一次），随后 `EventLog.append` 因
   * 「lastSeq=14，收到 16」直接崩掉整个 run。修法即此处——统一到一条链
   * （对齐 dsh 的 `TeamJournal.transact`：每 rootId 单一串行事务）。
   */
  appendEvent: (event: TeamEventBody) => Promise<void>
  /**
   * 确认成员的初始 prompt **真已落进它的会话**（落 active 前的门禁）。
   *
   * 对齐 dsh `checkpointInitialPrompt`（`roster.ts:340-390`）：dsh 必须等到能从子 Session
   * 读回那条 initial user message 才允许提交 `active`，否则宁可判 `failed`——防止
   * 「花名册说成员 active 了，但它的 prompt 根本没落盘」这种**谎报可用**。
   *
   * daluo 的对应做法：peer 会话是 JSONL，**从磁盘重读**确认 prompt 在内（不是信任内存态）。
   * 缺省不注入 = 跳过该门禁（既有调用方/测试行为不变）。
   */
  verifyPromptPersisted?: (name: string, prompt: string) => Promise<boolean>
}

/** Lead 的保留名（对齐 claudecode `TEAM_LEAD_NAME = 'team-lead'` 的简化：daluo 用 `lead`）。 */
export const LEAD_NAME = 'lead'

/** 发消息结果——**如实**反映投递状态（审计 A3：此前一律谎报成功）。 */
export type SendResult =
  | { id: string; delivered: true }
  | { id: string; delivered: false; reason: string }

type Member = { name: string; context: 'fresh' | 'fork'; phase: 'provisioning' | 'active' | 'failed' }
type Task = { id: string; subject: string; status: 'pending' | 'in_progress' | 'completed' | 'deleted'; ownerName?: string; blockedBy: string[]; revision: number }

/** 分配式 Omit：逐个 union 成员 Omit，保留 discriminated union 的收窄（直接 Omit 会退化成宽对象）。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * 待 append 的 team 事件：公共骨架（sessionId/seq/ts）由 append 补齐，**载荷字段受 schema 约束**。
 * 用 Record<string, unknown> 会让 `tsc` 对事件载荷失去校验（字段拼错/漏传要拖到运行时 zod 才拒）。
 */
type TeamEventBody = DistributiveOmit<SessionEvent, 'sessionId' | 'seq' | 'ts'>

export class TeamService {
  private readonly log: EventLog
  private readonly config: TeamConfig
  private readonly spawnPeer: TeamServiceOptions['spawnPeer']
  private readonly verifyPromptPersisted: TeamServiceOptions['verifyPromptPersisted']
  /** 落盘（与主会话其它事件共用同一串行器——见 TeamServiceOptions.appendEvent 的说明）。 */
  private readonly appendEvent: TeamServiceOptions['appendEvent']
  /**
   * 正在运行的成员（进程内运行态——**原则①豁免**：进程死即灭、不需冷恢复）。
   *
   * 用途：`send_message` 据此**如实报告**消息是否被投递（而非一律谎报成功）。
   * 可丢弃性：丢了只会让 delivered 判定偏保守（当作不在运行），不影响协作真相
   * （消息本身仍落日志，随时可被后续运行读到）。**不参与 fold/snapshot/compaction**。
   */
  private readonly running = new Set<string>()
  /**
   * 写操作串行链——**所有变更走它**，使「读当前 → 校验 → append」成为**原子段**。
   *
   * 为什么必须：此前每个变更各自 check-then-act（读 fold 态 → 判断 → append），
   * 而 `tool-dispatch` 用 `Promise.all` **并行**执行同批工具调用——两个并发变更会读到
   * **同一份旧状态**，于是：建任务撞 id 静默丢数据、CAS 同 revision **双成功**、
   * maxTasks/maxMembers 被突破、`set_dependencies` 互指**造环后永久死锁**、
   * 同名并发 spawn 写坏 peer 文件。审计探针 B1–B5 逐条实测复现（`r2-audit.md`）。
   *
   * 对齐 dsh `TeamJournal.transact`（每 rootId 单一串行事务）——daluo 此前只串行了
   * `append`（seq 不撞），但**校验仍在串行段外**，故 CAS 是假的。
   */
  private writeChain: Promise<unknown> = Promise.resolve()
  /**
   * 当前是否已在串行段内。**必须**：`spawnTeammate` 在段内 `await spawnPeer`，而 peer
   * 内部会再调 `sendMessage`/`createTask` —— 那些调用若重新排队，就排在**正被自己占着**
   * 的链后面 → 自我死锁（E2E 实测：5000ms 超时）。
   *
   * 语义上这也对：重入发生在外层变更**尚未提交完**的中间态，它本就属于同一个原子段。
   */
  private inWrite = false

  /**
   * 把一次变更放进串行段（读-校验-写在链内原子完成）；**重入直接执行**（不再排队）。
   * 失败不阻断后续（链上吞掉结果，错误仍抛给本次调用方）。
   */
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inWrite) return fn() // 重入（peer 回调内再调本服务）——同属外层原子段
    const run = async (): Promise<T> => {
      this.inWrite = true
      try {
        return await fn()
      } finally {
        this.inWrite = false
      }
    }
    const next = this.writeChain.then(run, run)
    this.writeChain = next.catch(() => undefined)
    return next
  }

  constructor(log: EventLog, opts: TeamServiceOptions) {
    this.log = log
    this.config = { maxMembers: opts.maxMembers ?? TEAM_DEFAULTS.maxMembers, maxTasks: opts.maxTasks ?? TEAM_DEFAULTS.maxTasks }
    this.spawnPeer = opts.spawnPeer
    this.appendEvent = opts.appendEvent
    this.verifyPromptPersisted = opts.verifyPromptPersisted
  }

  /** TeamId 是隐式的——就是 Root SessionId（对齐 dsh：无创建事件）。 */
  private get teamId(): string {
    const id = this.log.state.sessionId
    if (!id) throw new TeamError('team: 日志无 sessionId（缺 session/created）', 'TEAM_NO_SESSION')
    return id
  }

  /**
   * 落一条 team 事件——委托给注入的串行器（与主会话其它事件同一条链）。
   * 本服务**不自建** promise chain：那会绕过共享串行器，与 annotator/Root append 并发撞 seq。
   */
  private append(body: TeamEventBody): Promise<void> {
    if (!this.teamId) throw new TeamError('team: 日志无 sessionId（缺 session/created）', 'TEAM_NO_SESSION')
    return this.appendEvent(body)
  }

  // ── roster ──────────────────────────────────────────────

  getRoster(): readonly Member[] {
    return this.log.state.team.members
  }

  /** 成员是否存在（Lead 恒存在）。 */
  private isMember(name: string): boolean {
    return name === LEAD_NAME || this.log.state.team.members.some((m) => m.name === name && m.phase !== 'failed')
  }

  /** 名字是否已被占用（**含 failed 占位**——对齐 dsh「failed member permanently consumes its name」）。 */
  private nameTaken(name: string): boolean {
    return name === LEAD_NAME || this.log.state.team.members.some((m) => m.name === name)
  }

  /**
   * 创建命名成员。**仅 Lead**（扁平花名册：成员不能再创建成员，对齐 claudecode）。
   * 顺序对齐 dsh：先落 provisioning（占名）→ 起会话 → 成功才 active / 失败落 failed。
   * **返回成员首轮回复**——Lead 借此拿到成员产出（否则派了活却收不到结果）。
   */
  spawnTeammate(input: SpawnTeammateInput, ctx: { caller?: string } = {}): Promise<string> {
    return this.serialize(() => this.spawnTeammateInner(input, ctx))
  }

  private async spawnTeammateInner(input: SpawnTeammateInput, ctx: { caller?: string } = {}): Promise<string> {
    const caller = ctx.caller ?? LEAD_NAME
    if (caller !== LEAD_NAME) {
      throw new TeamError(
        `team: 只有 Team Lead 能创建成员（扁平花名册——对齐 claudecode「roster is flat」）`,
        'TEAM_LEAD_REQUIRED',
      )
    }
    if (this.nameTaken(input.name)) {
      throw new TeamError(`team: 名字 "${input.name}" 已被使用（名字不可重用）`, 'TEAM_MEMBER_NAME_TAKEN')
    }
    if (this.getRoster().length >= this.config.maxMembers) {
      throw new TeamError(`team: 成员数达上限 ${this.config.maxMembers}（含失败占位）`, 'TEAM_MEMBER_LIMIT')
    }
    const context = input.context ?? 'fresh'
    // ① 先占名（provisioning）——失败也永久占名
    await this.append({ type: 'team/member', teamId: this.teamId, member: { name: input.name, context, phase: 'provisioning' } })
    let reply: string
    // 运行态标记（进程内豁免）：spawnPeer 期间该成员「正在运行」，可接收消息
    this.running.add(input.name)
    try {
      reply = await this.spawnPeer(
        input.name,
        input.prompt,
        context,
        ...(input.model ? [input.model] : []),
      )
      // 落 active 前的门禁（对齐 dsh checkpointInitialPrompt）：确认初始 prompt 真已落进
      // 成员会话，否则宁可判 failed——不谎报「成员可用」。
      if (this.verifyPromptPersisted && !(await this.verifyPromptPersisted(input.name, input.prompt))) {
        throw new Error('初始 prompt 未落进成员会话（磁盘读不回）')
      }
    } catch (error) {
      await this.append({ type: 'team/member', teamId: this.teamId, member: { name: input.name, context, phase: 'failed' } })
      throw new TeamError(
        `team: 成员 "${input.name}" 启动失败：${error instanceof Error ? error.message : String(error)}`,
        'TEAM_PROVISIONING_FAILED',
      )
    } finally {
      this.running.delete(input.name) // 跑完即不在运行（消息将滞留，如实告知）
    }
    // ② 起会话成功且 prompt 确认落盘 → active
    await this.append({ type: 'team/member', teamId: this.teamId, member: { name: input.name, context, phase: 'active' } })
    return reply
  }

  // ── mailbox ─────────────────────────────────────────────

  getMessages(): readonly { id: string; senderName: string; targetName: string; content: string }[] {
    return this.log.state.team.messages
  }

  /**
   * 收件箱：**发给该成员**的消息（按落日志顺序 FIFO）。
   *
   * 补 mailbox 的读取侧——此前只有 `sendMessage`（写）与 `getMessages`（全量 API），
   * 模型面上**没有任何工具能读消息**，导致「协同消息只写不读」：成员发的消息 Lead 看不到，
   * 对等 mailbox 退化成单向广播。本方法供 `read_messages` 工具消费。
   *
   * 不含该成员自己发出的（那是「已发送」不是收件箱）；按名精确匹配 target。
   */
  getInbox(name: string): readonly { id: string; senderName: string; targetName: string; content: string }[] {
    return this.log.state.team.messages
      .filter((m) => m.targetName === name)
      .slice(this.inboxCursorOf(name))
  }

  /** 该成员的收件箱已读游标（已消费前缀长度——由 `team/inbox-read` 事件推进，进程崩了可恢复）。 */
  private inboxCursorOf(name: string): number {
    return this.log.state.team.inboxCursors.get(name) ?? 0
  }

  /**
   * 把该成员的收件箱标记为已读（游标推进到当前末尾）。
   *
   * 为什么需要：此前 `getInbox` 每次返回**全量历史**（无消费语义）——成员每轮
   * `read_messages` 都会重读所有旧消息 → context 膨胀 + 可能重复执行同一指令（审计 A3）。
   * 游标落日志（`team/inbox-read`），故跨进程恢复仍生效。
   */
  markInboxRead(name: string): Promise<void> {
    return this.serialize(() => this.markInboxReadInner(name))
  }

  private async markInboxReadInner(name: string): Promise<void> {
    const cursor = this.log.state.team.messages.filter((m) => m.targetName === name).length
    if (cursor === this.inboxCursorOf(name)) return // 无新消息，不落冗余事件
    await this.append({ type: 'team/inbox-read', teamId: this.teamId, member: name, cursor })
  }

  /** 对等发消息（任意成员↔任意成员；Lead 是合法 target）。 */
  sendMessage(input: { caller: string; target: string; content: string }): Promise<SendResult> {
    return this.serialize(() => this.sendMessageInner(input))
  }

  private async sendMessageInner(input: { caller: string; target: string; content: string }): Promise<SendResult> {
    if (input.caller === input.target) {
      throw new TeamError('team: 不能给自己发消息', 'TEAM_SELF_MESSAGE')
    }
    if (!this.isMember(input.caller)) {
      throw new TeamError(`team: 未知发送者 "${input.caller}"`, 'TEAM_UNKNOWN_SENDER')
    }
    if (!this.isMember(input.target)) {
      throw new TeamError(`team: 未知目标 "${input.target}"`, 'TEAM_UNKNOWN_TARGET')
    }
    const id = `msg-${this.getMessages().length + 1}`
    await this.append({
      type: 'team/message',
      teamId: this.teamId,
      message: { id, senderName: input.caller, targetName: input.target, content: input.content },
    })
    // **如实报告投递结果**（审计 A3）：消息已入日志永不丢，但若目标当前不在运行，
    // 它不会被消费——必须让调用方知道，而不是一律回「已发送」。
    const delivered = this.running.has(input.target)
    return delivered
      ? { id, delivered: true }
      : { id, delivered: false, reason: `成员 "${input.target}" 当前不在运行（消息已入日志，待其下次运行时读到）` }
  }

  // ── task board ──────────────────────────────────────────

  /** 看板（不含 deleted 墓碑）。 */
  getTaskBoard(): readonly Task[] {
    return this.log.state.team.tasks.filter((t) => t.status !== 'deleted')
  }

  private findTask(taskId: string): Task {
    const task = this.log.state.team.tasks.find((t) => t.id === taskId && t.status !== 'deleted')
    if (!task) throw new TeamError(`team: 未知任务 "${taskId}"`, 'TEAM_UNKNOWN_TASK')
    return task
  }

  /** 依赖是否全完成（DAG 门禁：**只影响可否 claim，不自动启动**——对齐 dsh）。 */
  private taskReady(task: Task): boolean {
    return task.blockedBy.every(
      (id) => this.log.state.team.tasks.find((t) => t.id === id)?.status === 'completed',
    )
  }

  /** 建任务（任意成员）。blockedBy 引用必须存在，且**不得成环**。 */
  createTask(input: { caller: string; subject: string; blockedBy?: readonly string[] }): Promise<Task> {
    return this.serialize(() => this.createTaskInner(input))
  }

  private async createTaskInner(input: { caller: string; subject: string; blockedBy?: readonly string[] }): Promise<Task> {
    if (!this.isMember(input.caller)) throw new TeamError(`team: 未知成员 "${input.caller}"`, 'TEAM_UNKNOWN_MEMBER')
    const active = this.getTaskBoard()
    if (active.length >= this.config.maxTasks) {
      throw new TeamError(`team: 任务数达上限 ${this.config.maxTasks}`, 'TEAM_TASK_LIMIT')
    }
    const blockedBy = [...(input.blockedBy ?? [])]
    for (const id of blockedBy) {
      if (!this.log.state.team.tasks.some((t) => t.id === id && t.status !== 'deleted')) {
        throw new TeamError(`team: blockedBy 引用未知任务 "${id}"`, 'TEAM_TASK_UNKNOWN_BLOCKER')
      }
    }
    const id = `task-${this.log.state.team.tasks.length + 1}`
    const task: Task = { id, subject: input.subject, status: 'pending', blockedBy, revision: 0 }
    this.assertNoCycle(task)
    await this.append({ type: 'team/task', teamId: this.teamId, task })
    return task
  }

  /**
   * 环检测（对齐 workflow/orchestrator.validateWorkflow 的拓扑排序）。
   *
   * 边方向：`task.blockedBy` 是**本任务依赖的**任务 → 有向边 `dep → task`（dep 完成才轮到 task）。
   * Kahn：入度 = 该任务的 blockedBy 数；每弹出一个节点，把「依赖它的」任务入度减一。
   */
  private assertNoCycle(candidate: Task): void {
    const blockedBy = new Map<string, readonly string[]>()
    for (const t of this.log.state.team.tasks) {
      if (t.status === 'deleted' || t.id === candidate.id) continue
      blockedBy.set(t.id, t.blockedBy)
    }
    blockedBy.set(candidate.id, candidate.blockedBy)

    const indegree = new Map<string, number>()
    for (const [id, deps] of blockedBy) indegree.set(id, deps.length)
    // 反向索引：dep → 依赖它的任务列表
    const dependents = new Map<string, string[]>()
    for (const [id, deps] of blockedBy) {
      for (const d of deps) dependents.set(d, [...(dependents.get(d) ?? []), id])
    }

    const queue = [...indegree.entries()].filter(([, n]) => n === 0).map(([k]) => k)
    let seen = 0
    while (queue.length > 0) {
      const id = queue.shift()!
      seen += 1
      for (const dependent of dependents.get(id) ?? []) {
        const n = (indegree.get(dependent) ?? 1) - 1
        indegree.set(dependent, n)
        if (n === 0) queue.push(dependent)
      }
    }
    if (seen !== blockedBy.size) {
      throw new TeamError('team: 任务依赖成环（blockedBy DAG 环）', 'TEAM_TASK_CYCLE')
    }
  }

  /**
   * 变更任务（CAS：expectedRevision 必须匹配）。
   * 授权：claim 任意成员（须 ready）；其余动作仅 owner 或 Lead。
   */
  updateTask(input: {
    caller: string
    taskId: string
    action: 'claim' | 'complete' | 'reassign' | 'set_dependencies' | 'delete'
    expectedRevision: number
    ownerName?: string
    blockedBy?: readonly string[]
  }): Promise<void> {
    return this.serialize(() => this.updateTaskInner(input))
  }

  private async updateTaskInner(input: {
    caller: string
    taskId: string
    action: 'claim' | 'complete' | 'reassign' | 'set_dependencies' | 'delete'
    expectedRevision: number
    ownerName?: string
    blockedBy?: readonly string[]
  }): Promise<void> {
    const current = this.findTask(input.taskId)
    if (current.revision !== input.expectedRevision) {
      throw new TeamError(
        `team: 任务 "${current.id}" revision 过期（期望 ${input.expectedRevision}，实际 ${current.revision}）`,
        'TEAM_TASK_STALE_REVISION',
      )
    }
    const isLead = input.caller === LEAD_NAME
    const isOwner = current.ownerName === input.caller
    const next: Task = { ...current, revision: current.revision + 1 }

    switch (input.action) {
      case 'claim': {
        if (!this.isMember(input.caller)) throw new TeamError(`team: 未知成员 "${input.caller}"`, 'TEAM_UNKNOWN_MEMBER')
        if (current.status !== 'pending') {
          throw new TeamError(`team: 任务 "${current.id}" 非 pending（${current.status}），不可认领`, 'TEAM_TASK_NOT_CLAIMABLE')
        }
        if (!this.taskReady(current)) {
          throw new TeamError(`team: 任务 "${current.id}" 被未完成的前置任务阻塞`, 'TEAM_TASK_BLOCKED')
        }
        next.status = 'in_progress'
        next.ownerName = input.caller
        break
      }
      case 'reassign': {
        if (!isLead) throw new TeamError('team: 只有 Lead 能重新指派任务', 'TEAM_LEAD_REQUIRED')
        if (!input.ownerName || !this.isMember(input.ownerName)) {
          throw new TeamError(`team: reassign 目标未知 "${input.ownerName ?? ''}"`, 'TEAM_UNKNOWN_MEMBER')
        }
        next.ownerName = input.ownerName
        break
      }
      case 'set_dependencies': {
        if (!isLead && !isOwner) {
          throw new TeamError('team: 需要任务 owner 或 Team Lead', 'TEAM_TASK_UNAUTHORIZED')
        }
        const deps = [...(input.blockedBy ?? [])]
        for (const id of deps) {
          if (!this.log.state.team.tasks.some((t) => t.id === id && t.status !== 'deleted')) {
            throw new TeamError(`team: blockedBy 引用未知任务 "${id}"`, 'TEAM_TASK_UNKNOWN_BLOCKER')
          }
        }
        next.blockedBy = deps
        this.assertNoCycle(next)
        break
      }
      case 'delete': {
        if (!isLead && !isOwner) {
          throw new TeamError('team: 需要任务 owner 或 Team Lead', 'TEAM_TASK_UNAUTHORIZED')
        }
        // 删除前检查：不得有活跃任务依赖它
        const dependent = this.getTaskBoard().find((t) => t.id !== current.id && t.blockedBy.includes(current.id))
        if (dependent) {
          throw new TeamError(`team: 任务 "${current.id}" 仍阻塞 "${dependent.id}"`, 'TEAM_TASK_HAS_DEPENDENTS')
        }
        next.status = 'deleted'
        break
      }
      case 'complete': {
        if (!isLead && !isOwner) {
          throw new TeamError('team: 需要任务 owner 或 Team Lead', 'TEAM_TASK_UNAUTHORIZED')
        }
        next.status = 'completed'
        break
      }
    }
    await this.append({ type: 'team/task', teamId: this.teamId, task: next })
  }
}
