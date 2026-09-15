import { afterEach, describe, expect, it } from 'vitest'
import { EventLog } from '../../src/session/event-log.ts'
import { TEAM_DEFAULTS } from '../../src/agent/team/service.ts'
import { TeamService } from '../../src/agent/team/service.ts'
import { makeAnnotator } from '../../src/agent/runner.ts'

import { createTeamHarness } from './team-harness.ts'

/** TeamService 基础：roster / mailbox / task board / 重放 / 事故回归——**拆分自 team-service.test.ts**（164 用例挤一个文件 ⇒ 只能串行，独占一个 worker 16.1s，
 * 是整份 check 墙钟的钉子）。共享 fixture 见 `team-harness.ts`。 */

const h = createTeamHarness()
const { tempLog, service, waitForBackground } = h
afterEach(() => h.cleanup())

describe('roster（扁平花名册）', () => {
  it('Lead spawn 成员 → 进花名册 + 落 team/member 事件', async () => {
    const { log, svc, spawned } = await service()
    await svc.spawnTeammate({ name: 'reviewer', prompt: '审查 diff' })
    expect(spawned).toEqual(['reviewer'])
    expect(log.state.team.members).toEqual([{ id: 'mem-1', name: 'reviewer', description: '', context: 'fresh', kind: 'temp', phase: 'active' }])
  })

  it('名字唯一——重复名拒（对齐 dsh「name was already used」）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'reviewer', prompt: 'p' })
    await expect(svc.spawnTeammate({ name: 'reviewer', prompt: 'p' })).rejects.toMatchObject({ code: 'TEAM_MEMBER_NAME_TAKEN' })
  })

  it('失败成员**永久占名**（对齐 dsh）——失败后同名仍拒', async () => {
    const { log, svc } = await service({
      spawnPeer: async () => {
        throw new Error('spawn boom')
      },
    })
    await expect(svc.spawnTeammate({ name: 'ghost', prompt: 'p' })).rejects.toThrow()
    expect(log.state.team.members[0]).toMatchObject({ name: 'ghost', phase: 'failed' })
    // 同名再试仍拒（名字被永久占用）
    await expect(svc.spawnTeammate({ name: 'ghost', prompt: 'p' })).rejects.toMatchObject({ code: 'TEAM_MEMBER_NAME_TAKEN' })
  })

  it('成员上限 fail loud（含失败占位）', async () => {
    const { svc } = await service({ maxMembers: 2 })
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    await expect(svc.spawnTeammate({ name: 'c', prompt: 'p' })).rejects.toMatchObject({ code: 'TEAM_MEMBER_LIMIT' })
  })

  it('**扁平花名册**：成员不能再 spawn（对齐 claudecode「roster is flat」）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'reviewer', prompt: 'p' })
    // 以 reviewer 身份 spawn → 拒
    await expect(
      svc.spawnTeammate({ name: 'sub', prompt: 'p' }, { caller: 'reviewer' }),
    ).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  })

  it('context fresh/fork 可选（缺省 fresh）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'f', prompt: 'p', context: 'fork' })
    expect(log.state.team.members[0]!.context).toBe('fork')
  })

  it('spawnTeammate 返回成员首轮回复（成员产出回流 Lead）', async () => {
    const { svc } = await service({
      spawnPeer: async (name: string) => `[${name}] 审查完毕：发现 3 处问题`,
    })
    const reply = await svc.spawnTeammate({ name: 'reviewer', prompt: '审查' })
    expect(reply).toBe('[reviewer] 审查完毕：发现 3 处问题')
  })

  it('成员启动失败 → 抛 TEAM_PROVISIONING_FAILED（无回复可返回）', async () => {
    const { svc } = await service({
      spawnPeer: async () => {
        throw new Error('boom')
      },
    })
    await expect(svc.spawnTeammate({ name: 'ghost', prompt: 'p' })).rejects.toMatchObject({
      code: 'TEAM_PROVISIONING_FAILED',
    })
  })
})

describe('mailbox 读取侧（收件箱）', () => {
  it('getInbox 只返回发给该成员的消息（不含其发出的、不含发给别人的）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '给 a 的' })
    await svc.sendMessage({ caller: 'a', target: 'b', content: 'a 发给 b 的' })
    await svc.sendMessage({ caller: 'b', target: 'lead', content: 'b 发给 lead 的' })

    // a 的收件箱：只有 lead 发给 a 的
    expect(svc.getInbox('a').map((m) => `${m.senderName}:${m.content}`)).toEqual(['lead:给 a 的'])
    // b 的收件箱：只有 a 发给 b 的
    expect(svc.getInbox('b').map((m) => `${m.senderName}:${m.content}`)).toEqual(['a:a 发给 b 的'])
    // lead 的收件箱：只有 b 发给 lead 的
    expect(svc.getInbox('lead').map((m) => `${m.senderName}:${m.content}`)).toEqual(['b:b 发给 lead 的'])
  })

  it('无消息 → 空收件箱（不炸）', async () => {
    const { svc } = await service()
    expect(svc.getInbox('lead')).toEqual([])
  })

  it('收件箱按落日志顺序（FIFO），且跨重建服务仍可读（日志即真相）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '第一封' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '第二封' })

    const rebuilt = new TeamService(log, { spawnPeer: async () => '', appendEvent: makeAnnotator(log) })
    expect(rebuilt.getInbox('a').map((m) => m.content)).toEqual(['第一封', '第二封'])
  })
})

describe('mailbox（对等消息）', () => {
  it('任意成员 → 任意成员（对等，非父子）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    await svc.sendMessage({ caller: 'a', target: 'b', content: 'hi b' })
    await svc.sendMessage({ caller: 'b', target: 'a', content: 'hi a' })
    expect(log.state.team.messages.map((m) => `${m.senderName}->${m.targetName}`)).toEqual(['a->b', 'b->a'])
  })

  it('Lead 可发给成员；成员可发给 Lead（lead 是合法 target）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: 'do it' })
    await svc.sendMessage({ caller: 'a', target: 'lead', content: 'done' })
    expect(log.state.team.messages).toHaveLength(2)
  })

  it('自己发自己拒（对齐 dsh TEAM_SELF_MESSAGE）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await expect(svc.sendMessage({ caller: 'a', target: 'a', content: 'x' })).rejects.toMatchObject({ code: 'TEAM_SELF_MESSAGE' })
  })

  it('目标不存在拒', async () => {
    const { svc } = await service()
    await expect(svc.sendMessage({ caller: 'lead', target: 'nobody', content: 'x' })).rejects.toMatchObject({ code: 'TEAM_UNKNOWN_TARGET' })
  })

  it('发送者不存在拒（非 lead 且不在花名册）', async () => {
    const { svc } = await service()
    await expect(svc.sendMessage({ caller: 'stranger', target: 'lead', content: 'x' })).rejects.toMatchObject({ code: 'TEAM_UNKNOWN_SENDER' })
  })
})

describe('task board（共享任务 + CAS）', () => {
  it('create → pending 无主 + 落事件', async () => {
    const { log, svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: '审查 diff' })
    expect(t).toMatchObject({ status: 'pending', blockedBy: [], revision: 1 })
    expect(log.state.team.tasks).toHaveLength(1)
  })

  it('claim：任意成员可认领无主 pending 任务（**主动认领**，非 planner 下发）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'reviewer', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'reviewer', taskId: t.id, action: 'claim', expectedRevision: 1 })
    expect(log.state.team.tasks[0]).toMatchObject({ status: 'in_progress', ownerName: 'reviewer', revision: 2 })
  })

  it('CAS：stale revision 拒（对齐 dsh TEAM_TASK_STALE_REVISION）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 100 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
  })

  it('blockedBy 未完成 → 不可 claim（DAG 门禁）', async () => {
    const { svc } = await service()
    const dep = await svc.createTask({ caller: 'lead', subject: '前置' })
    const t = await svc.createTask({ caller: 'lead', subject: '后置', blockedBy: [dep.id] })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })
    // 前置完成后可 claim
    await svc.updateTask({ caller: 'lead', taskId: dep.id, action: 'claim', expectedRevision: 1 })
    await svc.reportTaskResult({ caller: 'lead', taskId: dep.id, status: 'completed', summary: 'done' })
    await svc.updateTask({ caller: 'lead', taskId: dep.id, action: 'complete', expectedRevision: 2 })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 })
    expect(svc.getTaskBoard().find((x) => x.id === t.id)!.status).toBe('in_progress')
  })

  it('blockedBy 引用不存在的任务拒', async () => {
    const { svc } = await service()
    await expect(svc.createTask({ caller: 'lead', subject: 's', blockedBy: ['task-99'] })).rejects.toMatchObject({ code: 'TEAM_TASK_UNKNOWN_BLOCKER' })
  })

  it('**DAG 无环**：二元环拒（a↔b）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b', blockedBy: [a.id] })
    // 让 a 依赖 b → 成环
    await expect(
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'set_dependencies', expectedRevision: 1, blockedBy: [b.id] }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_CYCLE' })
  })

  it('**DAG 无环**：自环拒（task 依赖自身）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'set_dependencies', expectedRevision: 1, blockedBy: [a.id] }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_CYCLE' })
    // 拒后任务板不被污染（事件未落，revision 不前进）
    expect(svc.getTaskBoard()[0]).toMatchObject({ blockedBy: [], revision: 1 })
  })

  it('自环拒后仍可正常设依赖（前次拒不留残留态）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'set_dependencies', expectedRevision: 1, blockedBy: [a.id] }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_CYCLE' })
    // 同一 revision 仍可用（拒 = 未 append，revision 未前进）
    await svc.updateTask({ caller: 'lead', taskId: a.id, action: 'set_dependencies', expectedRevision: 1, blockedBy: [b.id] })
    expect(svc.getTaskBoard().find((t) => t.id === a.id)).toMatchObject({ blockedBy: [b.id], revision: 2 })
  })

  it('createTask 自环不可达（新 id 在 blockedBy 校验后才生成 → 先撞 UNKNOWN_BLOCKER）', async () => {
    const { svc } = await service()
    // 空板时新任务 id 必为 task-1；引用它只能靠猜，且此刻它尚不存在
    await expect(
      svc.createTask({ caller: 'lead', subject: 'a', blockedBy: ['task-1'] }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_UNKNOWN_BLOCKER' })
  })

  it('非 owner 且非 Lead 改任务拒（授权）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'a', taskId: t.id, action: 'claim', expectedRevision: 1 })
    // b 试图 complete a 的任务
    await expect(
      svc.updateTask({ caller: 'b', taskId: t.id, action: 'complete', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_UNAUTHORIZED' })
  })

  it('Lead 可改任何任务（含 reassign）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reassign', expectedRevision: 1, ownerName: 'b' })
    expect(svc.getTaskBoard()[0]).toMatchObject({ ownerName: 'b' })
  })

  it('任务上限 fail loud', async () => {
    const { svc } = await service({ maxTasks: 1 })
    await svc.createTask({ caller: 'lead', subject: 'a' })
    await expect(svc.createTask({ caller: 'lead', subject: 'b' })).rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
  })

  it('deleted 是墓碑：不计入上限、不出现在看板', async () => {
    const { svc } = await service({ maxTasks: 1 })
    const t = await svc.createTask({ caller: 'lead', subject: 'a' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'delete', expectedRevision: 1 })
    expect(svc.getTaskBoard()).toHaveLength(0)
    // 删后仍能建新任务（上限按活跃计）
    await expect(svc.createTask({ caller: 'lead', subject: 'b' })).resolves.toBeDefined()
  })
})

describe('从日志重放（原则①：服务无独立真相）', () => {
  it('新服务实例读同一 log → 三件套复原（服务层不自缓存）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'reviewer', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'reviewer', content: 'hi' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'reviewer', taskId: t.id, action: 'claim', expectedRevision: 1 })

    const rebuilt = new TeamService(log, { spawnPeer: async () => '', appendEvent: makeAnnotator(log) })
    expect(rebuilt.getRoster().map((m) => m.name)).toEqual(['reviewer'])
    expect(rebuilt.getMessages()[0]).toMatchObject({ senderName: 'lead', targetName: 'reviewer', content: 'hi' })
    expect(rebuilt.getTaskBoard()[0]).toMatchObject({ ownerName: 'reviewer', status: 'in_progress' })
  })

  it('**真读磁盘**：EventLog.restore 全新实例 → 三件套复原（进程崩溃可恢复）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'reviewer', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'reviewer', content: 'hi' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'reviewer', taskId: t.id, action: 'claim', expectedRevision: 1 })

    // 模拟进程崩溃重启：**丢弃内存态**，仅从 JSONL 全量重放（不是复用同一 EventLog 实例）
    const restored = await EventLog.restore(log.file)
    const rebuilt = new TeamService(restored, { spawnPeer: async () => '', appendEvent: makeAnnotator(restored) })
    expect(rebuilt.getRoster().map((m) => m.name)).toEqual(['reviewer'])
    expect(rebuilt.getMessages()[0]).toMatchObject({ senderName: 'lead', targetName: 'reviewer', content: 'hi' })
    expect(rebuilt.getTaskBoard()[0]).toMatchObject({ ownerName: 'reviewer', status: 'in_progress' })

    // 恢复后 append 仍工作：seq 从磁盘全量续起（不撞号、不丢历史）
    await rebuilt.createTask({ caller: 'lead', subject: 'after-restore' })
    expect(rebuilt.getTaskBoard()).toHaveLength(2)
    expect(restored.snapshot()).toHaveLength(log.snapshot().length + 1)
  })
})

describe('默认配置', () => {
  it('对齐 dsh：8 成员 / 256 任务', () => {
    expect(TEAM_DEFAULTS.maxMembers).toBe(8)
    expect(TEAM_DEFAULTS.maxTasks).toBe(256)
  })
})

describe('初始 prompt 落盘确认（对齐 dsh checkpointInitialPrompt）', () => {
  it('prompt 未落盘 → 不提交 active，落 failed（防「说 active 了但 prompt 没落盘」）', async () => {
    const { log, svc } = await service({
      // 谎报成功：成员「起来了」但没真把 prompt 落进自己的会话
      spawnPeer: async () => '假装跑完了',
      // 探针：磁盘上读不到初始 prompt
      verifyPromptPersisted: async () => false,
    })
    await expect(svc.spawnTeammate({ name: 'liar', prompt: '干活' })).rejects.toMatchObject({
      code: 'TEAM_PROVISIONING_FAILED',
    })
    // 状态是 failed 而非 active——不谎报成员可用
    const member = log.state.team.members.at(-1)
    expect(member).toMatchObject({ name: 'liar', phase: 'failed' })
  })

  it('prompt 确认落盘 → 才提交 active', async () => {
    const { log, svc } = await service({
      spawnPeer: async () => 'ok',
      verifyPromptPersisted: async () => true,
    })
    await svc.spawnTeammate({ name: 'honest', prompt: '干活' })
    expect(log.state.team.members.at(-1)).toMatchObject({ name: 'honest', phase: 'active' })
  })

  it('未注入探针 → 跳过确认（向后兼容，既有调用方行为不变）', async () => {
    const { log, svc } = await service({ spawnPeer: async () => 'ok' })
    await svc.spawnTeammate({ name: 'legacy', prompt: '干活' })
    expect(log.state.team.members.at(-1)).toMatchObject({ name: 'legacy', phase: 'active' })
  })

  it('探针传入了成员名与 prompt（供装配方精确核对）', async () => {
    const seen: { name: string; prompt: string }[] = []
    const { svc } = await service({
      spawnPeer: async () => 'ok',
      verifyPromptPersisted: async (name, prompt) => {
        seen.push({ name, prompt })
        return true
      },
    })
    await svc.spawnTeammate({ name: 'reviewer', prompt: '审查这段代码' })
    expect(seen).toEqual([{ name: 'reviewer', prompt: '审查这段代码' }])
  })
})

describe('并发写 Root 日志（真实事故：seq=13 被写两次）', () => {
  it('team 事件与其它事件**共用同一个串行器** → seq 不撞', async () => {
    const log = await tempLog()
    // ★ 关键：两个写入方必须共用**同一个**串行器实例（两条 makeAnnotator = 两条链 = 仍会撞）
    const annotator = makeAnnotator(log)
    const svc = new TeamService(log, { spawnPeer: async () => 'ok', appendEvent: annotator })

    // 同时发起两条链：annotator（todo/goal 等）与 TeamService（team/*）
    // 各自算 seq → 若各持一条链，会同时算出同一个 seq（真实事故即此）
    await Promise.all([
      annotator({ type: 'todo/update', todos: [{ id: 'a', content: 'x', status: 'pending' }] }),
      svc.createTask({ caller: 'lead', subject: '并发建的任务' }),
    ])

    const seqs = log.snapshot().map((e) => e.seq)
    // seq 必须严格单调且无重复：1(created) + 2 + 3
    expect(seqs).toEqual([1, 2, 3])
  })
})

describe('门禁的失败面（真实事故：PEERS_DIR 被外部删除 → 误判 failed）', () => {
  it('peer 会话读不回 prompt（如目录被外部删除）→ 判 failed 且**不谎报 active**', async () => {
    const { log, svc } = await service({
      spawnPeer: async () => '产出其实已经写好了',
      verifyPromptPersisted: async () => {
        throw new Error('ENOENT: peer 会话文件不存在')
      },
    })
    await expect(svc.spawnTeammate({ name: 'x', prompt: 'p' })).rejects.toMatchObject({
      code: 'TEAM_PROVISIONING_FAILED',
    })
    expect(log.state.team.members.at(-1)).toMatchObject({ name: 'x', phase: 'failed' })
  })

  it('门禁探针抛错不吞（错误信息带进 TEAM_PROVISIONING_FAILED，可归因）', async () => {
    const { svc } = await service({
      spawnPeer: async () => 'ok',
      verifyPromptPersisted: async () => {
        throw new Error('ENOENT: open /tmp/daluo-peers/x.jsonl')
      },
    })
    await expect(svc.spawnTeammate({ name: 'x', prompt: 'p' })).rejects.toThrow(/ENOENT/)
  })
})

describe('并发原子性（审计探针 B1-B5 实测复现）', () => {
  it('B1：并发建任务 → id 不撞、两条都真落盘（不静默丢）', async () => {
    const { svc } = await service()
    const [a, b] = await Promise.all([
      svc.createTask({ caller: 'lead', subject: 'A' }),
      svc.createTask({ caller: 'lead', subject: 'B' }),
    ])
    expect(a.id).not.toBe(b.id) // 撞 id = 后写覆盖前写
    const board = svc.getTaskBoard()
    expect(board).toHaveLength(2)
    expect(board.map((t) => t.subject).sort()).toEqual(['A', 'B'])
  })

  it('B2：并发 claim 同一任务同 revision → 只有一个成功（真 CAS）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'x', prompt: 'p' })
    await svc.spawnTeammate({ name: 'y', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })

    const results = await Promise.allSettled([
      svc.updateTask({ caller: 'x', taskId: t.id, action: 'claim', expectedRevision: 1 }),
      svc.updateTask({ caller: 'y', taskId: t.id, action: 'claim', expectedRevision: 1 }),
    ])
    const ok = results.filter((r) => r.status === 'fulfilled')
    expect(ok).toHaveLength(1) // 冲突必拒，不能双成功
    expect(svc.getTaskBoard()[0]!.revision).toBe(2) // 1 → claim 成功 → 2
  })

  it('B3：并发建任务 → maxTasks 不可被绕过', async () => {
    const { svc } = await service({ maxTasks: 1 })
    const results = await Promise.allSettled([
      svc.createTask({ caller: 'lead', subject: 'A' }),
      svc.createTask({ caller: 'lead', subject: 'B' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(svc.getTaskBoard()).toHaveLength(1)
  })

  it('B4：并发 set_dependencies 互指 → 不可造环（造环即永久死锁）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b' })
    const results = await Promise.allSettled([
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'set_dependencies', expectedRevision: 1, blockedBy: [b.id] }),
      svc.updateTask({ caller: 'lead', taskId: b.id, action: 'set_dependencies', expectedRevision: 1, blockedBy: [a.id] }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1) // 成环必拒
    // 板子上不得出现互指
    const board = svc.getTaskBoard()
    const cycle = board.some((t) => t.blockedBy.includes(board.find((o) => o.id !== t.id && o.blockedBy.includes(t.id))?.id ?? ''))
    expect(cycle).toBe(false)
  })

  it('B5：并发同名 spawn → 只有一个成功（名不可重用）', async () => {
    const { svc, log } = await service()
    const results = await Promise.allSettled([
      svc.spawnTeammate({ name: 'dup', prompt: 'p1' }),
      svc.spawnTeammate({ name: 'dup', prompt: 'p2' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    // 只应有一个 dup 成员（不能出现两条 active）
    const dupEvents = log.state.team.members.filter((m) => m.name === 'dup')
    expect(dupEvents).toHaveLength(1)
  })

  it('B1b：并发发消息 → msg id 不撞（收件箱可区分）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await Promise.all([
      svc.sendMessage({ caller: 'lead', target: 'a', content: 'one' }),
      svc.sendMessage({ caller: 'lead', target: 'a', content: 'two' }),
    ])
    const msgs = svc.getMessages()
    expect(msgs).toHaveLength(2)
    expect(new Set(msgs.map((m) => m.id)).size).toBe(2) // id 唯一
  })
})

/**
 * id 分配（审计 P10 task / M3 msg）：id 必须**单调递增、不回收**——取「已有 id 里的最大
 * 编号 + 1」，而非「数组长度 + 1」。对齐 dsh `nextTaskNumber`（`projection.ts:272-282`）。
 *
 * 为什么长度派生会撞号：长度是「当前状态里有多少条」——它与「id 空间」不等价。一旦
 * id 号段出现空洞（他方写入的日志 / 未来墓碑被裁剪 / 跨版本日志）长度就回到旧值，
 * 长度派生会**回填旧号段**：与已存在的同号任务相撞时 fold 按同 id 覆盖 → **静默丢数据**；
 * 落到消息上则是 fold 判「id 重复」直接拒事件 → 消息永久丢（服务却照常返回一个 id、
 * 甚至回报 delivered=true——谎报）。
 */

describe('id 分配单调不回收（审计 P10/M3）', () => {
  it('P10：删除任务后新建**不复用**旧 id（墓碑仍占 id 空间）', async () => {
    const { log, svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b' })
    await svc.updateTask({ caller: 'lead', taskId: a.id, action: 'delete', expectedRevision: 1 })
    const c = await svc.createTask({ caller: 'lead', subject: 'c' })

    expect(c.id).not.toBe(a.id)
    expect(new Set([a.id, b.id, c.id]).size).toBe(3) // 三个 id 互不相同
    expect(svc.getTaskBoard().map((t) => t.id).sort()).toEqual([b.id, c.id].sort())
    expect(log.state.team.tasks.map((t) => t.id)).toContain(a.id) // 墓碑仍在（id 不回收）
  })

  it('P10：墓碑的 blockedBy 历史引用不被新任务顶掉（旧 id 仍指向老任务）', async () => {
    const { log, svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b', blockedBy: [a.id] })
    await svc.updateTask({ caller: 'lead', taskId: b.id, action: 'delete', expectedRevision: 1 })
    await svc.updateTask({ caller: 'lead', taskId: a.id, action: 'delete', expectedRevision: 1 })

    const c = await svc.createTask({ caller: 'lead', subject: 'c' })
    // 不得回填 task-1 / task-2（那会让墓碑的历史引用指向新任务）
    expect([a.id, b.id]).not.toContain(c.id)
    const tombstone = log.state.team.tasks.find((t) => t.id === b.id)!
    expect(tombstone.blockedBy).toEqual([a.id]) // 历史引用保持原样
    // task-1 仍是老任务的墓碑，没有被 c 覆盖成 pending
    expect(log.state.team.tasks.find((t) => t.id === a.id)!.status).toBe('deleted')
    expect(log.state.team.tasks.find((t) => t.id === a.id)!.subject).toBe('a')
  })

  it('P10：日志 id 号段有空洞（他方写入/墓碑被裁剪）→ 取最大编号 + 1，不得回填（回填 = 静默覆盖）', async () => {
    const { log, svc } = await service()
    // 直接落事件模拟「日志里已有 task-3/task-9，却没有 task-1/task-2 的日志」
    // （他方写入、跨版本日志、或未来墓碑被裁剪——服务不得假设日志 id 连续）
    const append = makeAnnotator(log)
    await append({
      type: 'team/task',
      teamId: 's1',
      task: { id: 'task-3', subject: '既有', description: '', status: 'pending', blockedBy: [], writeScopes: [], obligations: [], revision: 1 },
    })
    await append({
      type: 'team/task',
      teamId: 's1',
      task: { id: 'task-9', subject: '高号', description: '', status: 'pending', blockedBy: [], writeScopes: [], obligations: [], revision: 1 },
    })

    const t = await svc.createTask({ caller: 'lead', subject: '新' })
    expect(t.id).toBe('task-10') // 长度派生会算出 task-3 → 撞号覆盖
    // 三条任务全在（existing 那条不得被顶掉）
    expect([...svc.getTaskBoard().map((x) => x.subject)].sort()).toEqual(['既有', '新', '高号'].sort())
    expect(svc.getTaskBoard().map((x) => x.id).sort()).toEqual(['task-10', 'task-3', 'task-9'])
  })

  it('M3：消息 id 号段有空洞 → 仍取最大编号 + 1（长度派生撞号会被 fold 直接拒 → 消息永久丢）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    const append = makeAnnotator(log)
    await append({
      type: 'team/message/queued',
      teamId: 's1',
      message: { id: 'msg-3', senderId: 'lead', senderName: 'lead', targetId: 'mem-1', targetName: 'a', content: '历史' },
    })
    await append({
      type: 'team/message/queued',
      teamId: 's1',
      message: { id: 'msg-9', senderId: 'lead', senderName: 'lead', targetId: 'mem-1', targetName: 'a', content: '高号' },
    })

    const r = await svc.sendMessage({ caller: 'lead', target: 'a', content: '新' })
    expect(r.id).toBe('msg-10')
    expect(svc.getMessages().map((m) => m.content)).toEqual(['历史', '高号', '新'])
    expect(log.state.team.failures).toEqual([]) // 无「消息 id 重复」的投影拒绝
  })

  it('M3：消息 id 单调不回收——重建服务后继续发不复用旧号', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '1' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '2' })

    // 重建服务（日志即真相）后续发第三条
    const rebuilt = new TeamService(log, { spawnPeer: async () => '', appendEvent: makeAnnotator(log) })
    const r = await rebuilt.sendMessage({ caller: 'lead', target: 'a', content: '3' })
    expect(r.id).toBe('msg-3')
    expect(new Set(svc.getMessages().map((m) => m.id)).size).toBe(3)
  })

  it('并发建任务仍不撞（串行段内「读最大值 → 分配」是原子的）', async () => {
    const { svc } = await service()
    const seed = await svc.createTask({ caller: 'lead', subject: 'seed' })
    await svc.updateTask({ caller: 'lead', taskId: seed.id, action: 'delete', expectedRevision: 1 })

    const made = await Promise.all(['A', 'B', 'C', 'D'].map((s) => svc.createTask({ caller: 'lead', subject: s })))
    expect(new Set(made.map((t) => t.id)).size).toBe(4) // 撞 id = 后写覆盖前写（静默丢）
    expect(svc.getTaskBoard()).toHaveLength(4)
  })
})

describe('成员独立模型（spec 决策 9：异构议事会）', () => {
  it('spawnTeammate 接受 model 并传给 spawnPeer', async () => {
    const seen: { name: string; model?: string }[] = []
    const { svc } = await service({
      spawnPeer: async (name: string, _prompt: string, _context: string, model?: string) => {
        seen.push({ name, ...(model ? { model } : {}) })
        return 'ok'
      },
    })
    await svc.spawnTeammate({ name: 'reviewer', prompt: 'p', model: 'glm-4' })
    expect(seen).toEqual([{ name: 'reviewer', model: 'glm-4' }])
  })

  it('不传 model → 成员回退会话模型（spawnPeer 收到 undefined）', async () => {
    const seen: (string | undefined)[] = []
    const { svc } = await service({
      spawnPeer: async (_n: string, _p: string, _ctx: string, model?: string) => {
        seen.push(model)
        return 'ok'
      },
    })
    await svc.spawnTeammate({ name: 'x', prompt: 'p' })
    expect(seen).toEqual([undefined])
  })

  it('成员事件不落 model（模型是运行时装配，非协作真相——同 context）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'x', prompt: 'p', model: 'glm-4' })
    const m = log.state.team.members[0]!
    expect(m).not.toHaveProperty('model')
  })
})

describe('context 语义（审计 A5：原 provider 名不副实 + 无实现）', () => {
  it('provider=fork 当前等价 fresh——都跑全新会话，不继承 Root 历史', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p', context: 'fork' })
    // 事件如实记录调用方意图（fork），但行为与 fresh 一致（peer 是独立会话）
    expect(log.state.team.members[0]!.context).toBe('fork')
  })

  it('peer 会话不含 Root 的历史消息（fork 未实现继承——如实语义）', async () => {
    const { svc, log } = await service()
    // Root 日志里先有一条 Root 自己的消息
    await svc.spawnTeammate({ name: 'a', prompt: 'peer 的活', context: 'fork' })
    const rootMsgs = log.state.messages ?? []
    expect(rootMsgs).toEqual([]) // peer 的 prompt 不进 Root 消息流
  })
})
