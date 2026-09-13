import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { makeAnnotator } from '../../src/agent/runner.ts'
import { LEAD_NAME, TeamService } from '../../src/agent/team/service.ts'
import { createTeamTools } from '../../src/agent/team/tools.ts'
import { createTaskListTool } from '../../src/agent/tools/task-list.ts'

/**
 * 团队工具集（spec/agent-team.md「工具（核心闭环 6 个）」）：TeamService 的 LLM 面。
 * 工具只做参数校验 + 调 service + 渲染结果；授权/环检测/CAS 全在 service（单一真相）。
 */

const dirs: string[] = []
async function tempLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-team-tools-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
  return log
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function setup(opts: { caller?: string; depth?: number; spawnPeer?: (name: string, prompt: string, context: 'fresh' | 'fork', model?: string, signal?: AbortSignal) => Promise<string> } = {}) {
  const log = await tempLog()
  const service = new TeamService(log, {
    spawnPeer: opts.spawnPeer ?? (async () => 'ok'),
    appendEvent: makeAnnotator(log),
  })
  const tools = createTeamTools({ service, caller: opts.caller ?? LEAD_NAME, depth: opts.depth ?? 0 })
  const byName = new Map(tools.map((t) => [t.name, t]))
  /** 调工具（断言存在后执行，省去每处 ! 断言）。 */
  const call = async (name: string, input: Record<string, unknown>) => {
    const t = byName.get(name)
    if (!t) throw new Error(`工具未注册：${name}`)
    return t.run(input)
  }
  return { log, service, tools, byName, call }
}

describe('工具集装配 + 深度闸（teamDepth 结构性防线）', () => {
  it('深度 0（Lead）：核心工具全在（含 read_messages 读收件箱）', async () => {
    const { byName } = await setup({ depth: 0 })
    expect([...byName.keys()].sort()).toEqual([
      'dismiss_member',
      'interrupt_agent',
      'list_agents',
      'read_messages',
      'send_message',
      'spawn_teammate',
      'task_report',
      'team_task_create',
      'team_task_get',
      'team_task_list',
      'team_task_update',
      'wait_agent',
      'wake_member',
    ])
  })

  it('深度 1（peer）：spawn_teammate **不注册**（模型看不到，非运行期拒绝）', async () => {
    const { byName } = await setup({ depth: 1 })
    expect(byName.has('spawn_teammate')).toBe(false)
  })

  it('深度 1（peer）：数据面工具仍在（否则 peer 退化成 subagent）', async () => {
    const { byName } = await setup({ depth: 1 })
    for (const n of ['send_message', 'read_messages', 'list_agents', 'wake_member', 'wait_agent', 'interrupt_agent', 'dismiss_member', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update', 'task_report']) {
      expect(byName.has(n)).toBe(true)
    }
  })

  it('全部工具 readOnly=false（都会改会话协作态）', async () => {
    const { tools } = await setup()
    expect(tools.every((t) => t.readOnly === false)).toBe(true)
  })

  it('全部工具带 capability=team（驱动系统提示行为模块）', async () => {
    const { tools } = await setup()
    expect(tools.every((t) => t.capability === 'team')).toBe(true)
  })
})

describe('spawn_teammate', () => {
  it('创建成员 → 进花名册', async () => {
    const { call, service } = await setup()
    const r = await call('spawn_teammate', { description: '职责', name: 'reviewer', prompt: '审一下' })
    expect(r.kind).toBe('success')
    expect(service.getRoster().map((m) => m.name)).toContain('reviewer')
  })

  it('缺 name → error 结果（不 throw）', async () => {
    const { call } = await setup()
    const r = await call('spawn_teammate', { description: '职责', prompt: '审一下' })
    expect(r.kind).toBe('error')
  })

  it('第二道防线：即便工具在手，非 Lead 调也被 service 授权拒（兜底）', async () => {
    // 刻意的矛盾配置：工具在（depth 0）但 caller 不是 Lead——验证深度闸失效时授权仍拦得住
    const { call } = await setup({ caller: 'reviewer', depth: 0 })
    const r = await call('spawn_teammate', { description: '职责', name: 'x', prompt: 'p' })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toMatch(/Lead/i)
  })
})

describe('send_message', () => {
  it('Lead → 成员 对等投递成功', async () => {
    const { call, service } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'reviewer', prompt: 'p' })
    const r = await call('send_message', { target: 'reviewer', content: 'hi' })
    expect(r.kind).toBe('success')
    expect(service.getMessages()).toHaveLength(1)
  })

  it('成员 → 成员 对等（非父子）', async () => {
    const { call, service } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'a', prompt: 'p' })
    await call('spawn_teammate', { description: '职责', name: 'b', prompt: 'p' })
    const peerTools = createTeamTools({ service, caller: 'a', depth: 1 })
    const send = peerTools.find((t) => t.name === 'send_message')!
    const r = await send.run({ target: 'b', content: 'ping' })
    expect(r.kind).toBe('success')
    expect(service.getMessages()[0]).toMatchObject({ senderName: 'a', targetName: 'b' })
  })

  it('自己发自己 → error 结果', async () => {
    const { call } = await setup()
    const r = await call('send_message', { target: LEAD_NAME, content: 'x' })
    expect(r.kind).toBe('error')
  })

  it('目标不存在 → error 结果（不 throw）', async () => {
    const { call } = await setup()
    const r = await call('send_message', { target: 'nobody', content: 'x' })
    expect(r.kind).toBe('error')
  })
})

describe('list_agents', () => {
  it('列出花名册（含成员名）', async () => {
    const { call } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'reviewer', prompt: 'p' })
    const r = await call('list_agents', {})
    expect(r.kind).toBe('success')
    expect(String(r.kind === 'success' ? r.output : '')).toContain('reviewer')
  })

  it('空花名册也可读（不炸）', async () => {
    const { call } = await setup()
    await expect(call('list_agents', {})).resolves.toMatchObject({ kind: 'success' })
  })
})

describe('team_task_*', () => {
  it('create → 任务进看板（pending 无主）', async () => {
    const { call, service } = await setup()
    const r = await call('team_task_create', { description: '任务细节', subject: '写文档' })
    expect(r.kind).toBe('success')
    expect(service.getTaskBoard()[0]).toMatchObject({ subject: '写文档', status: 'pending' })
  })

  it('list 渲染任务（含 revision，供 CAS 用）', async () => {
    const { call } = await setup()
    await call('team_task_create', { description: '任务细节', subject: '写文档' })
    const r = await call('team_task_list', {})
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('写文档')
    expect(text).toMatch(/revision|rev|r0/i)
  })

  it('update claim（CAS 命中）→ in_progress + owner', async () => {
    const { call, service } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 's' })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    expect(r.kind).toBe('success')
    expect(service.getTaskBoard()[0]).toMatchObject({ status: 'in_progress', ownerName: LEAD_NAME })
  })

  it('update stale revision → error 结果（CAS 拒）', async () => {
    const { call } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 's' })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 100 })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toMatch(/revision|过期/i)
  })

  it('create 带未知 blockedBy → error 结果', async () => {
    const { call } = await setup()
    const r = await call('team_task_create', { description: '任务细节', subject: 's', blockedBy: ['task-99'] })
    expect(r.kind).toBe('error')
  })

  it('update 未知任务 → error 结果（不 throw）', async () => {
    const { call } = await setup()
    const r = await call('team_task_update', { taskId: 'task-99', action: 'claim', expectedRevision: 1 })
    expect(r.kind).toBe('error')
  })

  it('非法 action → error 结果（不让 undefined 穿到 service 的 switch）', async () => {
    const { call } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 's' })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'nonsense', expectedRevision: 1 })
    expect(r.kind).toBe('error')
  })

  it('create 带 writeScopes → 建任务成功并回显写作用域（LLM 可见）', async () => {
    const { call, service } = await setup()
    const r = await call('team_task_create', { description: '任务细节', subject: '改 runner', writeScopes: ['./src\\agent/runner.ts'] })
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('src/agent/runner.ts') // 归一化后回显
    expect(service.getTaskBoard()[0]!.writeScopes).toEqual(['src/agent/runner.ts'])
  })

  it('**重叠告警在模型面可见**：第二条重叠任务建完即告警（advisory 不阻塞）', async () => {
    const { call } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 'a', writeScopes: ['src/agent'] })
    // 对齐 dsh：需有一方在办才告警 → 先认领 task-1
    await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    const r = await call('team_task_create', { description: '任务细节', subject: 'b', writeScopes: ['src/agent/runner.ts'] })
    expect(r.kind).toBe('success') // 不阻塞
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('写作用域重叠')
    expect(text).toContain('task-1')
    expect(text).toContain('task-2')
  })

  it('list 显示写作用域 + 尾部重叠告警（需有一方在办）', async () => {
    const { call } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 'a', writeScopes: ['src'] })
    await call('team_task_create', { description: '任务细节', subject: 'b', writeScopes: ['src/a.ts'] })
    await call('team_task_update', { taskId: 'task-2', action: 'claim', expectedRevision: 1 })
    const r = await call('team_task_list', {})
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('写作用域=[src]')
    expect(text).toContain('写作用域重叠')
  })

  it('edit → 改写作用域生效并回显', async () => {
    const { call, service } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 'a', writeScopes: ['src/a.ts'] })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'edit', expectedRevision: 1, writeScopes: ['src/b.ts'] })
    expect(r.kind).toBe('success')
    expect(service.getTaskBoard()[0]!.writeScopes).toEqual(['src/b.ts'])
    expect(String(r.kind === 'success' ? r.output : '')).toContain('src/b.ts')
  })

  it('edit → 改标题；空标题被拒（≤200 且非空白）', async () => {
    const { call, service } = await setup()
    await call('team_task_create', { description: '任务细节', subject: '旧' })
    const ok = await call('team_task_update', { taskId: 'task-1', action: 'edit', expectedRevision: 1, subject: '新' })
    expect(ok.kind).toBe('success')
    expect(service.getTaskBoard()[0]!.subject).toBe('新')
    const bad = await call('team_task_update', { taskId: 'task-1', action: 'edit', expectedRevision: 2, subject: '   ' })
    expect(bad.kind).toBe('error')
  })

  it('edit 什么都不给 → error（service 的 TEAM_INVALID_ARGUMENT 透出）', async () => {
    const { call } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 'a' })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'edit', expectedRevision: 1 })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/至少要给/)
  })

  it('release → 在办任务退回池子（owner 自己可退）', async () => {
    const { call, service } = await setup() // caller = Lead
    await call('team_task_create', { description: '任务细节', subject: 'a' })
    await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'release', expectedRevision: 2 })
    expect(r.kind).toBe('success')
    expect(service.getTaskBoard()[0]).toMatchObject({ status: 'pending' })
  })

  it('reopen → 已完成打回待办', async () => {
    const { call, service } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 'a' })
    await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    await call('task_report', { taskId: 'task-1', status: 'completed', summary: 'done' })
    await call('team_task_update', { taskId: 'task-1', action: 'complete', expectedRevision: 2 })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'reopen', expectedRevision: 3 })
    expect(r.kind).toBe('success')
    expect(service.getTaskBoard()[0]).toMatchObject({ status: 'pending' })
  })

  it('**动作集 = dsh 的 8 个**（模型面枚举）', async () => {
    const { byName } = await setup()
    const schema = byName.get('team_task_update')!.parameters as { properties: { action: { enum: string[] } } }
    expect([...schema.properties.action.enum].sort()).toEqual(
      ['claim', 'release', 'edit', 'set_dependencies', 'complete', 'reopen', 'reassign', 'delete'].sort(),
    )
  })

  it('非法写作用域（绝对路径）→ error 结果（不静默丢弃）', async () => {
    const { call } = await setup()
    const r = await call('team_task_create', { description: '任务细节', subject: 's', writeScopes: ['/etc/passwd'] })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toMatch(/写作用域非法/)
  })
})

describe('wake_member（唤醒空闲成员）', () => {
  it('唤醒 idle 成员 → 返回其回复', async () => {
    const { call } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'w', prompt: '初始' })
    const r = await call('wake_member', { name: 'w', prompt: '继续做' })
    expect(r.kind).toBe('success')
    expect(String(r.kind === 'success' ? r.output : '')).toContain('被唤醒')
  })

  it('缺 name / prompt → error 结果', async () => {
    const { call } = await setup()
    expect((await call('wake_member', { prompt: 'x' })).kind).toBe('error')
    expect((await call('wake_member', { name: 'w' })).kind).toBe('error')
  })

  it('唤醒不存在/失败的成员 → error 结果（不 throw）', async () => {
    const { call } = await setup()
    const r = await call('wake_member', { name: 'nobody', prompt: 'x' })
    expect(r.kind).toBe('error')
  })

  it('list_agents 显示派生 status 与未读数（唤醒决策依据）', async () => {
    const { call } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'w', prompt: 'p' })
    await call('send_message', { target: 'w', content: '有消息' })
    const r = await call('list_agents', {})
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('idle')   // 跑完 = 空闲可唤醒
    expect(text).toMatch(/1 条未读/)
  })
})

describe('后台成员（run_in_background + task_list 成员明细）', () => {
  it('后台 spawn → 立即返回；task_list 随后可查产出', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const log = await tempLog()
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async () => { await gate; return '后台产出' },
    })
    const tools = createTeamTools({ service, caller: LEAD_NAME, depth: 0 })
    const spawn = tools.find((t) => t.name === 'spawn_teammate')!
    const taskList = createTaskListTool({ members: service })

    const t0 = Date.now()
    const r = await spawn.run({ description: '职责', name: 'bg', prompt: 'p', run_in_background: true })
    expect(Date.now() - t0).toBeLessThan(200) // 不阻塞
    expect(r.kind).toBe('success')
    expect(String(r.kind === 'success' ? r.output : '')).toContain('后台运行中')

    // 还在跑
    const mid = await taskList.run({ task: 'member:bg' })
    expect(String(mid.kind === 'success' ? mid.output : '')).toContain('仍在运行')

    release()
    // 等完成（确定性轮询）
    const t1 = Date.now()
    while (Date.now() - t1 < 2000) {
      const rr = service.getMemberResult('bg')
      if (rr && rr.status !== 'running') break
      await new Promise((res) => setImmediate(res))
    }
    const done = await taskList.run({ task: 'member:bg' })
    expect(String(done.kind === 'success' ? done.output : '')).toContain('后台产出')
  })

  it('未用后台派过的成员 → task_list（成员明细）如实说无记录', async () => {
    const { call, service } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'sync', prompt: 'p' })
    // 查询已归一到 task_list（成员来源注入 service）；同步成员没有「后台运行」记录 → 如实说
    const r = await createTaskListTool({ members: service }).run({ task: 'member:sync' })
    expect(String(r.kind === 'success' ? r.output : '')).toContain('没有后台任务记录')
  })

  it('task_list 不带参数不是错误：列出全部（空则明说）', async () => {
    const { service } = await setup()
    const r = await createTaskListTool({ members: service }).run({})
    expect(r.kind).toBe('success')
    expect(String(r.kind === 'success' ? r.output : '')).toBe('(当前没有异步任务)')
  })
})

describe('输入长度上限（审计 V5/T7：此前只判非空，超长可无限写日志）', () => {
  it('name 超 64 字符 → error（对齐 dsh roster.ts:453）', async () => {
    const { call } = await setup()
    const r = await call('spawn_teammate', { description: '职责', name: 'a'.repeat(65), prompt: 'p' })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/64|过长|长度/i)
  })

  it('name 恰好 64 字符 → 通过（边界）', async () => {
    const { call } = await setup()
    const r = await call('spawn_teammate', { description: '职责', name: 'a'.repeat(64), prompt: 'p' })
    expect(r.kind).toBe('success')
  })

  it('subject 超 200 字符 → error（对齐 dsh task-board.ts:62）', async () => {
    const { call } = await setup()
    const r = await call('team_task_create', { description: '任务细节', subject: 'x'.repeat(201) })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/200|过长|长度/i)
  })

  it('prompt 超 16384 字符 → error（防超长文本无限写日志）', async () => {
    const { call } = await setup()
    const r = await call('spawn_teammate', { description: '职责', name: 'x', prompt: 'p'.repeat(16_385) })
    expect(r.kind).toBe('error')
  })

  it('消息内容超 65536 字符 → error（对齐 dsh maxMessageBytes）', async () => {
    const { call } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'a', prompt: 'p' })
    const r = await call('send_message', { target: 'a', content: 'x'.repeat(65_537) })
    expect(r.kind).toBe('error')
  })

  it('非空但纯空白 → error（trim 后为空）', async () => {
    const { call } = await setup()
    const r = await call('spawn_teammate', { description: '职责', name: '   ', prompt: 'p' })
    expect(r.kind).toBe('error')
  })
})

describe('dismiss_member 工具（临时 team 用完就散）', () => {
  it('释放成员 → 名字与配额回收（同名可重建，且**在模型面真可见**）', async () => {
    const { call, service } = await setup()
    await call('spawn_teammate', { description: '职责', name: '查bug-1', prompt: 'p' })
    expect(service.getRoster()).toHaveLength(1)
    const r = await call('dismiss_member', { name: '查bug-1' })
    expect(r.kind).toBe('success')
    expect(service.getRoster()).toHaveLength(0) // 额度回收
    // 同名可重建（这是「散伙」的意义）
    const r2 = await call('spawn_teammate', { description: '职责', name: '查bug-1', prompt: 'p' })
    expect(r2.kind).toBe('success')
    // **新身份真进了投影**（此前按名建索引 → 被当墓碑复活拒收，roster 空而工具却报成功）
    expect(service.getRoster().map((m) => m.id)).toEqual(['mem-2'])
    expect(service.getProjectionFailures()).toEqual([])
    const listed = await call('list_agents', {})
    expect(String(listed.kind === 'success' ? listed.output : '')).toContain('查bug-1')
  })

  it('缺 name / 未知成员 → error 结果（不 throw）', async () => {
    const { call } = await setup()
    expect((await call('dismiss_member', {})).kind).toBe('error')
    expect((await call('dismiss_member', { name: 'nobody' })).kind).toBe('error')
  })

  it('**额度回收可验证**：maxMembers=2 下反复「建→散」不爆', async () => {
    const log = await tempLog()
    const service = new TeamService(log, { maxMembers: 2, appendEvent: makeAnnotator(log), spawnPeer: async () => 'ok' })
    const tools = createTeamTools({ service, caller: LEAD_NAME, depth: 0 })
    const call = async (n: string, i: Record<string, unknown>) => tools.find((t) => t.name === n)!.run(i)
    for (let round = 1; round <= 5; round++) {
      await call('spawn_teammate', { description: '职责', name: `a${round}`, prompt: 'p' })
      await call('spawn_teammate', { description: '职责', name: `b${round}`, prompt: 'p' })
      expect((await call('spawn_teammate', { description: '职责', name: `c${round}`, prompt: 'p' })).kind).toBe('error') // 满了
      await call('dismiss_member', { name: `a${round}` })
      await call('dismiss_member', { name: `b${round}` })
    }
    expect(service.getRoster()).toHaveLength(0)
  })
})

describe('wait_agent（等后台成员，决策 17）', () => {
  it('等指定后台成员 → 返回其产出', async () => {
    const { call } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'auditor', prompt: '查 bug', run_in_background: true })
    const r = await call('wait_agent', { name: 'auditor' })
    const text = String(r.kind === 'success' ? r.output : '')
    expect(r.kind).toBe('success')
    expect(text).toContain('auditor 已完成')
    expect(text).toContain('ok') // setup 的 spawnPeer 桩返回 'ok'
  })

  it('不传 name → 等任一后台成员（one-shot waiter）', async () => {
    const { call } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'a', prompt: 'p', run_in_background: true })
    const r = await call('wait_agent', {})
    const text = String(r.kind === 'success' ? r.output : '')
    expect(r.kind).toBe('success')
    expect(text).toContain('已完成')
  })

  it('无后台成员 → 明确告知（不阻塞、不谎报）', async () => {
    const { call } = await setup()
    const r = await call('wait_agent', {})
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('没有正在后台运行的成员')
  })

  it('未知成员 → error 结果（不静默返回 idle）', async () => {
    const { call } = await setup()
    const r = await call('wait_agent', { name: 'nobody' })
    expect(r.kind).toBe('error')
  })
})

describe('list_agents 显示 kind（TODO P2）', () => {
  it('临时成员标「用完可 dismiss」、议会席位标「常驻勿释放」', async () => {
    const { call, service } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'borrow-1', prompt: 'p' })
    // 席位不暴露给 spawn_teammate（只有 council 能建，防 LLM 烧席位配额）——经 service 直建
    await service.spawnTeammate({ name: '元始天尊', prompt: 'p', kind: 'seat' }, { caller: LEAD_NAME })
    const r = await call('list_agents', {})
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('borrow-1（idle（空闲，可唤醒），临时成员')
    expect(text).toContain('元始天尊（idle（空闲，可唤醒），议会席位')
  })
})

describe('team_task_list 过滤 + 分页（决策 18）', () => {
  async function seeded(call: (n: string, i: Record<string, unknown>) => Promise<{ kind: string; output?: unknown; message?: string }>) {
    await call('spawn_teammate', { description: '职责', name: 'r1', prompt: 'p' })
    await call('team_task_create', { description: '任务细节', subject: '未认领' })
    await call('team_task_create', { description: '任务细节', subject: '已认领' })
    await call('team_task_update', { taskId: 'task-2', action: 'claim', expectedRevision: 1 })
  }

  it('status 过滤只看想看的（不再拉整表）', async () => {
    const { call } = await setup()
    await seeded(call)
    const r = await call('team_task_list', { status: 'in_progress' })
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('已认领')
    expect(text).not.toContain('未认领')
  })

  it('ready=true 只列可认领项（前置未完成的被滤掉）', async () => {
    const { call } = await setup()
    await call('team_task_create', { description: '任务细节', subject: '前置' })
    await call('team_task_create', { description: '任务细节', subject: '后置', blockedBy: ['task-1'] })
    const r = await call('team_task_list', { ready: true })
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('前置')
    expect(text).not.toContain('后置')
    expect(text).toContain('就绪可认领')
  })

  it('分页：limit 生效 + hasMore 提示 offset 翻页', async () => {
    const { call } = await setup()
    for (let i = 0; i < 5; i += 1) await call('team_task_create', { description: '任务细节', subject: `t${i}` })
    const r = await call('team_task_list', { limit: 2 })
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('显示 2/5 条')
    expect(text).toContain('offset=2')
  })

  it('过滤无命中 → 明确告知（不假装任务板为空）', async () => {
    const { call } = await setup()
    await call('team_task_create', { description: '任务细节', subject: 'a' })
    const r = await call('team_task_list', { status: 'completed' })
    expect(r.kind).toBe('success')
    expect(String(r.kind === 'success' ? r.output : '')).toContain('没有匹配')
  })
})

describe('interrupt_agent（仅 Lead；决策 19）', () => {
  /** 挂住的桩：不 abort 就永不返回。 */
  const hanging = (_n: string, _p: string, _c: 'fresh' | 'fork', _m?: string, signal?: AbortSignal) =>
    new Promise<string>((_resolve, reject) => {
      const fail = (): void => reject(new Error('aborted'))
      if (signal?.aborted) fail()
      else signal?.addEventListener('abort', fail)
    })

  it('中断在跑的后台成员 → success（叫停成功）', async () => {
    const { call } = await setup({ spawnPeer: hanging })
    await call('spawn_teammate', { description: '职责', name: 'slow', prompt: 'p', run_in_background: true })
    const r = await call('interrupt_agent', { name: 'slow' })
    expect(r.kind).toBe('success')
    expect(String(r.kind === 'success' ? r.output : '')).toContain('已中断')
  })

  it('**成员越权 → error**（控制面仅 Lead）', async () => {
    const { call, service } = await setup({ spawnPeer: hanging })
    await call('spawn_teammate', { description: '职责', name: 'slow', prompt: 'p', run_in_background: true })
    // 同一 service 上以成员身份再组工具集（peer 看不到 spawn_teammate，但看得到 interrupt_agent）
    const peerTools = createTeamTools({ service, caller: 'peer1', depth: 1 })
    const interrupt = peerTools.find((t) => t.name === 'interrupt_agent')!
    const r = await interrupt.run({ name: 'slow' })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/只有 Team Lead/)
  })

  it('未在运行 → error 结果（不静默）', async () => {
    const { call } = await setup()
    await call('spawn_teammate', { description: '职责', name: 'idle-one', prompt: 'p' })
    const r = await call('interrupt_agent', { name: 'idle-one' })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/未在运行/)
  })

  it('未知成员 / 缺 name → error 结果', async () => {
    const { call } = await setup()
    expect((await call('interrupt_agent', { name: 'nobody' })).kind).toBe('error')
    expect((await call('interrupt_agent', {})).kind).toBe('error')
  })
})

describe('任务 description（subject 标题 / description 细节，对齐 dsh）+ team_task_get', () => {
  it('create：**description 必填**（缺/空白/超长 → error）', async () => {
    const { call } = await setup()
    expect((await call('team_task_create', { subject: 's' })).kind).toBe('error')
    expect((await call('team_task_create', { subject: 's', description: '   ' })).kind).toBe('error')
    expect((await call('team_task_create', { subject: 's', description: 'x'.repeat(16_385) })).kind).toBe('error')
    const ok = await call('team_task_create', { subject: 's', description: '细节' })
    expect(ok.kind).toBe('success')
  })

  it('team_task_get：读**完整** description（列表里是截断的）', async () => {
    const { call } = await setup()
    const long = 'D'.repeat(300)
    await call('team_task_create', { subject: 's', description: long })
    const listed = await call('team_task_list', {})
    const listText = String(listed.kind === 'success' ? listed.output : '')
    expect(listText).toContain('截断') // 列表截断
    const got = await call('team_task_get', { taskId: 'task-1' })
    const text = String(got.kind === 'success' ? got.output : '')
    expect(text).toContain(long) // 全文
    expect(text).toContain('revision=1')
  })

  it('team_task_get：未知任务 → error；缺 taskId → error', async () => {
    const { call } = await setup()
    expect((await call('team_task_get', { taskId: 'nope' })).kind).toBe('error')
    expect((await call('team_task_get', {})).kind).toBe('error')
  })

  it('edit：可改 description（三者至少给一）', async () => {
    const { call, service } = await setup()
    await call('team_task_create', { subject: 's', description: '旧细节' })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'edit', expectedRevision: 1, description: '新细节' })
    expect(r.kind).toBe('success')
    expect(service.getTaskBoard()[0]!.description).toBe('新细节')
    // 只给 description 也合法（至少给一项）
    expect((await call('team_task_update', { taskId: 'task-1', action: 'edit', expectedRevision: 2 })).kind).toBe('error')
  })
})

describe('成员失败原因可见（对齐 dsh roster diagnostics）', () => {
  it('list_agents 显示失败成员的原因（不只是「失败了」）', async () => {
    const { call } = await setup({
      spawnPeer: async () => {
        throw new Error('prompt 未落盘')
      },
    })
    await call('spawn_teammate', { description: '职责', name: 'bad', prompt: 'p' }).catch(() => undefined)
    const r = await call('list_agents', {})
    const text = String(r.kind === 'success' ? r.output : '')
    expect(text).toContain('bad')
    expect(text).toContain('失败原因：')
    expect(text).toContain('prompt 未落盘')
  })
})

describe('成员 description（对齐 dsh spawn_teammate.description ≤200）', () => {
  it('**必填**（缺/空白/超长 → error），并在 list_agents 显示为「职责」', async () => {
    const { call } = await setup()
    expect((await call('spawn_teammate', { name: 'w', prompt: 'p' })).kind).toBe('error')
    expect((await call('spawn_teammate', { name: 'w', description: '   ', prompt: 'p' })).kind).toBe('error')
    expect((await call('spawn_teammate', { name: 'w', description: 'x'.repeat(201), prompt: 'p' })).kind).toBe('error')
    const ok = await call('spawn_teammate', { name: 'w', description: '查 bug 的临时工', prompt: 'p' })
    expect(ok.kind).toBe('success')
    const listed = await call('list_agents', {})
    expect(String(listed.kind === 'success' ? listed.output : '')).toContain('职责：查 bug 的临时工')
  })
})

describe('task_report（决策 13：回执）+ 完成门 + 义务', () => {
  it('回执 → 可完成；taskGet 显示回执与义务', async () => {
    const { call, service } = await setup()
    await call('team_task_create', { subject: 'a', description: '细节', obligations: ['npm run check'] })
    await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    const rep = await call('task_report', {
      taskId: 'task-1',
      status: 'completed',
      summary: '改完了',
      evidence: [{ command: 'npm run check', exitCode: 0 }],
      metrics: { toolUses: 3, durationMs: 1000 },
    })
    expect(rep.kind).toBe('success')
    await call('team_task_update', { taskId: 'task-1', action: 'complete', expectedRevision: 2 })
    expect(service.getTaskBoard()[0]!.status).toBe('completed')
    const got = await call('team_task_get', { taskId: 'task-1' })
    const text = String(got.kind === 'success' ? got.output : '')
    expect(text).toContain('义务: "npm run check"')
    expect(text).toContain('最近回执: [completed]')
    expect(text).toContain('改完了')
  })

  it('**义务未覆盖 → complete 被拒**，回执回包里就提醒（模型能自己纠）', async () => {
    const { call } = await setup()
    await call('team_task_create', { subject: 'a', description: 'd', obligations: ['npm run check'] })
    await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    const rep = await call('task_report', { taskId: 'task-1', status: 'completed', summary: 'ok' })
    expect(String(rep.kind === 'success' ? rep.output : '')).toMatch(/义务未通过|仍未通过/)
    const done = await call('team_task_update', { taskId: 'task-1', action: 'complete', expectedRevision: 2 })
    expect(done.kind).toBe('error')
    expect(String(done.kind === 'error' ? done.message : '')).toMatch(/义务未通过/)
  })

  it('缺少成功回执 → complete 被拒（服务要求先交结论）', async () => {
    const { call } = await setup()
    await call('team_task_create', { subject: 'a', description: 'd' })
    await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    const r = await call('team_task_update', { taskId: 'task-1', action: 'complete', expectedRevision: 2 })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/缺少成功回执/)
  })

  it('task_report 参数校验：非法 status / 空 summary / 形状不对的 evidence → error', async () => {
    const { call } = await setup()
    await call('team_task_create', { subject: 'a', description: 'd' })
    await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    expect((await call('task_report', { taskId: 'task-1', status: 'nope', summary: 'x' })).kind).toBe('error')
    expect((await call('task_report', { taskId: 'task-1', status: 'completed', summary: '  ' })).kind).toBe('error')
    expect((await call('task_report', { taskId: 'task-1', status: 'completed', summary: 'x', evidence: [{ command: 'c' }] })).kind).toBe('error')
    // metrics 是**可选**（不传合法）
    expect((await call('task_report', { taskId: 'task-1', status: 'completed', summary: 'x' })).kind).toBe('success')
  })

  it('failed 回执可查（reconvene 的输入）——但不解锁完成', async () => {
    const { call, service } = await setup()
    await call('team_task_create', { subject: 'a', description: 'd' })
    await call('team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    await call('task_report', { taskId: 'task-1', status: 'failed', summary: '没跑通', error: 'exit 1' })
    const r = service.latestTaskResult('task-1')!
    expect(r).toMatchObject({ status: 'failed', error: 'exit 1' })
    expect((await call('team_task_update', { taskId: 'task-1', action: 'complete', expectedRevision: 2 })).kind).toBe('error')
  })
})
