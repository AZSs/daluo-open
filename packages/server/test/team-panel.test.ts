import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core/internal'
import { TeamError } from '@daluo/team'
import {
  buildTeamPanel,
  claimTask,
  createClaimService,
  mapBackgroundTask,
  teamRoutes,
  parseTeamPanelQuery,
  type TeamPanelQuery,
} from '../src/team-panel.ts'

/**
 * 模块 13 服务端读面（`GET /team`）与唯一写操作（认领）的**纯逻辑**判据。
 *
 * 这里不启 HTTP：端点的形状/状态码在 `team.test.ts` 里钉；本文件钉三件更容易出错的事——
 * ① 无运行中 TeamService 时，durable phase → 派生状态的回落规则（active→idle，不许假装在跑）；
 * ② ready / 计数 / 写作用域重叠告警是**读时派生**（与 service 同一套规则）；
 * ③ 认领走的是 TeamService 的 CAS 语义（revision 过期 409、被前置阻塞拒、非 pending 拒）。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function seedTeam(): Promise<{ log: EventLog; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-team-panel-'))
  dirs.push(dir)
  const file = join(dir, 's-team.jsonl')
  const log = await EventLog.create(file)
  const teamId = 's-team'
  // seq/sessionId/ts 是契约必填；首条之前 fold 里还没有 sessionId，所以这里显式造（不能用 makeAnnotator）。
  let seq = 0
  const append = async (ev: Record<string, unknown>): Promise<void> => {
    seq += 1
    await log.append({ sessionId: teamId, seq, ts: new Date().toISOString(), ...ev } as never)
  }
  await append({ type: 'session/created' })
  // 花名册：一个在岗、一个启动中、一个失败、一个已释放（墓碑不出现在面板）
  // 成员首现必须是 provisioning（fold 校验），phase 跃迁随后续**全量快照**事件发生。
  const member = (id: string, name: string, description: string, phase: 'provisioning' | 'active' | 'failed' | 'released', error?: string): Record<string, unknown> => ({
    type: 'team/member',
    teamId,
    member: { id, name, description, context: 'fresh', kind: 'temp', phase, ...(error === undefined ? {} : { error }) },
  })
  await append(member('mem-1', 'web-infra', 'Web 基建', 'provisioning'))
  await append(member('mem-2', 'web-settings', '设置面板', 'provisioning'))
  await append(member('mem-3', 'core-tests', '测试', 'provisioning'))
  await append(member('mem-4', 'old-temp', '已散伙', 'provisioning'))
  await append(member('mem-1', 'web-infra', 'Web 基建', 'active'))
  await append(member('mem-3', 'core-tests', '测试', 'failed', '启动异常'))
  await append(member('mem-4', 'old-temp', '已散伙', 'released'))
  // web-infra 有一条未读消息
  await append({
    type: 'team/message/queued',
    teamId,
    message: { id: 'msg-1', senderId: 'lead', senderName: 'lead', targetId: 'mem-1', targetName: 'web-infra', content: '看下构建' },
  })
  // 任务板：已完成 / 在办 / 待认领（就绪，与在办任务写作用域重叠）/ 待认领（被阻塞）
  await append({ type: 'team/task', teamId, task: { id: 'task-1', subject: 'Phase A', description: '', status: 'completed', ownerName: 'web-infra', blockedBy: [], writeScopes: [], obligations: [], revision: 1 } })
  await append({ type: 'team/task', teamId, task: { id: 'task-2', subject: 'Web 重建', description: '', status: 'in_progress', ownerName: 'web-infra', blockedBy: [], writeScopes: ['packages/web/src'], obligations: [], revision: 1 } })
  await append({ type: 'team/task', teamId, task: { id: 'task-3', subject: '模块 13', description: '', status: 'pending', blockedBy: [], writeScopes: ['packages/web/src'], obligations: [], revision: 1 } })
  await append({ type: 'team/task', teamId, task: { id: 'task-4', subject: '收尾', description: '', status: 'pending', blockedBy: ['task-3'], writeScopes: [], obligations: [], revision: 1 } })
  return { log, file }
}

const 全部: TeamPanelQuery = {}

describe('GET /team 的读面（无运行中 TeamService 的回落）', () => {
  it('★ 成员状态从 durable phase 派生：active→idle、provisioning→provisioning、failed→failed；released 不出现', async () => {
    const { log } = await seedTeam()
    const panel = buildTeamPanel(log, undefined, 全部, false)
    // 顺序 = fold 里的**最后一次快照顺序**（phase 跃迁会把它挪到末尾）——不另排，日志即真相。
    expect(panel.members.map((m) => [m.name, m.status, m.phase, m.unread])).toEqual([
      ['web-settings', 'provisioning', 'provisioning', 0],
      ['web-infra', 'idle', 'active', 1],
      ['core-tests', 'failed', 'failed', 0],
    ])
    expect(panel.members[2]?.error).toBe('启动异常')
    expect(panel.failures).toEqual([])
  })

  it('★ 任务板：ready 与计数是读时派生；筛选/分页在服务端一处算（deleted 不算）', async () => {
    const { log } = await seedTeam()
    const panel = buildTeamPanel(log, undefined, 全部, false)
    expect(panel.counts).toEqual({ pending: 2, in_progress: 1, completed: 1 })
    expect(panel.tasks.total).toBe(4)
    const byId = new Map(panel.tasks.tasks.map((t) => [t.id, t]))
    expect(byId.get('task-3')?.ready).toBe(true)
    expect(byId.get('task-4')?.ready).toBe(false) // 前置 task-3 还没完成
    expect(byId.get('task-2')?.status).toBe('in_progress')

    const 待认领 = buildTeamPanel(log, undefined, { status: 'pending', ready: true }, false)
    expect(待认领.tasks.tasks.map((t) => t.id)).toEqual(['task-3'])
    expect(待认领.tasks.total).toBe(1)
    expect(待认领.counts).toEqual({ pending: 2, in_progress: 1, completed: 1 }) // 计数不受筛选影响

    const 分页 = buildTeamPanel(log, undefined, { limit: 2, offset: 2 }, false)
    expect(分页.tasks.hasMore).toBe(false)
    expect(分页.tasks.tasks).toHaveLength(2)
  })

  it('★ 写作用域重叠告警：只在「至少一方在办」的活跃任务间比（spec 决策 16，advisory）', async () => {
    const { log } = await seedTeam()
    const panel = buildTeamPanel(log, undefined, 全部, false)
    expect(panel.warnings).toEqual([{ taskId: 'task-2', otherTaskId: 'task-3', a: 'packages/web/src', b: 'packages/web/src' }])
  })

  it('★ 任务板顺序按 `task-<n>` 的**数字 id** 升序：fold 把改动过的快照挪到末尾，页面不该跟着跳', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-team-panel-order-'))
    dirs.push(dir)
    const log = await EventLog.create(join(dir, 's-order.jsonl'))
    let seq = 0
    const append = async (ev: Record<string, unknown>): Promise<void> => {
      seq += 1
      await log.append({ sessionId: 's-order', seq, ts: new Date().toISOString(), ...ev } as never)
    }
    await append({ type: 'session/created' })
    // 故意乱序落盘（真实日志里认领会把那张卡挪到末尾）
    for (const id of ['task-10', 'task-2', 'task-1']) {
      await append({ type: 'team/task', teamId: 's-order', task: { id, subject: id, description: '', status: 'pending', blockedBy: [], writeScopes: [], obligations: [], revision: 1 } })
    }
    expect(buildTeamPanel(log, undefined, 全部, false).tasks.tasks.map((t) => t.id)).toEqual(['task-1', 'task-2', 'task-10'])
  })

  it('有运行中 TeamService 时用它派生（同一份日志两边给出的成员状态一致）', async () => {
    const { log } = await seedTeam()
    const service = createClaimService(log)
    const 有服务 = buildTeamPanel(log, service, 全部, false)
    const 无服务 = buildTeamPanel(log, undefined, 全部, false)
    expect(有服务.members).toEqual(无服务.members)
    expect(有服务.tasks.total).toBe(无服务.tasks.total)
    expect(有服务.warnings).toEqual(无服务.warnings)
  })
})

describe('POST /team/claim（唯一写操作）', () => {
  it('★ 认领就绪任务：pending → in_progress、owner=lead、revision+1（任务板落事件）', async () => {
    const { log } = await seedTeam()
    const task = await claimTask(log, { taskId: 'task-3', expectedRevision: 1 })
    expect(task).toMatchObject({ id: 'task-3', status: 'in_progress', ownerName: 'lead', revision: 2, ready: true })
    // 再读一遍 = 从**日志**重放出来的，不是内存里那份
    const replays = await EventLog.restore(log.file)
    expect(replays.state.team.tasks.find((t) => t.id === 'task-3')).toMatchObject({ status: 'in_progress', ownerName: 'lead', revision: 2 })
  })

  it('★ 语义拒绝是 TeamError 而不是静默：revision 过期 / 非 pending / 被前置阻塞', async () => {
    const { log } = await seedTeam()
    await claimTask(log, { taskId: 'task-3', expectedRevision: 1 })
    // 面板拿着**认领前**的 revision 再点：CAS 拒（409），这条判据是「刷新后再试」提示的来源
    await expect(claimTask(log, { taskId: 'task-3', expectedRevision: 1 })).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    await expect(claimTask(log, { taskId: 'task-3', expectedRevision: 2 })).rejects.toMatchObject({ code: 'TEAM_TASK_NOT_CLAIMABLE' })
    await expect(claimTask(log, { taskId: 'task-1', expectedRevision: 1 })).rejects.toMatchObject({ code: 'TEAM_TASK_NOT_CLAIMABLE' })
    await expect(claimTask(log, { taskId: 'task-4', expectedRevision: 1 })).rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })
    // 未知任务也走 TeamError（端点据此 404，不是 500）
    await expect(claimTask(log, { taskId: 'task-99', expectedRevision: 1 })).rejects.toBeInstanceOf(TeamError)
  })
})

describe('查询串解析与后台任务映射', () => {
  it('非法筛选值直接拒（不静默回落成「全部」）', () => {
    expect(parseTeamPanelQuery(new URLSearchParams('status=pending&ready=1&limit=10&offset=0'))).toEqual({
      ok: true,
      query: { status: 'pending', ready: true, limit: 10, offset: 0 },
    })
    expect(parseTeamPanelQuery(new URLSearchParams('status=deleted')).ok).toBe(false)
    expect(parseTeamPanelQuery(new URLSearchParams('ready=yes')).ok).toBe(false)
    expect(parseTeamPanelQuery(new URLSearchParams('limit=0')).ok).toBe(false)
    expect(parseTeamPanelQuery(new URLSearchParams('offset=-1')).ok).toBe(false)
  })

  it('后台任务给统一执行态 + 文案（stopped 显示「已停止」，不是「失败」）', () => {
    const running = mapBackgroundTask({ taskId: 't1', command: 'npm test', status: 'running', startedAt: '2026-11-04T00:00:00.000Z', output: 'ok' })
    expect(running).toMatchObject({ taskStatus: 'running', statusText: '运行中', outputBytes: 2 })
    const stopped = mapBackgroundTask({ taskId: 't2', command: 'sleep 9', status: 'stopped', startedAt: '2026-11-04T00:00:00.000Z', output: '' })
    expect(stopped).toMatchObject({ taskStatus: 'cancelled', statusText: '已停止' })
    const failed = mapBackgroundTask({ taskId: 't3', command: 'boom', status: 'error', startedAt: '2026-11-04T00:00:00.000Z', output: 'x'.repeat(5000) })
    expect(failed.statusText).toBe('失败')
    expect(failed.outputTail.length).toBe(4000) // 尾巴有界：不把 256KB 搬上页面
  })
})


describe('POST /team/wake 的权限档接线（GitHub #123 复审）', () => {
  it('★ 唤醒成员前必须先绑定该会话的请求级权限档', async () => {
    const { file } = await seedTeam()
    let bound = false
    let called = false
    const service = {
      async wakeMember() {
        expect(bound, 'wakeMember 必须在 withSessionProfile 包内执行').toBe(true)
        called = true
      },
    } as unknown as Parameters<typeof buildTeamPanel>[1]
    const route = teamRoutes({
      sessionsDir: () => dirname(file),
      running: () => true,
      liveWriterPid: () => undefined,
      writerBusyMessage: () => '',
      service: (target) => (target === file ? (service as never) : undefined),
      hostOwner: 'host-1',
      projectDir: () => dirname(file),
      withSessionProfile: async (target, work) => {
        expect(target).toBe(file)
        bound = true
        try {
          return await work()
        } finally {
          bound = false
        }
      },
    }).find((item) => item.method === 'POST' && item.path === '/team/wake')
    if (route === undefined) throw new Error('没有 /team/wake 路由')
    const response = await route.run(
      new Request('http://localhost/team/wake', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session: 's-team.jsonl', to: 'web-infra', prompt: '继续' }),
      }),
      { url: new URL('http://localhost/team/wake') } as never,
    )
    expect(response.status).toBe(200)
    expect(called).toBe(true)
  })
})
