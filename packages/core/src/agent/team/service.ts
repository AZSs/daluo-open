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
import type { SessionEvent, TeamMessage, TeamTaskResult } from '../../session/event/schema.ts'
import { normalizeWriteScopes, scopesOverlap } from '../../session/team-write-scope.ts'
import { DEFAULT_SUBAGENT_BUDGET, type RunBudget } from '../budget.ts'

/** 团队配置（对齐 dsh Config 缺省）。 */
export interface TeamConfig {
  /** **临时成员**上限（spec 决策 0：released 的不占）。 */
  maxMembers: number
  /**
   * 每个成员的**待收消息上限**（对齐 dsh `maxPendingMessagesPerMember`，缺省 64 / `TEAM_MAILBOX_FULL`）。
   * 目标长期不读而发送方狂发 → 收件箱会变成 context 炸弹，故在写入侧挡。
   */
  maxPendingMessagesPerMember: number
  /**
   * 成员的**运行预算**（spec/budget.md）：轮次 / token / 时长上限，防成员跑飞（实测单个成员
   * 可连续跑 24 分钟、213 次工具调用，期间 Lead 全程阻塞）。
   * 缺省 `{ maxTurns: 200 }`——**直接对齐** claudecode 子代理缺省（`forkSubagent.ts:65`）；
   * `maxDurationMs` 缺省不设（要限时由装配方显式给，避免误伤正常长任务）。
   */
  memberBudget: RunBudget
  /**
   * **议会席位**上限（独立配额，用户定 A 方案）。
   *
   * 为什么独立：席位是**长期资源承诺**（常驻、可积累上下文），临时员工是**按需消耗**
   * （用完散伙）——成本性质不同，不该互相挤占。用户选了 N 个席位就承担 N 个常驻的代价。
   */
  councilSeats: number
  maxTasks: number
}

export const TEAM_DEFAULTS: TeamConfig = {
  maxMembers: 8,
  councilSeats: 8,
  maxTasks: 256,
  maxPendingMessagesPerMember: 64,
  memberBudget: DEFAULT_SUBAGENT_BUDGET, // maxTurns: 200（对齐 claudecode 子代理缺省）
}

/**
 * 配置边界校验（对齐 dsh `index.ts:51-56` 的 `positiveLimit`）。
 *
 * **为什么在构造时 fail loud**：坏配置（0 / 负数 / 小数 / NaN / 超安全整数）此前靠
 * `?? 默认值` 兜底——`0` 不是 undefined，故会**静默生效**成「任何操作都撞上限」，
 * 表现为莫名其妙的拒绝，而非清晰的配置错误。配置错就该在启动时炸。
 */
function positiveLimit(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TeamError(`team: 配置 ${name} 必须是正整数（收到 ${value}）`, 'TEAM_INVALID_CONFIG')
  }
  return value
}

/** 预算配置校验（构造时 fail loud——坏配置（0/负数/小数）会让「任何操作都撞上限」静默生效）。 */
function validateBudget(budget: RunBudget): RunBudget {
  const out: RunBudget = {}
  for (const key of ['maxTurns', 'maxTokens', 'maxDurationMs'] as const) {
    const value = budget[key]
    if (value === undefined) continue
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new TeamError(`team: 配置 ${key} 必须是正整数（收到 ${String(value)}）`, 'TEAM_INVALID_CONFIG')
    }
    out[key] = value
  }
  return out
}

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
  /**
   * 职责简述（对齐 dsh `spawn_teammate.description`，≤200）。名字是短标识，description 说明派什么责；
   * 必填性在工具层强制（service 允许省略 → 落 `''`，与任务 description 同约定）。
   */
  description?: string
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
  /**
   * 后台执行（spec 决策 14）：立即返回，不等成员跑完；用 `getMemberResult` 取产出。
   * 缺省 false = 同步（阻塞到成员返回，行为不变）。
   */
  background?: boolean
  /**
   * 成员种类（配额归属）：`temp`（缺省，临时员工，占 `maxMembers`）/
   * `seat`（议会席位，占 `councilSeats` 的独立配额）——两套配额互不挤占（用户定）。
   */
  kind?: 'temp' | 'seat'
}

/** spawn/wake 的返回：同步给回复字符串，后台给确认对象。 */
export type SpawnOutcome = string | { name: string; background: true }

export interface TeamServiceOptions extends Partial<TeamConfig> {
  /**
   * 起成员会话（由 runner 注入——解循环依赖，对齐 subagent 的 deps seam）。
   * **返回该成员首轮回复**——Lead 据此收集成员产出（否则「派了活拿不到结果」）。
   * `signal` 为该成员**专属**的中断信号（`interrupt_agent` 用）——装配方须贯穿到会话 run。
   * `kind` 决定会话落点（`seat` 持久 / `temp` 临时——决策 28）。
   * `parentToolCallId` = **哪一次 `spawn_teammate` 调用派的**（S-06 的来源；既有调用点忽略多余参数 ⇒ 零破坏）。
   */
  spawnPeer: (
    name: string,
    prompt: string,
    context: 'fresh' | 'fork',
    model?: string,
    signal?: AbortSignal,
    kind?: 'temp' | 'seat',
    parentToolCallId?: string,
  ) => Promise<string>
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
   * `kind` 一并传入——席位与临时成员的会话路径不同（决策 28），探针须知道去哪读。
   */
  verifyPromptPersisted?: (name: string, prompt: string, kind?: 'temp' | 'seat') => Promise<boolean>
}

/** Lead 的保留名（对齐 claudecode `TEAM_LEAD_NAME = 'team-lead'` 的简化：daluo 用 `lead`）。 */
export const LEAD_NAME = 'lead'

/**
 * Lead 的保留**身份 id**（spec/agent-team.md 决策 20）：Lead 不在花名册里（隐式），
 * 但它是消息的合法发送方/接收方——身份空间里给它一个固定 id。成员 id 恒为 `mem-<n>`，
 * 前缀不同故不可能与 `lead` 相撞。
 */
export const LEAD_ID = 'lead'

/**
 * 成员视图（**读时派生，不落盘**）——对齐 dsh `TeamMemberView`（`types.ts:56-67`）。
 *
 * **为什么要两套状态**：durable `phase` 是「生命周期的落盘记录」（provisioning 成功 →
 * active），它**不等于「现在在干什么」**——成员跑完后 `phase` 仍是 `active`，但早已不在运行。
 * 只靠 phase 判断可用性 → 消息发给早已跑完的成员（谎报成功，审计 A3 的根因）。
 *
 * `status` 才是「现在能不能用它」：`running` 忙 / `idle` **空闲可唤醒** / `failed` 不可用。
 * 不落盘的理由：它是运行时的瞬时事实，落盘就是「日志外另存真相」（原则①）。
 */
/**
 * 成员的**编制态**（花名册维度：在编 / 空闲 / 建置中 / 失败 / 已释放）——
 * **不是执行态**，故不参与 `agent/task-status.ts` 的统一执行词汇。
 */
export type MemberLifecycleStatus = 'running' | 'idle' | 'provisioning' | 'failed' | 'released'

/**
 * 成员的**后台执行态**（run_in_background 派出的那次运行）：「被停」叫 `interrupted`
 * （与 bash/子代理的 `stopped` 同义不同词）——统一映射见 `agent/task-status.ts`。
 */
export type MemberRunStatus = 'running' | 'completed' | 'failed' | 'interrupted'

/** 后台成员的一次运行结果（进程内运行态，不落日志）。 */
export interface MemberRun { status: MemberRunStatus; reply?: string }

export interface MemberView {
  name: string
  /** 身份 id（`mem-<n>`；Lead 为 `lead`）——名字可重用，id 不重用（决策 20）。 */
  id: string
  /** 职责简述（对齐 dsh `TeamMemberView.description`）。 */
  description: string
  context: 'fresh' | 'fork'
  /**
   * 成员种类（配额归属，身份字段）：`temp` = 临时员工（用完 `dismiss_member` 散伙）/
   * `seat` = 议会席位（常驻编制，**不该释放**）。`list_agents` 据此提示 Lead 该不该释放——
   * 否则 Lead 分不清「这个成员干完活了该不该 dismiss」（对齐 dsh 的 kind 可观测性）。
   */
  kind: 'temp' | 'seat'
  /** durable：生命周期落盘记录（`released` = 已释放的墓碑）。 */
  phase: 'provisioning' | 'active' | 'failed' | 'released'
  /** 派生：当前可用性（不落盘）。`released` 成员不可用（不可唤醒、不可派活）。 */
  status: MemberLifecycleStatus
  /** 收件箱未读数（唤醒决策依据）。 */
  unread: number
  /**
   * 失败原因（仅 `status/phase === 'failed'` 有值）——对齐 dsh `roster.ts:156` 的 diagnostics：
   * 「失败了」之外还要能归因（启动异常 / prompt 未落盘 / …）。
   */
  error?: string
}

/**
 * 发消息结果（对齐 dsh `{ messageId, status: 'accepted' | 'queued' }`，但**只保留诚实的部分**）。
 *
 * dsh 的 `accepted` = 目标会话当场记下了（live steer / 冷恢复确认）；daluo **没有 mid-turn steer**，
 * 发送时目标不可能当场收到，故 status 恒为 `queued`（durable 入队）。
 * `targetRunning` 是**进程内观察**（目标此刻是否在跑），供调用方判断「要不要等/唤醒」——
 * **不是投递凭证**（审计 A3 的教训：不报告未发生的事）。
 */
export interface SendResult {
  id: string
  status: 'queued'
  targetRunning: boolean
}

type Member = { id: string; name: string; description: string; context: 'fresh' | 'fork'; kind: 'temp' | 'seat'; phase: 'provisioning' | 'active' | 'failed' | 'released'; error?: string }
type Task = {
  id: string
  subject: string
  description: string
  status: 'pending' | 'in_progress' | 'completed' | 'deleted'
  ownerName?: string
  blockedBy: string[]
  writeScopes: string[]
  /** 完成后必须能通过的核验命令（决策 13）。 */
  obligations: string[]
  revision: number
}

/** 任务执行回执（投影形态，z.infer 单一来源）。 */
export type TaskResult = TeamTaskResult

/** 任务视图（读时派生 `ready`；`ready` = blockedBy 全 completed，可认领）。 */
export interface TaskView extends Task {
  ready: boolean
}

/** 看板查询（spec/agent-team.md 决策 18）：过滤 + 分页。 */
export interface TaskQuery {
  /** 按状态过滤（墓碑 `deleted` 不在看板内，不可选）。 */
  status?: 'pending' | 'in_progress' | 'completed'
  /** 按认领者过滤（未认领的任务 ownerName 为 undefined，不会被此过滤命中）。 */
  ownerName?: string
  /** 按就绪度过滤：true = 前置全完成（可认领）。 */
  ready?: boolean
  /** 每页条数（缺省 {@link TASK_QUERY_DEFAULT_LIMIT}）。 */
  limit?: number
  /** 跳过条数（分页游标）。 */
  offset?: number
}

export interface TaskQueryResult {
  tasks: TaskView[]
  /** 过滤后的总数（用于分页与「还有 N 条」提示）。 */
  total: number
  hasMore: boolean
}

/** 看板查询缺省页大小（防整表灌爆模型 context；dsh 同有 limit）。 */
export const TASK_QUERY_DEFAULT_LIMIT = 50

/**
 * 写作用域重叠告警（spec/agent-team.md 决策 16，对齐 dsh `task-board.ts:271-296`）。
 * **advisory 不阻塞**——声明了重叠仍可建任务；告警是给 Lead 的「这两个成员会撞车」提示。
 */
export interface WriteScopeWarning {
  taskId: string
  otherTaskId: string
  /** 重叠的两个作用域（`a` 属 `taskId`，`b` 属 `otherTaskId`）。 */
  a: string
  b: string
}

/**
 * `wait_agent` 的等待结果（spec/agent-team.md 决策 17）。
 *
 * `running` = **超时**时成员仍在跑（不是失败——活还在干，Lead 可再等或去干别的）；
 * `idle` = 未在跑过任何后台活（无待收产出）；`waited` = 是否真阻塞过（终态结果立即返回为 false）。
 */
export interface MemberWaitOutcome {
  name: string
  status: 'completed' | 'failed' | 'running' | 'idle' | 'interrupted'
  reply?: string
  waited: boolean
  timedOut?: boolean
}

/** 与超时赛跑：`'timeout'` 表示超时（定时器总是被清理，不吊住事件循环）。 */
async function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), Math.max(0, timeoutMs))
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 分配式 Omit：逐个 union 成员 Omit，保留 discriminated union 的收窄（直接 Omit 会退化成宽对象）。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * 待 append 的 team 事件：公共骨架（sessionId/seq/ts）由 append 补齐，**载荷字段受 schema 约束**。
 * 用 Record<string, unknown> 会让 `tsc` 对事件载荷失去校验（字段拼错/漏传要拖到运行时 zod 才拒）。
 */
type TeamEventBody = DistributiveOmit<SessionEvent, 'sessionId' | 'seq' | 'ts'>

/**
 * 义务核验（决策 13）：声明的每条命令，回执证据里是否**跑过且 exitCode=0**。
 *
 * 返回**未满足**的命令列表（空 = 全过）。纯函数便于单测与复用。
 * **不比命令前缀/模糊匹配**——必须逐字相等：宽松匹配会让核验形同虚设。
 */
export function unmetObligations(
  obligations: readonly string[],
  evidence: readonly { command: string; exitCode: number }[],
): string[] {
  return obligations.filter((cmd) => !evidence.some((e) => e.command.trim() === cmd.trim() && e.exitCode === 0))
}

/**
 * 取一组实体 id 里 `^<prefix>-(\d+)$` 的**最大编号**（无匹配 → 0）。
 *
 * 用途：id 分配（`nextTaskId` / `nextMessageId`）的**单调计数器**——对齐 dsh 投影里
 * `nextTaskNumber` 的推进方式（`projection.ts:272-282`：正则匹配 id 后缀取最大值）。
 *
 * 为什么按「最大值」而不是「数量」：数量是状态的长度，最大值是 id 空间的边界——
 * 日志不自洽（他方写入/跨版本/历史被裁剪）时二者会分叉，而回填旧号段会撞号覆盖。
 * 非本格式的 id（他方注入的）不参与编号，也**不会**被回填：本服务只会分配 `<prefix>-<max+1>`。
 */
function maxIdSuffix(items: readonly { id: string }[], prefix: string): number {
  const pattern = new RegExp(`^${prefix}-(\\d+)$`)
  let max = 0
  for (const item of items) {
    const matched = pattern.exec(item.id)
    if (!matched) continue
    const n = Number(matched[1])
    if (Number.isSafeInteger(n) && n > max) max = n
  }
  return max
}

export class TeamService {
  private readonly log: EventLog
  private readonly config: TeamConfig
  private readonly spawnPeer: TeamServiceOptions['spawnPeer']
  private readonly verifyPromptPersisted: TeamServiceOptions['verifyPromptPersisted']
  /** 落盘（与主会话其它事件共用同一串行器——见 TeamServiceOptions.appendEvent 的说明）。 */
  private readonly appendEvent: TeamServiceOptions['appendEvent']
  /**
   * 正在运行的成员（进程内运行态——**原则①豁免**：进程死即灭、不需冷恢复）。
   * 用途：`send_message` 据此**如实报告**是否投递（而非一律谎报成功）；丢了只让 delivered
   * 判定偏保守（当作不在运行），消息本身仍落日志可被后续运行读到。**不参与 fold/snapshot/compaction**。
   */
  private readonly running = new Set<string>()
  /** 后台成员的结果（进程内运行态——原则①豁免；丢了只影响「查结果」，不影响协作真相）。 */
  private readonly backgroundResults = new Map<string, { status: MemberRunStatus; reply?: string }>()
  /**
   * 后台成员的**在飞执行**（进程内运行态——原则①豁免）：`wait_agent` 据此阻塞到跑完。
   * 跑完不删（promise 已 resolve，重复 await 立即返回）——成员数有 `maxMembers` 上界。
   */
  private readonly backgroundRuns = new Map<string, Promise<void>>()
  /**
   * 在飞成员执行的 **AbortController**（进程内运行态——原则①豁免）：`interrupt_agent` 据此中断。
   * 进程死即灭；每次执行登记、结束即删。丢了只是「本次中断失效」，不影响协作真相。
   */
  private readonly memberAborts = new Map<string, AbortController>()
  /**
   * 写操作串行链——**所有变更走它**，使「读当前 → 校验 → append」成为**原子段**。
   * 为什么必须：此前每个变更各自 check-then-act（读 fold 态 → 判断 → append），而
   * `tool-dispatch` 用 `Promise.all` **并行**执行同批工具调用 ⇒ 两个并发变更读到**同一份旧状态**：
   * 建任务撞 id 静默丢数据、CAS 同 revision **双成功**、maxTasks/maxMembers 被突破、
   * `set_dependencies` 互指**造环后永久死锁**、同名并发 spawn 写坏 peer 文件
   * （审计探针 B1–B5 逐条实测复现，`r2-audit.md`）。对齐 dsh `TeamJournal.transact`
   * （每 rootId 单一串行事务）——daluo 此前只串行了 `append`（seq 不撞），而**校验仍在串行段外**，
   * 故 CAS 是假的。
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
    this.config = {
      maxMembers: positiveLimit('maxMembers', opts.maxMembers ?? TEAM_DEFAULTS.maxMembers),
      councilSeats: positiveLimit('councilSeats', opts.councilSeats ?? TEAM_DEFAULTS.councilSeats),
      maxTasks: positiveLimit('maxTasks', opts.maxTasks ?? TEAM_DEFAULTS.maxTasks),
      maxPendingMessagesPerMember: positiveLimit(
        'maxPendingMessagesPerMember',
        opts.maxPendingMessagesPerMember ?? TEAM_DEFAULTS.maxPendingMessagesPerMember,
      ),
      memberBudget: validateBudget(opts.memberBudget ?? TEAM_DEFAULTS.memberBudget),
    }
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

  /**
   * **活跃**花名册（不含 released 墓碑）——`list_agents` 与**额度计数**都用它。
   *
   * 墓碑仍留在日志（`log.state.team.members`，可审计），但不再占名额、不再可派活。
   * 这是「临时 team 用完散伙」的核心：查 10 轮 bug，每轮 3 人散伙 → 额度始终 3，不累积。
   */
  getRoster(): readonly Member[] {
    return this.log.state.team.members.filter((m) => m.phase !== 'released')
  }

  /** 成员运行预算（装配方给成员 run 传——spec/budget.md；防成员跑飞）。 */
  get memberBudget(): RunBudget {
    return this.config.memberBudget
  }

  /** 全部成员记录（**含 released 墓碑**）——审计/回放用。 */
  getAllMembers(): readonly Member[] {
    return this.log.state.team.members
  }

  /**
   * 按名取**当前活跃**成员记录（同名可能有历史 released 墓碑 → 取非 released 的那条）。
   * 这是「名字 → 身份 id」的解析点（决策 20）：名字是标签，id 才是身份。
   */
  private currentMemberByName(name: string): Member | undefined {
    return this.log.state.team.members.find((m) => m.name === name && m.phase !== 'released')
  }

  /** 名字 → 身份 id（Lead → `LEAD_ID`；未知 → undefined）。 */
  private memberIdOf(name: string): string | undefined {
    if (name === LEAD_NAME) return LEAD_ID
    return this.currentMemberByName(name)?.id
  }

  /** 下一个成员身份 id（`mem-<n>`，**单调不回收**——与 task/message id 同策，防身份复用）。 */
  private nextMemberId(): string {
    return `mem-${maxIdSuffix(this.log.state.team.members, 'mem') + 1}`
  }

  /**
   * 派生成员视图（durable phase + 运行时 status + 未读数）。
   * 对齐 dsh `roster.ts:145-157` 的派生规则：failed→failed、provisioning→provisioning、
   * 其余取运行时状态（无运行 → idle）。
   */
  getMemberView(name: string): MemberView | undefined {
    // 优先**当前活跃**记录（同名可能既有历史墓碑又有活跃成员）；没有活跃的才回落到最近的墓碑
    const all = this.log.state.team.members.filter((x) => x.name === name)
    const m = all.find((x) => x.phase !== 'released') ?? all[all.length - 1]
    if (!m) return undefined
    return {
      name: m.name,
      id: m.id,
      description: m.description,
      context: m.context,
      kind: m.kind,
      phase: m.phase,
      status: this.deriveStatus(name, m.phase),
      unread: this.getInbox(name).length,
      ...(m.error !== undefined ? { error: m.error } : {}),
    }
  }

  /**
   * 投影期违规（fold 层校验拒绝应用的事件，审计 A4）。
   *
   * **为什么不静默**：协作态可能因此不完整（漏了任务/成员）——Lead 需要知道
   * 「你看到的状态可能不全」，而不是把残缺态当真。对齐 `onTruncated` 的「不静默丢」原则。
   */
  getProjectionFailures(): readonly string[] {
    return this.log.state.team.failures
  }

  /** 列全部成员视图（`list_agents` 用——Lead 据此知谁忙、谁可唤醒、谁有待读消息）。 */
  /** 列**活跃**成员视图（墓碑不出现在 list_agents——它们已散伙）。 */
  listMemberViews(): readonly MemberView[] {
    return this.getRoster().map((m) => this.getMemberView(m.name)!)
  }

  /** 议会席位配额（`P1-50`）：council 的席位数上限**只认这一个来源**（两处各定一个数必然漂——多出的席位会在 spawn 层被拒，诊断变成「法定人数不足」）。 */
  seatCapacity(): number { return this.config.councilSeats }

  /**
   * phase + 运行态 → status。
   *
   * **运行态优先于 provisioning**：成员正在跑（running）但还没落 active 时，
   * 「在跑」是更具体的事实——`provisioning` 只说明它在启动过程中，而 `running`
   * 回答「现在能不能给它派活」（能收消息）。dsh 的 `status` 也从 live agent 取。
   */
  private deriveStatus(name: string, phase: MemberView['phase']): MemberView['status'] {
    if (phase === 'failed') return 'failed'
    if (phase === 'released') return 'released' // 墓碑：已散伙，不可唤醒
    if (this.running.has(name)) return 'running'
    if (phase === 'provisioning') return 'provisioning'
    return 'idle'
  }

  /** 成员是否存在（Lead 恒存在）。 */
  private isMember(name: string): boolean {
    return (
      name === LEAD_NAME ||
      this.log.state.team.members.some((m) => m.name === name && m.phase !== 'failed' && m.phase !== 'released')
    )
  }

  /**
   * 名字是否已被占用。
   *
   * **含 failed 占位**（对齐 dsh「failed member permanently consumes its name」）——
   * 起失败的成员不该被静默顶替（否则花名册会撒谎）。
   * **不含 released**（散伙即释放名字）——这是与 dsh 的关键差异：dsh 成员皆常驻、名字永久；
   * daluo 的临时成员用完散伙，名字必须能重用（否则「QA 查 10 轮 bug」用 10 轮就再也建不出人）。
   */
  private nameTaken(name: string): boolean {
    return name === LEAD_NAME || this.log.state.team.members.some((m) => m.name === name && m.phase !== 'released')
  }

  /**
   * 创建命名成员。**仅 Lead**（扁平花名册：成员不能再创建成员，对齐 claudecode）。
   * 顺序对齐 dsh：先落 provisioning（占名）→ 起会话 → 成功才 active / 失败落 failed。
   * **返回成员首轮回复**——Lead 借此拿到成员产出（否则派了活却收不到结果）。
   */
  async spawnTeammate(input: SpawnTeammateInput, ctx: { caller?: string; parentToolCallId?: string } = {}): Promise<SpawnOutcome> {
    const context = input.context ?? 'fresh'
    // ── 临界区（串行）：校验 + 占名 + 标记运行 —— 只有这些必须互斥 ──
    // **成员执行本身在段外**（下面的 runMember）：否则两个成员会被串行化，
    // 「同批 spawn 多个成员并行工作」就退化成逐个跑（实测：a:start→a:end→b:start→b:end）。
    const { id: memberId, description } = await this.serialize(async () => {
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
      // 配额按 kind 分流（用户定 A 方案：两套互不挤占）
      // 额度按**活跃成员**算（released 已散伙、不占名额）；failed 仍占（对齐 dsh）
      const kind = input.kind ?? 'temp'
      const active = this.getRoster()
      if (kind === 'seat') {
        const seats = active.filter((m) => m.kind === 'seat').length
        if (seats >= this.config.councilSeats) {
          throw new TeamError(
            `team: 议会席位数达上限 ${this.config.councilSeats}（独立配额，不占临时成员额度）`,
            'TEAM_SEAT_LIMIT',
          )
        }
      } else if (active.filter((m) => m.kind !== 'seat').length >= this.config.maxMembers) {
        throw new TeamError(
          `team: 临时成员数达上限 ${this.config.maxMembers}（含失败占位，不含已释放）——` +
            `可 dismiss_member 释放不再需要的临时成员`,
          'TEAM_MEMBER_LIMIT',
        )
      }
      // 先占名（provisioning）——失败也永久占名。
      // 同时分配**身份 id**（决策 20）：名字可被 released 释放后重用，id 单调不回收。
      const id = this.nextMemberId()
      const description = input.description ?? ''
      await this.append({
        type: 'team/member',
        teamId: this.teamId,
        member: { id, name: input.name, description, context, kind, phase: 'provisioning' },
      })
      this.running.add(input.name) // 运行标记（进程内豁免）——此后可收消息
      return { id, description }
    })

    // ── 段外：跑成员（可与其他成员并行）──
    if (input.background) {
      // 后台：立即返回（**不阻塞 Lead 的 tool 循环**）。产出经 getMemberResult 取回。
      const controller = this.beginMemberRun(input.name)
      this.trackBackground(
        input.name,
        () => this.runMember(input, description, context, input.kind ?? 'temp', memberId, controller.signal, ctx.parentToolCallId),
        controller.signal,
      )
      return { name: input.name, background: true }
    }
    return this.runMemberWithAbort(input, description, context, input.kind ?? 'temp', memberId, ctx.parentToolCallId)
  }

  /** 登记一次成员执行的 AbortController（`interrupt_agent` 用；进程内运行态，原则①豁免）。 */
  private beginMemberRun(name: string): AbortController {
    const controller = new AbortController()
    this.memberAborts.set(name, controller)
    return controller
  }

  /** 同步跑成员并保证执行结束后注销 AbortController。 */
  private async runMemberWithAbort(
    input: SpawnTeammateInput,
    description: string,
    context: 'fresh' | 'fork',
    kind: 'temp' | 'seat',
    memberId: string,
    parentToolCallId?: string,
  ): Promise<string> {
    const controller = this.beginMemberRun(input.name)
    try {
      return await this.runMember(input, description, context, kind, memberId, controller.signal, parentToolCallId)
    } finally {
      this.memberAborts.delete(input.name)
    }
  }

  /**
   * 后台跑一个成员任务并记录其结果（进程内运行态——原则①豁免）。
   *
   * 复刻 `AsyncAgentRegistry` 的模式（registries 是**进程内**的：进程死即灭、不需冷恢复），
   * 但 key 是**成员名**而非 agentId——成员本就有稳定名字（按名寻址是其设计）。
   * 不复用 `AsyncAgentRegistry` 的原因：它的 key 空间与 `SUBAGENTS_DIR` 绑定（subagent 专属），
   * 混用会让两套生命周期纠缠。
   */
  private trackBackground(name: string, run: () => Promise<string>, signal?: AbortSignal): void {
    this.backgroundResults.set(name, { status: 'running' })
    const promise = (async () => {
      try {
        const reply = await run()
        this.backgroundResults.set(name, { status: 'completed', reply })
      } catch (error) {
        // 中断 ≠ 失败：中断是「本次活被叫停」，成员仍可再唤醒（见 interruptMember）。
        const status = signal?.aborted ? ('interrupted' as const) : ('failed' as const)
        this.backgroundResults.set(name, {
          status,
          reply: error instanceof Error ? error.message : String(error),
        })
      } finally {
        this.memberAborts.delete(name)
      }
    })()
    this.backgroundRuns.set(name, promise)
    void promise
  }

  /** 取后台成员的执行结果（未跑过 → undefined）。进程内运行态，不落日志。 */
  /** 列出所有**后台成员的运行**（`task_list` 的来源之一；进程内运行态，重启即空）。 */
  listBackgroundMembers(): { name: string; status: MemberRunStatus; reply?: string }[] {
    return [...this.backgroundResults.entries()].map(([name, run]) => ({ name, ...run }))
  }

  getMemberResult(name: string): MemberRun | undefined {
    return this.backgroundResults.get(name)
  }

  /**
   * 中断正在跑的成员（spec/agent-team.md 决策 19，对齐 dsh `interrupt` —— **保留 inbox**）。
   *
   * **为什么需要**：成员可能跑飞（真实事故：一个成员连续工作 24 分钟、213 次工具调用）。
   * `wait_agent` 只能超时不阻塞，**拦不住**；需要能主动叫停。
   *
   * 语义：
   * - **仅 Lead**（控制面：spawn / interrupt / reassign 均为 Lead 专属，对齐 spec 决策 3）
   * - 只对**正在跑**的成员有效（未在跑 → `TEAM_MEMBER_NOT_RUNNING`）
   * - **不落 `failed`**：failed 永久占名（对齐 dsh），而中断后成员应可再 `wake_member` 复用
   * - **保留 inbox**：消息与已读游标一律不动——中断的是「当前这次执行」，不是协作状态
   */
  interruptMember(input: { caller: string; name: string }): void {
    if (input.caller !== LEAD_NAME) {
      throw new TeamError('team: 只有 Team Lead 能中断成员', 'TEAM_LEAD_REQUIRED')
    }
    if (!this.getAllMembers().some((m) => m.name === input.name)) {
      throw new TeamError(`team: 未知成员 "${input.name}"`, 'TEAM_UNKNOWN_MEMBER')
    }
    const controller = this.memberAborts.get(input.name)
    if (!controller || !this.running.has(input.name)) {
      throw new TeamError(
        `team: 成员 "${input.name}" 当前未在运行，无需中断`,
        'TEAM_MEMBER_NOT_RUNNING',
      )
    }
    controller.abort()
  }

  /**
   * 等成员**后台执行**跑完（spec/agent-team.md 决策 17，对齐 dsh `TeamActivity` / `wait_agent`）。
   *
   * **为什么需要**：决策 14 让成员可后台跑（不阻塞 Lead），但 Lead 只能轮询 `member_result`
   * ——「派完活只能空等」或「反复轮询」。dsh 用 one-shot waiter 解决，这里对齐。
   *
   * 语义：
   * - 已有终态结果（completed/failed）→ **立即返回**（`waited:false`），不无谓阻塞
   * - 在飞 → 阻塞到跑完或超时（超时返回 `running` + `timedOut`，**不是错误**——活还在干）
   * - 未在跑过任何活 → `idle`（无待收产出）
   *
   * 超时是**工具层**的责任（LLM 不该无限阻塞 tool 循环）；本方法收 ms 参数、不自设缺省。
   */
  async waitForMember(name: string, timeoutMs: number): Promise<MemberWaitOutcome> {
    if (!this.getAllMembers().some((m) => m.name === name)) {
      throw new TeamError(`team: 未知成员 "${name}"`, 'TEAM_UNKNOWN_MEMBER')
    }
    const settled = this.getMemberResult(name)
    if (settled && settled.status !== 'running') {
      return { name, status: settled.status, ...(settled.reply !== undefined ? { reply: settled.reply } : {}), waited: false }
    }
    const promise = this.backgroundRuns.get(name)
    if (!promise) return { name, status: 'idle', waited: false }
    const raced = await raceWithTimeout(promise, timeoutMs)
    if (raced === 'timeout') return { name, status: 'running', waited: true, timedOut: true }
    return this.settledOutcome(name, true)
  }

  /**
   * 等**任一**后台成员跑完（对齐 dsh one-shot waiter）——Lead 派了多个成员时的常用形态。
   * 无在飞成员 → `idle`（不阻塞）。返回最先跑完的那个（其余结果留给后续调用取）。
   */
  async waitForAnyMember(timeoutMs: number): Promise<MemberWaitOutcome> {
    const pending = [...this.backgroundRuns.entries()].filter(
      ([name]) => this.getMemberResult(name)?.status === 'running',
    )
    if (pending.length === 0) return { name: '', status: 'idle', waited: false }
    const first = Promise.race(pending.map(async ([name, p]) => { await p; return name }))
    const raced = await raceWithTimeout(first, timeoutMs)
    if (raced === 'timeout') return { name: '', status: 'running', waited: true, timedOut: true }
    return this.settledOutcome(raced, true)
  }

  /** 从已落定的后台结果构 outcome（`waited` 由调用方给：真等过 / 立即返回）。 */
  private settledOutcome(name: string, waited: boolean): MemberWaitOutcome {
    const r = this.getMemberResult(name)
    if (!r) return { name, status: 'idle', waited }
    return { name, status: r.status, ...(r.reply !== undefined ? { reply: r.reply } : {}), waited }
  }

  /** 跑一次成员会话（段外，可并行）；成功落 active / 失败落 failed（**中断不落 failed**）。 */
  private async runMember(
    input: SpawnTeammateInput,
    description: string,
    context: 'fresh' | 'fork',
    kind: 'temp' | 'seat',
    memberId: string,
    signal?: AbortSignal,
    /** **哪一次调用派的**（S-06；`spec/permission-provenance.md` 决策 3）——透传进 `spawnPeer`。 */
    parentToolCallId?: string,
  ): Promise<string> {
    try {
      // 显式按位传参——**不能**用「条件展开数组」拼参数：模型缺省时会少一位，
      // 让 signal 落到 model 位（中断信号静默丢失）。
      const reply = await this.spawnPeer(input.name, input.prompt, context, input.model, signal, kind, parentToolCallId)
      // 落 active 前的门禁（对齐 dsh checkpointInitialPrompt）：确认初始 prompt 真已落进
      // 成员会话，否则宁可判 failed——不谎报「成员可用」。
      if (this.verifyPromptPersisted && !(await this.verifyPromptPersisted(input.name, input.prompt, kind))) {
        throw new Error('初始 prompt 未落进成员会话（磁盘读不回）')
      }
      await this.serialize(() =>
        this.append({ type: 'team/member', teamId: this.teamId, member: { id: memberId, name: input.name, description, context, kind, phase: 'active' } }),
      )
      return reply
    } catch (error) {
      // 被中断 → **不落 failed**（failed 永久占名、不可唤醒；中断后成员应仍可用）。
      // 中断的是「当前这次执行」，不是成员身份。
      if (signal?.aborted) {
        throw new TeamError(`team: 成员 "${input.name}" 已被中断`, 'TEAM_MEMBER_INTERRUPTED')
      }
      const reason = error instanceof Error ? error.message : String(error)
      await this.serialize(() =>
        this.append({
          type: 'team/member',
          teamId: this.teamId,
          member: { id: memberId, name: input.name, description, context, kind, phase: 'failed', error: reason },
        }),
      )
      throw new TeamError(
        `team: 成员 "${input.name}" 启动失败：${reason}`,
        'TEAM_PROVISIONING_FAILED',
      )
    } finally {
      this.running.delete(input.name) // 跑完即不在运行（消息将滞留，如实告知）
    }
  }

  /**
   * 唤醒成员：用其**已有会话**续跑（上下文保留），可携带新指令。
   *
   * 这是「常驻成员」的核心缺口（审计 A1）：此前 spawn 是一次性的——成员跑完后再无路径
   * 让它接新活。唤醒复用同一 peer 会话文件（按成员名寻址），故历史上下文保留。
   *
   * **自动带上未读消息**：唤醒前把该成员收件箱里的未读消息并入 prompt，
   * 否则消息会「永远滞留」（成员跑完才看到，但没人再唤醒它）。
   */
  async wakeMember(input: { name: string; prompt: string; background?: boolean }, ctx: { parentToolCallId?: string } = {}): Promise<SpawnOutcome> {
    // ── 临界区（串行）：校验 + 标记运行 + 消费未读 —— 短、互斥 ──
    // 与 spawnTeammate 同构：**执行放段外**，否则后台分支仍会被串行段阻塞（Lead 照样等）。
    const { context, prompt, kind, id: memberId, description } = await this.serialize(async () => {
      // 按名找**当前活跃**记录（同名可能有历史 released 墓碑；身份 id 随之带回）
      const m = this.currentMemberByName(input.name)
      if (!m) {
        // 没有活跃记录：要么从未存在，要么已 released（散伙是终态）——后者给更准确的错因
        const tombstone = this.log.state.team.members.find((x) => x.name === input.name)
        if (tombstone) {
          throw new TeamError(`team: 成员 "${input.name}" 已释放（散伙），不可唤醒`, 'TEAM_MEMBER_NOT_WAKEABLE')
        }
        throw new TeamError(`team: 未知成员 "${input.name}"`, 'TEAM_UNKNOWN_MEMBER')
      }
      if (m.phase === 'failed' || m.phase === 'released') {
        // failed：启动失败过（名字仍占，不可唤醒）；released：已散伙（终态墓碑）
        const why = m.phase === 'failed' ? '启动失败过' : '已释放（散伙）'
        throw new TeamError(
          `team: 成员 "${input.name}" ${why}，不可唤醒`,
          'TEAM_MEMBER_NOT_WAKEABLE',
        )
      }
      if (this.running.has(input.name)) {
        throw new TeamError(
          `team: 成员 "${input.name}" 正在运行，不可重复唤醒（用 send_message 投递消息）`,
          'TEAM_MEMBER_RUNNING',
        )
      }
      this.running.add(input.name) // 段内标记，防并发重复唤醒
      // 未读消息并入 prompt（不丢协作上下文）——必须在推进游标**之前**取快照
      const unread = this.getInbox(input.name)
      if (unread.length > 0) await this.markInboxDeliveredInner(input.name) // 已并入 → 记为已投递（目标已收到）
      return {
        context: m.context,
        kind: m.kind,
        id: m.id, // 唤醒**复用同一身份**（同一 peer 会话）——不是新建成员
        description: m.description,
        prompt:
          unread.length > 0
            ? `${input.prompt}\n\n（以下是发给你但尚未处理的消息）\n${unread.map((x) => `- 来自 ${x.senderName}：${x.content}`).join('\n')}`
            : input.prompt,
      }
    })

    // ── 段外：执行（可并行 / 可后台）——临界区已释放，后台分支不再阻塞调用方 ──
    if (input.background) {
      const controller = this.beginMemberRun(input.name)
      this.trackBackground(
        input.name,
        () => this.runMember({ name: input.name, prompt }, description, context, kind, memberId, controller.signal, ctx.parentToolCallId),
        controller.signal,
      )
      return { name: input.name, background: true }
    }
    return this.runMemberWithAbort({ name: input.name, prompt }, description, context, kind, memberId, ctx.parentToolCallId)
  }

  /**
   * 释放成员（**临时 team 用完就散**）：落 `released` 墓碑——名字与额度随之释放。
   *
   * 与任务的 `deleted` 墓碑同构：**记录仍在日志**（append-only 可审计谁何时干过什么），
   * 只是从活跃花名册移除。释放后同名可重新 spawn（临时工轮换）。
   *
   * **议会席位不调用它**——席位是大罗编制、常驻（重复召集走 `wakeMember` 复用）。
   */
  dismissMember(input: { caller: string; name: string }): Promise<void> {
    return this.serialize(() => this.dismissMemberInner(input))
  }

  private async dismissMemberInner(input: { caller: string; name: string }): Promise<void> {
    if (input.caller !== LEAD_NAME) {
      throw new TeamError('team: 只有 Team Lead 能释放成员', 'TEAM_LEAD_REQUIRED')
    }
    const m = this.currentMemberByName(input.name)
    if (m === undefined) {
      throw new TeamError(`team: 未知成员 "${input.name}"（或已释放）`, 'TEAM_UNKNOWN_MEMBER')
    }
    if (this.running.has(input.name)) {
      throw new TeamError(`team: 成员 "${input.name}" 正在运行，不可释放`, 'TEAM_MEMBER_RUNNING')
    }
    // 落墓碑须带**该身份 id**：同名可能有历史墓碑，不带 id 会释放错人（决策 20）。
    await this.append({
      type: 'team/member',
      teamId: this.teamId,
      member: { id: m.id, name: m.name, description: m.description, context: m.context, kind: m.kind, phase: 'released' },
    })
  }

  // ── mailbox ─────────────────────────────────────────────

  getMessages(): readonly TeamMessage[] {
    return this.log.state.team.messages
  }

  /**
   * 下一条消息 id：**已有 id 里的最大编号 + 1**（单调递增、不回收）。
   *
   * 为什么不是 `messages.length + 1`（审计 M3）：长度是「状态里有多少条」，**不等于
   * id 空间**——日志一旦不自洽（他方写入、跨版本日志、未来墓碑/历史被裁剪），长度就会
   * 回到旧值 → 回填旧号段。msg id 是**收件箱去重与已读游标的依据**，撞号的后果尤其重：
   * fold 判「id 重复」**直接拒事件**（消息永久丢），而服务仍照常回报「已送出」——谎报。
   *
   * 对齐 dsh `nextTaskNumber`（`projection.ts:272-282`）：正则 `^msg-(\d+)$` 取最大值推进，
   * 非本格式的 id（他方注入的）不参与编号，也不会被回填（连续段恒为 msg-<n>）。
   *
   * 原子性：调用点都在 `serialize` 段内 → 「读最大值 → 分配」是原子的（并发不撞）。
   */
  private nextMessageId(): string {
    return `msg-${maxIdSuffix(this.log.state.team.messages, 'msg') + 1}`
  }

  /**
   * 收件箱（**待收 = 已入队 − 已投递**，对齐 dsh `mailbox.ts:92`）。
   *
   * 补 mailbox 的读取侧——此前只有写侧，模型面上没有任何工具能读消息，对等 mailbox 退化成广播。
   * 不含该成员自己发出的（那是「已发送」）；按**身份 id** 过滤（决策 20，防同名串味）。
   */
  getInbox(name: string): readonly TeamMessage[] {
    const id = this.memberIdOf(name)
    if (id === undefined) return [] // 未知/已散伙 → 无收件箱（不按名字兜底：那正是「同名串味」的来源）
    return this.pendingFor(id)
  }

  /** 按**身份 id** 取发给它、且**尚未投递确认**的消息（决策 20/27）。 */
  private pendingFor(id: string): readonly TeamMessage[] {
    const { messages, delivered } = this.log.state.team
    return messages.filter((m) => m.targetId === id && !delivered.has(m.id))
  }

  /**
   * 记录这些消息**已被目标消费**（写 `team/message/delivered`，逐条）。
   *
   * 语义对齐 dsh：**delivered ⟺ 目标已收到**，而非「发送方以为发出去了」。dsh 的触发点是
   * live steer / 冷恢复读回；daluo 没有 mid-turn steer，故触发点是目标**真正读它**时
   * （`read_messages` 或唤醒时并入 prompt）——比「按游标推进前缀」更精确（部分消费/乱序都不失真）。
   */
  markInboxDelivered(name: string): Promise<void> {
    return this.serialize(() => this.markInboxDeliveredInner(name))
  }

  private async markInboxDeliveredInner(name: string): Promise<void> {
    const id = this.memberIdOf(name)
    if (id === undefined) return
    for (const message of this.pendingFor(id)) {
      await this.append({ type: 'team/message/delivered', teamId: this.teamId, messageId: message.id, targetId: id })
    }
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
    const targetId = this.memberIdOf(input.target)!
    // 待收上限（对齐 dsh `mailbox.ts:123-129` 的 maxPendingMessagesPerMember / TEAM_MAILBOX_FULL）：
    // 目标长期不读而发送方狂发，会把它的收件箱堆成 context 炸弹——在写入侧就挡住。
    const pending = this.pendingFor(targetId).length
    if (pending >= this.config.maxPendingMessagesPerMember) {
      throw new TeamError(
        `team: 成员 "${input.target}" 待收消息已达上限 ${this.config.maxPendingMessagesPerMember}（TEAM_MAILBOX_FULL）`,
        'TEAM_MAILBOX_FULL',
      )
    }
    const id = this.nextMessageId()
    // **入队**（durable，先于任何投递尝试）：消息是协作真相，投递失败也不能丢。
    // 身份 id 一起落（决策 20）：名字可重用，寻址/审计以 id 为准；名字仅作展示标签。
    await this.append({
      type: 'team/message/queued',
      teamId: this.teamId,
      message: {
        id,
        senderId: this.memberIdOf(input.caller)!,
        senderName: input.caller,
        targetId,
        targetName: input.target,
        content: input.content,
      },
    })
    // 投递状态：daluo **没有 live steer**，故发表面恒为 `queued`（durable 入队，等目标读）——
    // 不谎报 `accepted`（那在 dsh 里意味着目标已收到）。`targetRunning` 只是**进程内观察**，
    // 供调用方判断「要不要等/唤醒」，不是投递凭证（审计 A3 的教训：不报告未发生的事）。
    return { id, status: 'queued', targetRunning: this.running.has(input.target) }
  }

  // ── task board ──────────────────────────────────────────

  /** 看板（不含 deleted 墓碑）。 */
  getTaskBoard(): readonly Task[] {
    return this.log.state.team.tasks.filter((t) => t.status !== 'deleted')
  }

  /** 某任务的**最近一条回执**（append-only 流水的末条；无 → undefined）。 */
  latestTaskResult(taskId: string): TaskResult | undefined {
    const all = this.log.state.team.results.filter((r) => r.taskId === taskId)
    return all[all.length - 1]
  }

  /** 全部回执（按 appends 序）——reconvene/审计用。 */
  taskResults(): readonly TaskResult[] {
    return this.log.state.team.results
  }

  /**
   * 交**执行回执**（决策 13）：一次执行尝试的产出报告（结论 + 证据 + 度量）。
   *
   * 授权：任务的 owner 或 Lead；任务须 `in_progress`（对在做的事交回执）。
   * `status` 三态含 `interrupted`（≈ claudecode 的 killed）——**reconvene 只认 failed**。
   * 回执**先落日志**再随 fold 投影，`complete` 时据此核验（无回执不可完成）。
   */
  reportTaskResult(input: {
    caller: string
    taskId: string
    status: 'completed' | 'failed' | 'interrupted'
    summary: string
    evidence?: readonly { command: string; exitCode: number; output?: string }[]
    metrics?: { toolUses: number; durationMs: number; tokens?: number }
    error?: string
  }): Promise<void> {
    return this.serialize(() => this.reportTaskResultInner(input))
  }

  private async reportTaskResultInner(input: {
    caller: string
    taskId: string
    status: 'completed' | 'failed' | 'interrupted'
    summary: string
    evidence?: readonly { command: string; exitCode: number; output?: string }[]
    metrics?: { toolUses: number; durationMs: number; tokens?: number }
    error?: string
  }): Promise<void> {
    const current = this.findTask(input.taskId)
    const isLead = input.caller === LEAD_NAME
    if (!isLead && current.ownerName !== input.caller) {
      throw new TeamError('team: 需要任务 owner 或 Team Lead', 'TEAM_TASK_UNAUTHORIZED')
    }
    if (current.status !== 'in_progress') {
      throw new TeamError(
        `team: 任务 "${current.id}" 非 in_progress（${current.status}），不可交回执（须先 claim）`,
        'TEAM_TASK_INVALID_TRANSITION',
      )
    }
    // 身份 id 落回执（决策 20：名字可重用，审计以 id 为准）
    const by = input.caller === LEAD_NAME ? LEAD_ID : (this.currentMemberByName(input.caller)?.id ?? input.caller)
    await this.append({
      type: 'team/task/result',
      teamId: this.teamId,
      result: {
        taskId: current.id,
        status: input.status,
        summary: input.summary,
        evidence: [...(input.evidence ?? [])],
        ...(input.metrics ? { metrics: input.metrics } : {}),
        ...(input.error !== undefined ? { error: input.error } : {}),
        by,
      },
    })
  }

  /**
   * 过滤 + 分页查询看板（spec/agent-team.md 决策 18，对齐 dsh `team_task_list` 的
   * status/owner/ready 过滤 + cursor/limit）。
   *
   * **为什么需要**：`maxTasks` 缺省 256——整表渲染会灌爆模型 context，且 Lead 常只关心
   * 「谁还没干完」「哪些已就绪可认领」。过滤在 service（单一真相），工具只传参。
   *
   * `ready` 是**读时派生**（blockedBy 全 completed），不是落盘字段——与 `MemberView.status` 同理。
   */
  queryTaskBoard(query: TaskQuery = {}): TaskQueryResult {
    const all = this.getTaskBoard()
    let filtered = all
    if (query.status !== undefined) filtered = filtered.filter((t) => t.status === query.status)
    if (query.ownerName !== undefined) filtered = filtered.filter((t) => t.ownerName === query.ownerName)
    if (query.ready !== undefined) filtered = filtered.filter((t) => this.taskReady(t) === query.ready)
    const offset = Math.max(0, query.offset ?? 0)
    const limit = query.limit ?? TASK_QUERY_DEFAULT_LIMIT
    const tasks = filtered.slice(offset, offset + limit).map((t) => ({ ...t, ready: this.taskReady(t) }))
    return {
      tasks,
      /** 过滤后的总数（不含 deleted）——用于「还有 N 条」提示与分页判断。 */
      total: filtered.length,
      hasMore: offset + limit < filtered.length,
    }
  }

  /**
   * 下一个任务 id：**已有 id 里的最大编号 + 1**——**含 deleted 墓碑**（墓碑也占过 id）。
   *
   * 为什么不是 `tasks.length + 1`（审计 P10）：长度是「状态里有多少条」，**不等于 id 空间**。
   * 长度派生在日志不自洽时会**回填旧号段**（他方写入/跨版本日志/未来墓碑被裁剪）：
   * 与已存在的同号任务相撞时 fold 按同 id 覆盖 → **静默丢数据**；更糟的是旧号可能仍挂在
   * 别的任务的 `blockedBy` 里（历史引用），新任务会顶掉那条引用的指向。
   * 对齐 dsh `nextTaskNumber`（`projection.ts:272-282`）：单调递增、不回收——dsh 在
   * id 空间耗尽时报 limit 而非复用，这里同样 fail loud 而不是绕回去用旧号。
   *
   * 原子性：调用点都在 `serialize` 段内（`createTaskInner`）→「读最大值 → 分配」是原子的。
   */
  private nextTaskId(): string {
    const max = maxIdSuffix(this.log.state.team.tasks, 'task')
    if (max >= Number.MAX_SAFE_INTEGER) {
      throw new TeamError('team: 任务 id 空间耗尽（id 不回收复用）', 'TEAM_TASK_LIMIT')
    }
    return `task-${max + 1}`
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
  createTask(input: { caller: string; subject: string; description?: string; blockedBy?: readonly string[]; writeScopes?: readonly string[]; obligations?: readonly string[] }): Promise<Task> {
    return this.serialize(() => this.createTaskInner(input))
  }

  private async createTaskInner(input: { caller: string; subject: string; description?: string; blockedBy?: readonly string[]; writeScopes?: readonly string[]; obligations?: readonly string[] }): Promise<Task> {
    if (!this.isMember(input.caller)) throw new TeamError(`team: 未知成员 "${input.caller}"`, 'TEAM_UNKNOWN_MEMBER')
    const active = this.getTaskBoard()
    if (active.length >= this.config.maxTasks) {
      throw new TeamError(`team: 任务数达上限 ${this.config.maxTasks}`, 'TEAM_TASK_LIMIT')
    }
    const blockedBy = [...(input.blockedBy ?? [])]
    this.assertNoDuplicateBlockers(blockedBy)
    for (const id of blockedBy) {
      if (!this.log.state.team.tasks.some((t) => t.id === id && t.status !== 'deleted')) {
        throw new TeamError(`team: blockedBy 引用未知任务 "${id}"`, 'TEAM_TASK_UNKNOWN_BLOCKER')
      }
    }
    const writeScopes = this.normalizeScopesOrThrow(input.writeScopes ?? [])
    const obligations = this.normalizeObligations(input.obligations ?? [])
    const id = this.nextTaskId()
    const task: Task = { id, subject: input.subject, description: input.description ?? '', status: 'pending', blockedBy, writeScopes, obligations, revision: 1 }
    this.assertNoCycle(task)
    await this.append({ type: 'team/task', teamId: this.teamId, task })
    return task
  }

  /**
   * 归一化写作用域；**有任何非法项即 fail loud**（不静默丢弃）。
   *
   * 为什么拒而不是忽略：作用域写错（绝对路径/逃逸段）却静默变成空，等于「重叠告警」
   * 静默失效——成员并行改同一片文件，Lead 以为声明过就安全。宁可报错让它改对。
   */
  private normalizeScopesOrThrow(raw: readonly string[]): string[] {
    const { scopes, invalid } = normalizeWriteScopes(raw)
    if (invalid.length > 0) {
      throw new TeamError(
        `team: 写作用域非法（须为规范化相对路径：无反斜杠/无前导斜杠/无 . 或 .. 段）：${invalid.map((s) => `"${s}"`).join('、')}`,
        'TEAM_INVALID_WRITE_SCOPE',
      )
    }
    return scopes
  }

  /**
   * 义务命令规范化（决策 13）：trim + 去空 + 去重。
   *
   * 不做「像不像命令」的语法校验——命令的合法性由**证据**说话（跑没跑过、exitCode 多少），
   * 这里只管去噪，避免同一条命令写两遍让核验重复。
   */
  private normalizeObligations(raw: readonly string[]): string[] {
    const out: string[] = []
    for (const item of raw) {
      const cmd = item.trim()
      if (cmd === '' || out.includes(cmd)) continue
      out.push(cmd)
    }
    return out
  }

  /**
   * 写作用域重叠告警（对齐 dsh `task-board.ts:271-296`）：在**活跃**任务（pending/in_progress）
   * 两两之间按路径段前缀找重叠。已完成/已删除的任务不再改文件，不参与比对。
   *
   * 纯派生、无副作用——Lead 与成员都能查；**不阻塞任何操作**（advisory）。
   */
  writeScopeWarnings(): readonly WriteScopeWarning[] {
    const active = this.getTaskBoard().filter((t) => t.status === 'pending' || t.status === 'in_progress')
    const out: WriteScopeWarning[] = []
    for (let i = 0; i < active.length; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        const a = active[i]!
        const b = active[j]!
        // 对齐 dsh `task-board.ts:279`：只与**在办**（in_progress）任务比——「两条都没开工」
        // 只是排期重叠，还没到会互相覆盖的时候；喊早了会让告警贬值。
        if (a.status !== 'in_progress' && b.status !== 'in_progress') continue
        for (const sa of a.writeScopes) {
          for (const sb of b.writeScopes) {
            if (scopesOverlap(sa, sb)) out.push({ taskId: a.id, otherTaskId: b.id, a: sa, b: sb })
          }
        }
      }
    }
    return out
  }

  /**
   * 重复 blocker 拒（对齐 dsh `task-graph.ts:40-42`；错误码对齐 `task-board.ts:25-29`
   * 的 `duplicate → TEAM_INVALID_ARGUMENT`）。
   *
   * 为什么要有：重复依赖不影响环检测（Kahn 入度会重复计数但仍收敛），却让 `blockedBy`
   * 失去「集合」语义——同一前置写两遍是**建模错误**，早点报出来比静默接受好。
   */
  private assertNoDuplicateBlockers(ids: readonly string[]): void {
    const seen = new Set<string>()
    for (const id of ids) {
      if (seen.has(id)) throw new TeamError(`team: blockedBy 重复引用 "${id}"`, 'TEAM_INVALID_ARGUMENT')
      seen.add(id)
    }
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
   * 授权：claim 任意成员（须 ready）；其余动作仅 owner 或 Lead（reassign 仅 Lead）——
   * 对齐 dsh `task-board.ts:126-192` 的授权三元组。
   *
   * 动作集 = dsh 的 8 个（`types.ts:180-189`）：claim / release / edit / set_dependencies /
   * complete / reopen / reassign / delete。
   */
  updateTask(input: {
    caller: string
    taskId: string
    action: 'claim' | 'release' | 'edit' | 'set_dependencies' | 'complete' | 'reopen' | 'reassign' | 'delete'
    expectedRevision: number
    ownerName?: string
    blockedBy?: readonly string[]
    writeScopes?: readonly string[]
    /** edit 用：改核验义务命令（决策 13）。 */
    obligations?: readonly string[]
    /** edit 用：改标题（dsh `subject`）。 */
    subject?: string
    /** edit 用：改完整细节（dsh `description`）。 */
    description?: string
  }): Promise<void> {
    return this.serialize(() => this.updateTaskInner(input))
  }

  private async updateTaskInner(input: {
    caller: string
    taskId: string
    action: 'claim' | 'release' | 'edit' | 'set_dependencies' | 'complete' | 'reopen' | 'reassign' | 'delete'
    expectedRevision: number
    ownerName?: string
    blockedBy?: readonly string[]
    writeScopes?: readonly string[]
    obligations?: readonly string[]
    subject?: string
    description?: string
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
        // 已交付的活不可再改派（审计 T10 的反面：防改派已完成任务）
        if (current.status === 'completed') {
          throw new TeamError(
            `team: 任务 "${current.id}" 已完成，不可再改派（如需返工请新建任务）`,
            'TEAM_TASK_INVALID_TRANSITION',
          )
        }
        // 指派给空 = **解除指派**并回到 pending（可被重新认领）——对齐 dsh `task-board.ts:176-191`
        if (!input.ownerName) {
          next.ownerName = undefined
          next.status = 'pending'
          break
        }
        if (!this.isMember(input.ownerName)) {
          throw new TeamError(`team: reassign 目标未知 "${input.ownerName}"`, 'TEAM_UNKNOWN_MEMBER')
        }
        // 指派前置：被阻塞的任务不可开工（对齐 dsh `task-board.ts:188`）——reassign 即
        // 置 in_progress（指派即开工），把干不了的活派出去等于制造假开工。
        if (!this.taskReady(current)) {
          throw new TeamError(`team: 任务 "${current.id}" 被未完成的前置任务阻塞，不可指派开工`, 'TEAM_TASK_BLOCKED')
        }
        next.ownerName = input.ownerName
        // 指派即开工（审计 T10：此前只改 owner 不动 status）——对齐 dsh `task-board.ts:190`
        next.status = 'in_progress'
        break
      }
      case 'release': {
        // 对齐 dsh `task-board.ts:142-146`：owner 或 Lead 可把**在办**任务退回池子（自解锁）。
        // 这在 daluo 是新增能力——此前只有 Lead 专属的 reassign 能解除指派，owner 自己退不了。
        if (!isLead && !isOwner) {
          throw new TeamError('team: 需要任务 owner 或 Team Lead', 'TEAM_TASK_UNAUTHORIZED')
        }
        if (current.status !== 'in_progress') {
          throw new TeamError(
            `team: 任务 "${current.id}" 非 in_progress（${current.status}），不可退回（只有在办任务能 release）`,
            'TEAM_TASK_INVALID_TRANSITION',
          )
        }
        next.status = 'pending'
        next.ownerName = undefined
        break
      }
      case 'reopen': {
        // 对齐 dsh `task-board.ts:171-175`：owner 或 Lead 可把**已完成**任务打回待办（返工）。
        if (!isLead && !isOwner) {
          throw new TeamError('team: 需要任务 owner 或 Team Lead', 'TEAM_TASK_UNAUTHORIZED')
        }
        if (current.status !== 'completed') {
          throw new TeamError(
            `team: 任务 "${current.id}" 非 completed（${current.status}），不可重开（只有已完成任务能 reopen）`,
            'TEAM_TASK_INVALID_TRANSITION',
          )
        }
        next.status = 'pending'
        next.ownerName = undefined
        break
      }
      case 'edit': {
        // 对齐 dsh `task-board.ts:147-160`：owner 或 Lead 就地改文本/作用域。
        // dsh 的编辑面是 subject/description/writeScopes；daluo 暂无 description 字段，
        // 故编辑面 = subject + writeScopes（新增字段后并入这里，不另开动作）。
        if (!isLead && !isOwner) {
          throw new TeamError('team: 需要任务 owner 或 Team Lead', 'TEAM_TASK_UNAUTHORIZED')
        }
        if (
          input.subject === undefined &&
          input.description === undefined &&
          input.writeScopes === undefined &&
          input.obligations === undefined
        ) {
          throw new TeamError('team: edit 至少要给 subject / description / writeScopes / obligations 之一', 'TEAM_INVALID_ARGUMENT')
        }
        if (input.subject !== undefined) next.subject = input.subject
        if (input.description !== undefined) next.description = input.description
        if (input.obligations !== undefined) next.obligations = this.normalizeObligations(input.obligations)
        if (input.writeScopes !== undefined) next.writeScopes = this.normalizeScopesOrThrow(input.writeScopes)
        break
      }
      case 'set_dependencies': {
        if (!isLead && !isOwner) {
          throw new TeamError('team: 需要任务 owner 或 Team Lead', 'TEAM_TASK_UNAUTHORIZED')
        }
        const deps = [...(input.blockedBy ?? [])]
        this.assertNoDuplicateBlockers(deps)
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
        // 状态前置（审计 T12）：pending 无主任务不可直接完成——须先 claim 认领。
        // 否则「谁做的」无从追溯（completed 但无 owner 的任务是记账漏洞）。
        if (current.status !== 'in_progress') {
          throw new TeamError(
            `team: 任务 "${current.id}" 非 in_progress（${current.status}），不可完成（须先 claim）`,
            'TEAM_TASK_INVALID_TRANSITION',
          )
        }
        // ── 完成门（决策 13）：先交回执，再核验义务 ──
        // 1) 必须有**成功回执**（`task_report status='completed'`）——否则「完成了」只是一句话，
        //    没有结论、没有度量、无从复查（回执是完成的意义所在）。
        const latest = this.latestTaskResult(current.id)
        if (latest === undefined || latest.status !== 'completed') {
          throw new TeamError(
            `team: 任务 "${current.id}" 缺少成功回执——先 task_report（status='completed' + summary 结论` +
              `${current.obligations.length > 0 ? ' + 各义务命令的证据' : ''}）再 complete`,
            'TEAM_TASK_RESULT_REQUIRED',
          )
        }
        // 2) 声明的义务必须**在证据里跑过且通过**（exitCode=0）——核验的是**声明 vs 证据**，
        //    不是服务自己去跑命令：跑命令要走 bash 工具的 policy/沙箱，任务板服务不该偷偷执行 shell。
        const unmet = unmetObligations(current.obligations, latest.evidence)
        if (unmet.length > 0) {
          throw new TeamError(
            `team: 任务 "${current.id}" 的义务未通过：${unmet.map((c) => `"${c}"`).join('、')}（须在回执证据里 exitCode=0）`,
            'TEAM_TASK_OBLIGATION_UNMET',
          )
        }
        next.status = 'completed'
        break
      }
    }
    await this.append({ type: 'team/task', teamId: this.teamId, task: next })
  }
}
