import { describe, expect, it } from 'vitest'

import type { BackgroundTaskData, SubagentData, TeamMemberData, TeamTaskData, TeamWarningData } from '../src/api.ts'
import {
  agentFacts,
  agentSubline,
  agentTitle,
  claimable,
  filterFor,
  formatElapsed,
  jobFacts,
  leadMember,
  memberDot,
  memberFacts,
  memberStatusText,
  tabCount,
  tabLabel,
  taskDot,
  taskStatusText,
  warningsFor,
} from '../src/taskPanels.ts'

/** 模块 13 的纯格式化判据：时长 / 读数 / 筛选映射 / 认领出现条件（渲染之外能锁死的那部分）。 */
describe('模块 13：时长格式化', () => {
  it('秒 / 分秒 / 时：>1h 不再给秒（屏上不需要那个精度）', () => {
    expect(formatElapsed(0)).toBe('0 秒')
    expect(formatElapsed(14_000)).toBe('14 秒')
    expect(formatElapsed(59_900)).toBe('59 秒')
    expect(formatElapsed(12 * 60_000 + 26_000)).toBe('12 分 26 秒')
    expect(formatElapsed(7 * 60_000 + 54_000)).toBe('7 分 54 秒')
    expect(formatElapsed(3 * 60_000)).toBe('3 分')
    expect(formatElapsed(60 * 60_000 + 3 * 60_000)).toBe('1 时 03 分')
    expect(formatElapsed(-5)).toBe('0 秒')
  })
})

const member = (status: TeamMemberData['status'], kind: TeamMemberData['kind'] = 'temp'): TeamMemberData => ({
  name: `m-${status}`,
  id: `mem-${status}`,
  description: '职责',
  context: 'fresh',
  kind,
  phase: status === 'idle' || status === 'running' ? 'active' : status,
  status,
  unread: 0,
})

describe('模块 13：成员读数与文案', () => {
  it('状态字与圆点：running→运行中/绿，idle→空闲/灰，provisioning→启动中/黄，failed→失败/红', () => {
    expect([memberStatusText(member('running')), memberDot(member('running'))]).toEqual(['运行中', 'run'])
    expect([memberStatusText(member('idle')), memberDot(member('idle'))]).toEqual(['空闲', 'idle'])
    expect([memberStatusText(member('provisioning')), memberDot(member('provisioning'))]).toEqual(['启动中', 'prov'])
    expect([memberStatusText(member('failed')), memberDot(member('failed'))]).toEqual(['失败', 'fail'])
  })

  it('花名册读数分四格；released 不占任何一格（它已散伙）', () => {
    expect(memberFacts([member('running'), member('running'), member('idle'), member('provisioning'), member('failed'), member('released')])).toEqual({
      total: 6, running: 2, idle: 1, provisioning: 1, failed: 1,
    })
  })

  it('Lead 卡合成：会话在跑 → 运行中；否则空闲（fold 里没有 Lead 这一条）', () => {
    expect(leadMember(true)).toMatchObject({ name: 'lead', status: 'running', description: '当前会话 · 决策与合议' })
    expect(leadMember(false)).toMatchObject({ name: 'lead', status: 'idle' })
  })
})

const agent = (taskStatus: SubagentData['taskStatus'], label?: string, replyTail?: string): SubagentData => ({
  agentId: 'agent-1',
  ...(label === undefined ? {} : { label }),
  taskStatus,
  statusText: taskStatus === 'running' ? '运行中' : taskStatus === 'completed' ? '已完成' : taskStatus === 'failed' ? '失败' : '已停止',
  startedAt: '2026-11-04T00:00:00.000Z',
  elapsedMs: 1000,
  ...(replyTail === undefined ? {} : { replyTail }),
})

describe('模块 13：子智能体读数', () => {
  it('标题 label 优先、缺省回落 agentId（用户定稿②）', () => {
    expect(agentTitle(agent('running', '模块 13 实现：Web 面板'))).toBe('模块 13 实现：Web 面板')
    expect(agentTitle(agent('running'))).toBe('agent-1')
    expect(agentTitle(agent('running', ''))).toBe('agent-1')
  })

  it('副行：运行中给「正在跑…」，终态给产出尾巴（无产出不编内容）', () => {
    expect(agentSubline(agent('running'))).toBe('正在跑…')
    expect(agentSubline(agent('completed', undefined, '  收工\n了 '))).toBe('收工 了')
    expect(agentSubline(agent('failed'))).toBe('（无文本产出）')
    expect(agentSubline(agent('cancelled', undefined, ''))).toBe('（无文本产出）')
  })

  it('读数按统一执行态分四格（取消/停止不混进失败）', () => {
    expect(agentFacts([agent('running'), agent('completed'), agent('failed'), agent('cancelled'), agent('cancelled')])).toEqual({
      total: 5, running: 1, completed: 1, failed: 1, cancelled: 2,
    })
  })
})

const job = (taskStatus: BackgroundTaskData['taskStatus']): BackgroundTaskData => ({
  taskId: 'task-1', command: 'npm test', taskStatus, statusText: '运行中',
  startedAt: '2026-11-04T00:00:00.000Z', outputTail: '', outputBytes: 0,
})

describe('模块 13：后台任务读数', () => {
  it('运行中与已结束分开数（「3 个运行中」不是「3 个后台任务」）', () => {
    expect(jobFacts([job('running'), job('completed'), job('cancelled'), job('failed')])).toEqual({ running: 1, finished: 3 })
    expect(jobFacts([])).toEqual({ running: 0, finished: 0 })
  })
})

const task = (patch: Partial<TeamTaskData>): TeamTaskData => ({
  id: 'task-13', subject: '模块 13', description: '', status: 'pending', blockedBy: [],
  writeScopes: [], obligations: [], revision: 1, ready: true, ...patch,
})

describe('模块 13：任务板筛选与认领条件', () => {
  it('tab → 查询串：全部不带筛选，其余按状态（规则在服务端，页面只映射）', () => {
    expect(filterFor('all')).toEqual({})
    expect(filterFor('pending')).toEqual({ status: 'pending' })
    expect(filterFor('in_progress')).toEqual({ status: 'in_progress' })
    expect(filterFor('completed')).toEqual({ status: 'completed' })
    expect([tabLabel('all'), tabLabel('pending'), tabLabel('in_progress'), tabLabel('completed')]).toEqual(['全部', '待认领', '进行中', '已完成'])
    expect([tabCount({ pending: 2, in_progress: 3, completed: 5 }, 'all'), tabCount({ pending: 2, in_progress: 3, completed: 5 }, 'pending')]).toEqual([10, 2])
  })

  it('任务状态字：pending 且就绪 = 待认领，未就绪 = 被阻塞（不是「待认领」）', () => {
    expect(taskStatusText(task({ status: 'pending', ready: true }))).toBe('待认领')
    expect(taskStatusText(task({ status: 'pending', ready: false }))).toBe('被阻塞')
    expect(taskStatusText(task({ status: 'in_progress' }))).toBe('进行中')
    expect(taskStatusText(task({ status: 'completed' }))).toBe('已完成')
    expect([taskDot(task({ status: 'pending', ready: true })), taskDot(task({ status: 'pending', ready: false }))]).toEqual(['idle', 'prov'])
  })

  it('可认领 = 待认领 + 就绪（按钮出现条件；在办/已完成/被阻塞都不出现）', () => {
    expect(claimable(task({ status: 'pending', ready: true }))).toBe(true)
    expect(claimable(task({ status: 'pending', ready: false }))).toBe(false)
    expect(claimable(task({ status: 'in_progress' }))).toBe(false)
    expect(claimable(task({ status: 'completed' }))).toBe(false)
  })

  it('重叠告警两侧都提示：A 与 B 重叠时两张卡都能看到（不只在先建的那张）', () => {
    const warnings: readonly TeamWarningData[] = [{ taskId: 'task-2', otherTaskId: 'task-3', a: 'packages/web/src', b: 'packages/web/src' }]
    expect(warningsFor(warnings, 'task-2')).toHaveLength(1)
    expect(warningsFor(warnings, 'task-3')).toHaveLength(1)
    expect(warningsFor(warnings, 'task-4')).toHaveLength(0)
  })
})
