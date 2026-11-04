/**
 * 模块 13 的**纯格式化/派生**（无 React、无 IO）：时长、成员/子智能体/后台任务的读数、筛选映射。
 *
 * 为什么单独一层：这些规则都被测试钉着（`test/taskPanels.test.ts`），塞在组件里就只能靠渲染测。
 * 状态**文案**不在这里——它来自服务端（`agent/task-status.ts` 是唯一来源），页面只做布局。
 */
import type {
  BackgroundTaskData,
  SubagentData,
  TeamMemberData,
  TeamPanelData,
  TeamTaskData,
  TeamTaskFilter,
  TeamWarningData,
} from './api.ts'

/** 三个弹层（顶栏三个读数各开一个）。 */
export type PanelKind = 'team' | 'agents' | 'jobs'

/** 团队任务板筛选 tab（对应 `/team` 的 status/ready 查询）。 */
export type TeamTaskTab = 'all' | 'pending' | 'in_progress' | 'completed'

/** 运行时长：`14 秒` / `12 分 26 秒` / `1 时 03 分`（>1h 不显示秒——那不是屏上该关心精度）。 */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  if (total < 60) return `${String(total)} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) {
    const seconds = total % 60
    return seconds === 0 ? `${String(minutes)} 分` : `${String(minutes)} 分 ${String(seconds)} 秒`
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `${String(hours)} 时 ${String(rest).padStart(2, '0')} 分`
}

/** 成员派生状态 → 屏上字（运行中 / 空闲 / 启动中 / 失败 / 已释放）。 */
export function memberStatusText(member: Pick<TeamMemberData, 'status'>): string {
  switch (member.status) {
    case 'running': return '运行中'
    case 'idle': return '空闲'
    case 'provisioning': return '启动中'
    case 'failed': return '失败'
    case 'released': return '已释放'
  }
}

/** 成员状态 → 圆点 class（与原型 `.st-dot.run/idle/prov/fail` 对应）。 */
export function memberDot(member: Pick<TeamMemberData, 'status'>): 'run' | 'idle' | 'prov' | 'fail' {
  switch (member.status) {
    case 'running': return 'run'
    case 'provisioning': return 'prov'
    case 'failed': return 'fail'
    case 'idle':
    case 'released': return 'idle'
  }
}

export interface MemberFacts {
  readonly total: number
  readonly running: number
  readonly idle: number
  readonly provisioning: number
  readonly failed: number
}

/** 花名册读数（`成员 9  运行中 2 · 空闲 5 · 启动中 1 · 失败 1`）。 */
export function memberFacts(members: readonly TeamMemberData[]): MemberFacts {
  const facts = { total: members.length, running: 0, idle: 0, provisioning: 0, failed: 0 }
  for (const member of members) {
    // released 不在面板里（服务端已过滤）；万一出现也不进任何一格（它不该占「成员」读数）
    if (member.status === 'released') continue
    if (member.status === 'running') facts.running += 1
    else if (member.status === 'provisioning') facts.provisioning += 1
    else if (member.status === 'failed') facts.failed += 1
    else facts.idle += 1
  }
  return facts
}

export interface SubagentFacts {
  readonly total: number
  readonly running: number
  readonly completed: number
  readonly failed: number
  readonly cancelled: number
}

/** 子智能体读数（按统一执行态分格——与后台任务同词表）。 */
export function agentFacts(agents: readonly SubagentData[]): SubagentFacts {
  const facts = { total: agents.length, running: 0, completed: 0, failed: 0, cancelled: 0 }
  for (const agent of agents) {
    if (agent.taskStatus === 'running') facts.running += 1
    else if (agent.taskStatus === 'completed') facts.completed += 1
    else if (agent.taskStatus === 'failed') facts.failed += 1
    else facts.cancelled += 1
  }
  return facts
}

export interface JobFacts {
  readonly running: number
  readonly finished: number
}

/** 后台任务读数（「3 个运行中」「已结束 14」是两个数：运行中与终态分开数）。 */
export function jobFacts(jobs: readonly BackgroundTaskData[]): JobFacts {
  let running = 0
  for (const job of jobs) if (job.taskStatus === 'running') running += 1
  return { running, finished: jobs.length - running }
}

/** tab → 服务端查询（`待认领` = pending + ready，其余按状态）。 */
export function filterFor(tab: TeamTaskTab): TeamTaskFilter {
  switch (tab) {
    case 'all': return {}
    case 'pending': return { status: 'pending' }
    case 'in_progress': return { status: 'in_progress' }
    case 'completed': return { status: 'completed' }
  }
}

/** tab → chip 上的字（带计数由调用方拼）。 */
export function tabLabel(tab: TeamTaskTab): string {
  switch (tab) {
    case 'all': return '全部'
    case 'pending': return '待认领'
    case 'in_progress': return '进行中'
    case 'completed': return '已完成'
  }
}

/** chip 上的计数（全部 / 待认领 / 进行中 / 已完成）。 */
export function tabCount(counts: TeamPanelData['counts'], tab: TeamTaskTab): number {
  switch (tab) {
    case 'all': return counts.pending + counts.in_progress + counts.completed
    case 'pending': return counts.pending
    case 'in_progress': return counts.in_progress
    case 'completed': return counts.completed
  }
}

/** 这张任务卡关联的重叠告警（两侧都算：A 与 B 重叠时两张卡都要提示）。 */
export function warningsFor(warnings: readonly TeamWarningData[], taskId: string): readonly TeamWarningData[] {
  return warnings.filter((warning) => warning.taskId === taskId || warning.otherTaskId === taskId)
}

/** 任务卡状态 → 屏上字（任务板三态 + 就绪提示）。 */
export function taskStatusText(task: Pick<TeamTaskData, 'status' | 'ready'>): string {
  switch (task.status) {
    case 'completed': return '已完成'
    case 'in_progress': return '进行中'
    case 'pending': return task.ready ? '待认领' : '被阻塞'
  }
}

/** 任务卡状态 → 圆点 class（复用成员那四个）。 */
export function taskDot(task: Pick<TeamTaskData, 'status' | 'ready'>): 'run' | 'idle' | 'prov' | 'fail' {
  if (task.status === 'completed') return 'idle'
  if (task.status === 'in_progress') return 'run'
  return task.ready ? 'idle' : 'prov'
}

/** 子智能体标题：`label` 优先，缺省回落 agentId（用户定稿②）。 */
export function agentTitle(agent: Pick<SubagentData, 'label' | 'agentId'>): string {
  return agent.label !== undefined && agent.label !== '' ? agent.label : agent.agentId
}

/** 子智能体副行：运行中给「运行中…」，终态给产出尾巴（没有产出就说「无输出」）。 */
export function agentSubline(agent: Pick<SubagentData, 'taskStatus' | 'replyTail'>): string {
  if (agent.taskStatus === 'running') return '正在跑…'
  const tail = (agent.replyTail ?? '').trim().replace(/\s+/g, ' ')
  return tail === '' ? '（无文本产出）' : tail
}

/**
 * Lead 卡（用户定稿④）：`fold.team.members` 不含 Lead（Lead = 会话本身），面板合成一张。
 * 会话在跑 → 运行中，否则空闲。
 */
export function leadMember(running: boolean): TeamMemberData {
  return {
    name: 'lead',
    id: 'lead',
    description: '当前会话 · 决策与合议',
    context: 'fresh',
    kind: 'temp',
    phase: 'active',
    status: running ? 'running' : 'idle',
    unread: 0,
  }
}

/** 可认领 = 待认领 + 就绪（按钮出现条件）；会话在跑时不可点（服务端 409）。 */
export function claimable(task: TeamTaskData): boolean {
  return task.status === 'pending' && task.ready
}

/** 后台任务命令单行化（超长由 CSS 省略号收，不在这里截——截断会丢管道尾巴）。 */
export function commandLine(command: string): string {
  return command.trim() === '' ? '(空命令)' : command
}
