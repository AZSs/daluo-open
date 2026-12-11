/**
 * 模块 13「智能体团队 + 后台任务」的服务端读面 + 唯一的写操作（认领）。
 *
 * 三条边界（spec/web-ui.md 模块 13）：
 * 1. **团队读数 = fold 的 team 投影**（`team/member` + `team/task` 事件重放，TeamId = 根会话 id），
 *    不另存一份花名册/任务板快照——原则①。
 * 2. **成员「运行中」只能来自进程内 TeamService 的 running 集合**（spec 决策 11：status 是派生量、
 *    不落盘）。服务端经 `RunInput.onTeamService` 拿到本 run 那只实例；会话没在跑时**如实回落**到
 *    durable `phase`（active → idle），不假装「可能还在跑」。
 * 3. **写只有认领一个动作**（2026-11-04 用户定稿）：CAS 带 `expectedRevision`；会话在跑时拒绝
 *    （409 busy）——两个写者（面板 + 模型工具面）并发改同一张任务板会绕过 CAS 的前提。
 *
 * 为什么认领不复用 `TeamService` 的 spawn 能力：面板是观测面，不派活。构造一只**只写事件、不 spawn**
 * 的服务只为复用同一套校验/CAS/序列化语义——不把「合法迁移」的规则抄第二份到服务端。
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

import {
  EventLog,
  FROM_ASYNC_AGENT,
  FROM_BACKGROUND,
  asyncAgentRegistry,
  backgroundRegistry,
  buildThread,
  makeAnnotator,
  peerLogFileIn,
  scopesOverlap,
  seatLogFileIn,
  statusLabel,
  withEventLogWriteLock,
} from '@daluo/core/internal'
// 团队协作态已拆出 core（第 7 刀，@daluo/team）：服务/类型面从能力包拿；
// 路径约定与 write-scope 仍在 core（磁盘契约 + fold 低层依赖）。
import { LEAD_NAME, TeamError, TeamService, type MemberView, type TaskQueryResult, type TaskView, type WriteScopeWarning } from '@daluo/team'
import { withErrorCode } from './error-codes.ts'
import { resolveSessionFile } from './events.ts'
import type { RouteDef } from './routes.ts'

/** `GET /team` 的查询（过滤在 service/本模块一处算，前端不重写规则——spec 决策 18）。 */
export interface TeamPanelQuery {
  status?: 'pending' | 'in_progress' | 'completed'
  owner?: string
  ready?: boolean
  limit?: number
  offset?: number
}

/** 任务板各状态的**总数**（不受筛选影响——面板 chip 上要印「待认领 5」这种数）。 */
export interface TeamTaskCounts {
  pending: number
  in_progress: number
  completed: number
}

export interface TeamPanel {
  /** TeamId = 根会话 id（隐式团队，无创建事件）。 */
  teamId: string
  /** 活跃花名册视图（不含 released 墓碑；Lead 不在其中——合成卡是前端的事）。 */
  members: readonly MemberView[]
  tasks: TaskQueryResult
  counts: TeamTaskCounts
  /** 写作用域重叠告警（advisory；只在「至少一方在办」的活跃任务间比）。 */
  warnings: readonly WriteScopeWarning[]
  /** 投影层拒绝应用的事件原因（非空 = 你看到的协作态可能不全，spec 决策 13）。 */
  failures: readonly string[]
  /** 会话此刻是否在跑（认领按钮据此置灰：在跑时拒绝写，避免与模型工具面并发）。 */
  running: boolean
}

/**
 * 会话不在跑时的花名册视图：状态只能从 durable phase 推。
 *
 * 这与 TeamService.getMemberView 的派生规则**对齐**（failed→failed、provisioning→provisioning、
 * 其余→idle）——差别只在「有没有 running 集合可查」。同一条规则写两份是不得已：一份在 core 需要
 * 运行态、一份在服务端只有日志。判据是「两边对同一份日志给同一个答案」，用测试钉住
 * （见 `packages/server/test/team-panel.test.ts` 的等价用例）。
 */
function durableMemberViews(log: EventLog): MemberView[] {
  const team = log.state.team
  const pendingByTarget = new Map<string, number>()
  for (const message of team.messages) {
    if (team.delivered.has(message.id)) continue
    pendingByTarget.set(message.targetId, (pendingByTarget.get(message.targetId) ?? 0) + 1)
  }
  return team.members
    .filter((m) => m.phase !== 'released')
    .map((m) => ({
      name: m.name,
      id: m.id,
      description: m.description,
      context: m.context,
      kind: m.kind,
      phase: m.phase,
      status: m.phase === 'failed' ? 'failed' : m.phase === 'provisioning' ? 'provisioning' : 'idle',
      unread: pendingByTarget.get(m.id) ?? 0,
      ...(m.error !== undefined ? { error: m.error } : {}),
    }))
}

/** 任务是否就绪（blockedBy 全 completed）——**读时派生**，不落盘（spec 决策 18）。 */
function taskReady(log: EventLog, task: { blockedBy: readonly string[] }): boolean {
  return task.blockedBy.every(
    (id) => log.state.team.tasks.find((t) => t.id === id)?.status === 'completed',
  )
}

/** 无活动 TeamService 时的任务板查询：与 `TeamService.queryTaskBoard` 同一套过滤/分页语义。 */
function durableTaskQuery(log: EventLog, query: TeamPanelQuery): TaskQueryResult {
  const all = log.state.team.tasks.filter((t) => t.status !== 'deleted')
  const limit = query.limit ?? 50
  const offset = Math.max(0, query.offset ?? 0)
  let filtered = all
  if (query.status !== undefined) filtered = filtered.filter((t) => t.status === query.status)
  if (query.owner !== undefined) filtered = filtered.filter((t) => t.ownerName === query.owner)
  const views: TaskView[] = filtered.map((t) => ({ ...t, ready: taskReady(log, t) }))
  const readyFiltered = query.ready === undefined ? views : views.filter((t) => t.ready === query.ready)
  return {
    tasks: readyFiltered.slice(offset, offset + limit),
    total: readyFiltered.length,
    hasMore: offset + limit < readyFiltered.length,
  }
}

/** 状态计数（不受筛选影响；deleted 不算）。 */
function countTasks(log: EventLog): TeamTaskCounts {
  const counts: TeamTaskCounts = { pending: 0, in_progress: 0, completed: 0 }
  for (const task of log.state.team.tasks) {
    if (task.status === 'pending' || task.status === 'in_progress' || task.status === 'completed') {
      counts[task.status] += 1
    }
  }
  return counts
}

/**
 * 写作用域重叠告警的**服务端侧**实现（无活动 TeamService 时用）。
 *
 * 规则与 `TeamService.writeScopeWarnings` 逐字一致（spec 决策 16）：只在 pending/in_progress 的
 * 活跃任务间比，且**至少一方 in_progress**；不阻塞任何操作。有 service 时优先用 service 的（单一来源）。
 */
function durableWarnings(log: EventLog): WriteScopeWarning[] {
  const active = log.state.team.tasks.filter((t) => t.status === 'pending' || t.status === 'in_progress')
  const out: WriteScopeWarning[] = []
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i]!
      const b = active[j]!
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

/** 查询串解析（端点层的封闭校验：非法值直接 400，不静默回落成「全部」）。 */
export function parseTeamPanelQuery(params: URLSearchParams): { ok: true; query: TeamPanelQuery } | { ok: false; error: string } {
  const query: TeamPanelQuery = {}
  const status = params.get('status')
  if (status !== null) {
    if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') {
      return { ok: false, error: `status 只能是 pending / in_progress / completed（收到 ${status}）` }
    }
    query.status = status
  }
  const owner = params.get('owner')
  if (owner !== null && owner !== '') query.owner = owner
  const ready = params.get('ready')
  if (ready !== null) {
    if (ready !== '1' && ready !== '0') return { ok: false, error: `ready 只能是 1 / 0（收到 ${ready}）` }
    query.ready = ready === '1'
  }
  const limitRaw = params.get('limit')
  if (limitRaw !== null) {
    const limit = Number(limitRaw)
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) return { ok: false, error: `limit 必须是 1..200 的整数（收到 ${limitRaw}）` }
    query.limit = limit
  }
  const offsetRaw = params.get('offset')
  if (offsetRaw !== null) {
    const offset = Number(offsetRaw)
    if (!Number.isInteger(offset) || offset < 0) return { ok: false, error: `offset 必须是非负整数（收到 ${offsetRaw}）` }
    query.offset = offset
  }
  return { ok: true, query }
}

/**
 * 任务板显示顺序：按 `task-<n>` 的**数字 id** 升序（新任务在下）。
 *
 * 为什么服务端排：`fold` 的 tasks 数组是「最后一次快照的追加顺序」——认领/改状态会把那张卡
 * 挪到末尾，页面就会看到「刚认领的任务跳到最底下」。顺序属于**呈现约定**，放在组装响应这一处，
 * 两个分支（有/无运行中 service）与非 HTTP 调用方看到的是同一个顺序。
 */
function byTaskId(a: TaskView, b: TaskView): number {
  const 编号 = (id: string): number => {
    const match = /^task-(\d+)$/.exec(id)
    return match === null ? Number.MAX_SAFE_INTEGER : Number(match[1])
  }
  const 差 = 编号(a.id) - 编号(b.id)
  return 差 !== 0 ? 差 : a.id.localeCompare(b.id)
}

/** 组装 `GET /team` 的响应。`service` = 本会话此刻在跑的 TeamService（拿不到就传 undefined）。 */
export function buildTeamPanel(
  log: EventLog,
  service: TeamService | undefined,
  query: TeamPanelQuery,
  running: boolean,
): TeamPanel {
  const teamId = log.state.sessionId ?? ''
  const tasks = service === undefined ? durableTaskQuery(log, query) : service.queryTaskBoard(query)
  return {
    teamId,
    members: service === undefined ? durableMemberViews(log) : service.listMemberViews(),
    tasks: { ...tasks, tasks: [...tasks.tasks].sort(byTaskId) },
    counts: countTasks(log),
    warnings: service === undefined ? durableWarnings(log) : service.writeScopeWarnings(),
    failures: log.state.team.failures,
    running,
  }
}

/**
 * 造一只**只能写、不派活**的 TeamService（认领专用）。
 *
 * `spawnPeer` / `verifyPromptPersisted` 永远不该被调用（认领不涉及成员会话）；给成抛错 +
 * 恒真既满足类型，也把「被误用」变成一声响——不是静默跑一个 LLM。
 * 事件走 `makeAnnotator(log)`：seq/sessionId/ts 与 runner 同一条构造规则（避免手拼事件）。
 */
export function createClaimService(log: EventLog): TeamService {
  return new TeamService(log, {
    spawnPeer: async () => {
      throw new Error('团队面板只做认领：不 spawn 成员（spawn 走模型工具面）')
    },
    appendEvent: makeAnnotator(log),
    verifyPromptPersisted: async () => true,
  })
}

/** 认领一张任务（Lead 认领给当前会话）。返回认领后的任务快照。 */
export async function claimTask(
  log: EventLog,
  input: { taskId: string; expectedRevision: number },
): Promise<TaskView> {
  const service = createClaimService(log)
  await service.updateTask({
    caller: LEAD_NAME,
    taskId: input.taskId,
    action: 'claim',
    expectedRevision: input.expectedRevision,
  })
  const claimed = log.state.team.tasks.find((t) => t.id === input.taskId)
  if (claimed === undefined) throw new Error(`认领后读不到任务 ${input.taskId}（日志投影异常）`)
  return { ...claimed, ready: taskReady(log, claimed) }
}

/**
 * `TeamError` → HTTP 响应片段。
 *
 * **错误码必须落在封闭词表**（spec/web-errors.md）：`TEAM_*` 是 core 的领域码，不是 Web 码——
 * 直接把 `TEAM_TASK_STALE_REVISION` 写进响应体会被 `withErrorCode` 当场拒（500）。
 * 语义细化靠 `error` 文案 + `stale` 布尔（页面据此区分「拿着旧 revision 再点」与其它冲突）。
 */
export function claimErrorResponse(error: TeamError): { status: number; code: 'bad-request' | 'not-found' | 'conflict'; stale?: true } {
  if (error.code === 'TEAM_UNKNOWN_TASK') return { status: 404, code: 'not-found' }
  if (error.code === 'TEAM_UNKNOWN_MEMBER' || error.code === 'TEAM_INVALID_ARGUMENT') return { status: 400, code: 'bad-request' }
  return error.code === 'TEAM_TASK_STALE_REVISION' ? { status: 409, code: 'conflict', stale: true } : { status: 409, code: 'conflict' }
}

/**
 * 后台任务（bash）→ 统一执行态的**响应形状**（页面不重写一份状态词表——
 * `task-status.ts` 是唯一文案来源，服务端把两样都给：机器用的枚举与屏上的字）。
 */
export function mapBackgroundTask(task: {
  taskId: string
  command: string
  status: 'running' | 'completed' | 'stopped' | 'error'
  startedAt: string
  exitCode?: number
  exitLabel?: string
  truncated?: boolean
  output: string
}): {
  taskId: string
  command: string
  /** 原始进程内状态（保留给既有消费方：`spec/web-jobs.md` 的判据与 CLI 投影）。 */
  status: 'running' | 'completed' | 'stopped' | 'error'
  statusText: string
  taskStatus: string
  startedAt: string
  outputTail: string
  outputBytes: number
  exitCode?: number
  exitLabel?: string
  truncated?: boolean
} {
  const tail = task.output.length > 4000 ? task.output.slice(-4000) : task.output
  return {
    taskId: task.taskId,
    command: task.command,
    status: task.status,
    taskStatus: FROM_BACKGROUND[task.status],
    statusText: statusLabel(FROM_BACKGROUND[task.status]),
    startedAt: task.startedAt,
    outputTail: tail,
    outputBytes: Buffer.byteLength(task.output),
    ...(task.exitCode === undefined ? {} : { exitCode: task.exitCode }),
    ...(task.exitLabel === undefined ? {} : { exitLabel: task.exitLabel }),
    ...(task.truncated === true ? { truncated: true } : {}),
  }
}

/** 模块 13 的路由依赖：载体里的三件运行态入口（会话目录 / 在跑判定 / 外部写者 / TeamService）。 */
export interface TeamRoutesDeps {
  /** 会话目录（`sessionsDirOf(activeRoot)`；每次取，跟随工作区切换）。 */
  readonly sessionsDir: () => string
  /** 这个日志文件此刻是否有会话在跑（口径由载体合并：`/running` + 内存里的 runningLogs）。 */
  readonly running: (file: string) => boolean
  /** 会话日志的外部写者 pid（CLI 等；server 自己不算）。 */
  readonly liveWriterPid: (file: string) => number | undefined
  readonly writerBusyMessage: (pid: number) => string
  /** 本会话运行中的 TeamService（拿不到 ⇒ durable 回落）。 */
  readonly service: (file: string) => TeamService | undefined
  /** 本 host 的归属 id（`D-18`）：`/tasks/clear` 只清自己窗口的终态条目。 */
  readonly hostOwner: string
  /** 工作区根（模块 19：成员子会话路径解析——temp 在 tmpdir 按项目分桶、seat 在项目 `.daluo/seats/`）。 */
  readonly projectDir: () => string
  /**
   * 按会话日志的 `policy/profile` 绑定请求级权限档，再跑 `work`（`/team/wake` 会在其中启动成员 run）。
   * 不绑定会让唤醒出来的后台成员落回启动档，绕过会话自己的降档（GitHub #123 复审）。
   */
  readonly withSessionProfile: <T>(file: string, work: () => Promise<T>) => Promise<T>
}

/** 成员收到的消息（`team/message/queued` 投影；交付态来自 delivered 集合）。 */
interface MemberMessageView {
  readonly id: string
  readonly senderName: string
  readonly content: string
  readonly delivered: boolean
}

function 成员消息(depsServiceLog: EventLog, memberId: string): readonly MemberMessageView[] {
  const { messages, delivered } = depsServiceLog.state.team
  return messages
    .filter((m) => m.targetId === memberId)
    .slice(-30)
    .map((m) => ({ id: m.id, senderName: m.senderName, content: m.content, delivered: delivered.has(m.id) }))
}

/** 成员子会话路径（temp = peers 按项目分桶；seat = 项目 `.daluo/seats/`）。 */
function 子会话路径(projectDir: string, member: MemberView): string {
  return member.kind === 'seat' ? seatLogFileIn(projectDir, member.name) : peerLogFileIn(projectDir, member.name)
}

/** `TeamError`（消息/唤醒）→ HTTP 响应。错误码落封闭词表（同 claimErrorResponse 的理由）。 */
function 对话错误响应(error: TeamError): { status: number; code: 'bad-request' | 'not-found' | 'conflict' | 'busy' } {
  if (error.code === 'TEAM_UNKNOWN_TARGET' || error.code === 'TEAM_UNKNOWN_MEMBER') return { status: 404, code: 'not-found' }
  if (error.code === 'TEAM_MEMBER_RUNNING' || error.code === 'TEAM_MAILBOX_FULL') return { status: 409, code: 'busy' }
  if (error.code === 'TEAM_MEMBER_NOT_WAKEABLE') return { status: 400, code: 'bad-request' }
  return { status: 409, code: 'conflict' }
}

const TEAM_HEADERS: Record<string, string> = { 'content-type': 'application/json', 'x-content-type-options': 'nosniff' }

/** 错误响应统一过 `withErrorCode`（4xx/5xx 的码必须在封闭词表里；与载体里的 `json()` 同口径）。 */
function 响应(status: number, body: unknown): Response {
  return new Response(JSON.stringify(withErrorCode(status, body)), { status, headers: TEAM_HEADERS })
}

/** 空体 = `{}`；坏 JSON / 非对象 = null ⇒ 400（与载体里的 `readJsonObject` 逐字同口径）。 */
async function 读体(req: Request): Promise<Record<string, unknown> | null> {
  const raw = await req.text()
  if (raw.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** 把请求里的会话文件名解析成绝对路径；非法名字与不存在分开（400 / 404）。 */
function 会话文件(deps: TeamRoutesDeps, name: string): { ok: true; file: string } | { ok: false; response: Response } {
  let file: string
  try {
    file = resolveSessionFile(deps.sessionsDir(), name)
  } catch (error) {
    return { ok: false, response: 响应(400, { error: error instanceof Error ? error.message : String(error) }) }
  }
  if (!existsSync(file)) return { ok: false, response: 响应(404, { error: `会话文件不存在：${name}` }) }
  return { ok: true, file }
}

/**
 * 模块 13 的五条路由（`spec/web-ui.md` 模块 13）：团队读面 / 认领 / 子智能体列表与停止 / 后台任务清空。
 *
 * 为什么整块放在本模块而不是 `server.ts`：与 `plugin-management.ts` / `plugin-page.ts` 同款分工——
 * 端点逻辑跟着它的领域模块走，载体只注入运行态入口（`teamServices` 那张表、`runningOf`、外部写者判定）。
 */
export function teamRoutes(deps: TeamRoutesDeps): readonly RouteDef[] {
  return [
    {
      method: 'POST',
      path: '/tasks/clear',
      auth: 'any',
      run: async () => {
        // 模块 13「清空」：只清**终态**条目（运行中的不动）。清 UI 不清 registry = 数字不降的假清空。
        // issue #65：异步子代理 registry 与后台任务同款「只增不减」——一起清，页面那个「清空」才是全量。
        /**
         * **按归属收窄**（审查 P1）：一个窗口点「清空」不许删掉另一个窗口的已结束条目 ——
         * 完成通知在**下一次请求边界**才注入，被清掉就**静默丢结果**（不是"看不见"那么轻）。
         *
         * 注：子代理那一路目前**还没有归属**（任务账本 `D-18` 里登记着「子代理未隔离」），
         * 所以这里只对后台任务收窄；子代理全量清是已知缺口，不是遗忘。
         */
        return 响应(200, { cleared: backgroundRegistry().clearFinished({ owner: deps.hostOwner }) + asyncAgentRegistry().clearFinished({ owner: deps.hostOwner }) })
      },
    },
    {
      method: 'GET',
      path: '/subagents',
      auth: 'any',
      run: async () => {
        // 订阅口径：**进程内**（spec 原则①豁免）——重启即空，与 `task_list task=subagent` 一致。
        const now = Date.now()
        const agents = asyncAgentRegistry()
          .list()
          .map((task) => {
            const taskStatus = FROM_ASYNC_AGENT[task.status]
            const startedMs = Date.parse(task.startedAt)
            const finishedMs = task.finishedAt === undefined ? undefined : Date.parse(task.finishedAt)
            const elapsedMs = Math.max(0, (finishedMs ?? now) - (Number.isNaN(startedMs) ? now : startedMs))
            const reply = task.reply
            return {
              agentId: task.agentId,
              // 标题用 label（派活那句话）；没有 label 页面回落 agentId（判据：两者都在响应里）。
              ...(task.label === undefined ? {} : { label: task.label }),
              taskStatus,
              statusText: statusLabel(taskStatus),
              startedAt: task.startedAt,
              ...(task.finishedAt === undefined ? {} : { finishedAt: task.finishedAt }),
              elapsedMs,
              ...(reply === undefined ? {} : { replyTail: reply.length > 600 ? reply.slice(-600) : reply }),
            }
          })
          // 在跑的排前面（页面先看「谁还在跑」），同组按开始时间倒序（最近的在上）。
          .sort((a, b) => {
            if ((a.taskStatus === 'running') !== (b.taskStatus === 'running')) return a.taskStatus === 'running' ? -1 : 1
            return Date.parse(b.startedAt) - Date.parse(a.startedAt)
          })
        return 响应(200, { agents })
      },
    },
    {
      method: 'POST',
      path: '/subagents/stop',
      auth: 'any',
      run: async (request) => {
        const body = await 读体(request)
        if (body === null) return 响应(400, { error: 'body 非 JSON', code: 'bad-request' })
        const agentId = typeof body.agentId === 'string' ? body.agentId : ''
        if (agentId === '') return 响应(400, { error: '缺 agentId', code: 'bad-request' })
        /**
         * **只能停自己的**（`D-18` 收口）：用「在**自己的**列表里吗」一次判定 ——
         * 与 `/task-stop` 同一个口径（能看见的才允许操作），别人的一律按「不存在」处理
         * （404 而不是 403：别泄漏"有这条但不归你"）。
         *
         * 注：第一版还加了一条显式的 owner 比对，**被这条完全覆盖**（删掉它行为不变）⇒ 已删，
         * 免得同一件事有两处真相。
         */
        if (asyncAgentRegistry().list({ owner: deps.hostOwner }).every((task) => task.agentId !== agentId)) {
          return 响应(404, { error: `没有这个子智能体：${agentId}`, code: 'not-found' })
        }
        // 与 `/task-stop` 同口径：终态/不存在 → { stopped: false }（幂等，不报错）。
        return 响应(200, asyncAgentRegistry().stop(agentId))
      },
    },
    {
      method: 'GET',
      path: '/team',
      auth: 'any',
      run: async (_request, ctx) => {
        const name = ctx.url.searchParams.get('session') ?? ''
        const resolved = 会话文件(deps, name)
        if (!resolved.ok) return resolved.response
        const parsed = parseTeamPanelQuery(ctx.url.searchParams)
        if (!parsed.ok) return 响应(400, { error: parsed.error, code: 'bad-request' })
        let log: EventLog
        try {
          log = await EventLog.restore(resolved.file, { onTruncated: () => undefined })
        } catch (error) {
          return 响应(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        // 团队态 = fold 的 team 投影（真相）+ 进程内 TeamService（运行态，可缺省）。
        return 响应(200, {
          session: basename(resolved.file),
          ...buildTeamPanel(log, deps.service(resolved.file), parsed.query, deps.running(resolved.file)),
        })
      },
    },
    {
      method: 'POST',
      path: '/team/claim',
      auth: 'any',
      run: async (request) => {
        const body = await 读体(request)
        if (body === null) return 响应(400, { error: 'body 非 JSON', code: 'bad-request' })
        const name = typeof body.session === 'string' ? body.session : ''
        const taskId = typeof body.taskId === 'string' ? body.taskId : ''
        const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : Number.NaN
        if (name === '' || taskId === '' || !Number.isInteger(expectedRevision)) {
          return 响应(400, { error: '需要 session（文件名）、taskId、expectedRevision（整数）', code: 'bad-request' })
        }
        const resolved = 会话文件(deps, name)
        if (!resolved.ok) return resolved.response
        const file = resolved.file
        // **单一写者**：会话在跑时模型工具面正握着任务板，面板写进去会绕过 CAS 的「读-判-写」原子段。
        // 外部进程（CLI 等）同理——先拒绝，等这一轮结束再认领（spec/web-errors.md：busy）。
        // 判定在**闸内再判一次**：从上面判完到我拿日志之间，那一轮可能刚好起来（issue #27 的 TOCTOU）。
        const 忙响应 = (): Response | undefined => {
          if (deps.running(file)) {
            return 响应(409, { error: '会话还在跑：等这一轮结束再认领（团队任务板同时只许一个写者）', code: 'busy' })
          }
          const 外部写者 = deps.liveWriterPid(file)
          return 外部写者 === undefined ? undefined : 响应(409, { error: deps.writerBusyMessage(外部写者), code: 'busy' })
        }
        return await withEventLogWriteLock(file, async () => {
          const 忙 = 忙响应()
          if (忙 !== undefined) return 忙
          let log: EventLog
          try {
            log = await EventLog.restore(file, { onTruncated: () => undefined })
          } catch (error) {
            return 响应(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
          }
          try {
            // 认领是**读改写**（读 revision → 判 pending → append）：两条并发认领各读一次旧态就会各写一条，
            // 而这个日志文件没有第二个写者容得下两份 seq ⇒ 整段排在路径闸里（issue #27）。
            const task = await claimTask(log, { taskId, expectedRevision })
            return 响应(200, { ok: true, task })
          } catch (error) {
            // TeamError 是**语义拒绝**（revision 过期/非 pending/被前置阻塞/未知任务）——不是 500。
            if (error instanceof TeamError) {
              const mapped = claimErrorResponse(error)
              return 响应(mapped.status, { error: error.message, code: mapped.code, ...(mapped.stale === true ? { stale: true } : {}) })
            }
            throw error
          }
        })
      },
    },
    {
      method: 'GET',
      path: '/team/member',
      auth: 'any',
      run: async (_request, ctx) => {
        const name = ctx.url.searchParams.get('session') ?? ''
        const memberName = ctx.url.searchParams.get('name') ?? ''
        if (memberName === '') return 响应(400, { error: '缺 name（成员名）', code: 'bad-request' })
        const resolved = 会话文件(deps, name)
        if (!resolved.ok) return resolved.response
        let log: EventLog
        try {
          log = await EventLog.restore(resolved.file, { onTruncated: () => undefined })
        } catch (error) {
          return 响应(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        const service = deps.service(resolved.file)
        const members = service === undefined ? durableMemberViews(log) : service.listMemberViews()
        const member = members.find((m) => m.name === memberName)
        if (member === undefined) return 响应(404, { error: `没有这个成员：${memberName}（或已释放）`, code: 'not-found' })
        const childPath = 子会话路径(deps.projectDir(), member)
        let child: { readable: boolean; session?: string; thread?: ReturnType<typeof buildThread> & { session: string } } = { readable: false }
        if (existsSync(childPath)) {
          try {
            const childLog = await EventLog.restore(childPath, { onTruncated: () => undefined })
            child = { readable: true, session: basename(childPath), thread: { ...buildThread(childLog.snapshot()), session: basename(childPath) } }
          } catch {
            child = { readable: false } // 读不出 = 如实不可读，不画假 thread
          }
        }
        return 响应(200, {
          session: basename(resolved.file),
          member,
          messages: 成员消息(log, member.id),
          child,
          parentRunning: deps.running(resolved.file),
          // 唤醒需要父会话进程内还握着 TeamService（见下方 /team/wake 的 409）；恒久离线时只能投递。
          canWake: service !== undefined && member.status === 'idle',
        })
      },
    },
    {
      method: 'POST',
      path: '/team/message',
      auth: 'any',
      run: async (request) => {
        const body = await 读体(request)
        if (body === null) return 响应(400, { error: 'body 非 JSON', code: 'bad-request' })
        const name = typeof body.session === 'string' ? body.session : ''
        const to = typeof body.to === 'string' ? body.to : ''
        const content = typeof body.content === 'string' ? body.content.trim() : ''
        if (name === '' || to === '' || content === '') return 响应(400, { error: '需要 session、to、content（非空）', code: 'bad-request' })
        const resolved = 会话文件(deps, name)
        if (!resolved.ok) return resolved.response
        // 落一条成员消息 = 取号 + append：同样要在路径闸里（issue #27）——两条并发投递各 restore 一份
        // 就会各写一条同 seq，日志随即 fold 不出来。
        return await withEventLogWriteLock(resolved.file, async () => {
          let log: EventLog
          try {
            log = await EventLog.restore(resolved.file, { onTruncated: () => undefined })
          } catch (error) {
            return 响应(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
          }
          // 父会话在跑就复用它在跑那只服务（同一串行器）；空闲时用只写服务（不 spawn，只 append）。
          const service = deps.service(resolved.file) ?? createClaimService(log)
          try {
            const result = await service.sendMessage({ caller: LEAD_NAME, target: to, content })
            const member = service.listMemberViews().find((m) => m.name === to)
            return 响应(200, {
              ok: true,
              status: result.status,
              targetRunning: result.targetRunning,
              messageId: result.id,
              ...(member === undefined ? {} : { messages: 成员消息(log, member.id) }),
            })
          } catch (error) {
            if (error instanceof TeamError) {
              const mapped = 对话错误响应(error)
              return 响应(mapped.status, { error: error.message, code: mapped.code })
            }
            throw error
          }
        })
      },
    },
    {
      method: 'POST',
      path: '/team/wake',
      auth: 'any',
      run: async (request) => {
        const body = await 读体(request)
        if (body === null) return 响应(400, { error: 'body 非 JSON', code: 'bad-request' })
        const name = typeof body.session === 'string' ? body.session : ''
        const to = typeof body.to === 'string' ? body.to : ''
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
        if (name === '' || to === '' || prompt === '') return 响应(400, { error: '需要 session、to、prompt（非空）', code: 'bad-request' })
        const resolved = 会话文件(deps, name)
        if (!resolved.ok) return resolved.response
        const service = deps.service(resolved.file)
        if (service === undefined) {
          // 如实降级：空闲的父会话没有 TeamService，起不了 peer run（需完整 peer 装配，模块 19 不做）。
          return 响应(409, { error: '父会话没在跑：无法唤醒成员（可以投递消息，等下次唤醒读取）', code: 'busy' })
        }
        try {
          await deps.withSessionProfile(resolved.file, () => service.wakeMember({ name: to, prompt, background: true }))
          return 响应(200, { ok: true, woken: true, background: true })
        } catch (error) {
          if (error instanceof TeamError) {
            const mapped = 对话错误响应(error)
            return 响应(mapped.status, { error: error.message, code: mapped.code })
          }
          throw error
        }
      },
    },
  ]
}
