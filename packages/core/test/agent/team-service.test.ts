import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { makeAnnotator } from '../../src/agent/runner.ts'
import { TeamService, TEAM_DEFAULTS } from '../../src/agent/team/service.ts'
import type { TeamServiceOptions } from '../../src/agent/team/service.ts'
import { peerLogFile, setPeersDir } from '../../src/agent/team/peer.ts'

/**
 * TeamService（spec/agent-team.md）：三件套纯逻辑——roster（扁平花名册）+ mailbox（对等）+ task board（CAS）。
 * 状态全部落事件日志（原则①），服务本身无独立真相。
 */

const dirs: string[] = []
async function tempLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-team-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  // 建会话（首个事件 seq 1）
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
  return log
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 建服务（可注入 spawnPeer 桩）。 */
async function service(over: Partial<TeamServiceOptions> = {}): Promise<{
  log: EventLog
  svc: TeamService
  spawned: string[]
}> {
  const log = await tempLog()
  const spawned: string[] = []
  const svc = new TeamService(log, {
    spawnPeer: async (name: string) => {
      spawned.push(name)
      return `${name} 干完了`
    },
    appendEvent: makeAnnotator(log), // 与主会话共用同一条串行链
    ...over,
  })
  return { log, svc, spawned }
}


/** 等后台成员跑完（**确定性轮询**，不用 setTimeout 猜时间——避免并发全量跑时飘）。 */
async function waitForBackground(svc: TeamService, name: string, timeoutMs = 2000): Promise<void> {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const r = svc.getMemberResult(name)
    if (r && r.status !== 'running') return
    await new Promise((res) => setImmediate(res))
  }
  throw new Error(`waitForBackground: ${name} 超时未完成`)
}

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

describe('消息投递语义（审计 A3：死信谎报 + 消费确认；决策 27 用 delivered 取代游标）', () => {
  it('目标不在运行 → 仍**入队**（不丢），但不谎报投递（对齐 dsh：只有 queued）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' }) // w 跑完了 = 不在运行
    const r = await svc.sendMessage({ caller: 'lead', target: 'w', content: '再改一处' })
    // 发表面恒为 queued（daluo 无 live steer，不谎报 accepted）；targetRunning 只是观察
    expect(r.status).toBe('queued')
    expect(r.targetRunning).toBe(false)
    // 消息确实落盘了（不静默丢弃）
    expect(svc.getMessages().map((m) => m.content)).toEqual(['再改一处'])
  })

  it('成员在运行中 → 仍是 queued（投递凭证由目标消费时写 delivered，不是发送时）', async () => {
    // 确定性等待（不用 setTimeout——那会让测试在并发全量跑时飘）：
    // spawnPeer 内部发信号，表示「成员已进入运行态」，此时再发消息。
    let entered!: () => void
    const running = new Promise<void>((res) => { entered = res })
    let release!: () => void
    const gate = new Promise<void>((res) => { release = res })

    const { svc } = await service({
      spawnPeer: async (name: string) => {
        if (name === 'busy') {
          entered() // 已进入运行态（running 集合此刻已被标记）
          await gate // 挂住 = 仍在运行
        }
        return 'done'
      },
    })
    const spawnPromise = svc.spawnTeammate({ name: 'busy', prompt: 'p' })
    await running // 确定性同步点：成员确已进入运行态

    const sent = await svc.sendMessage({ caller: 'lead', target: 'busy', content: '中途改方向' })
    expect(sent.status).toBe('queued') // 不谎报 accepted
    expect(sent.targetRunning).toBe(true) // 进程内观察：它在跑

    release()
    await spawnPromise
  })

  it('getInbox 按「已投递」过滤：消费过的不再重复返回（防 context 膨胀/重复执行）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '第一条' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '第二条' })

    // 第一次读：全部
    expect(svc.getInbox('a').map((m) => m.content)).toEqual(['第一条', '第二条'])
    // 标记已读后（游标推进到末尾）
    await svc.markInboxDelivered('a')
    // 再读：空（不重复返回已读的）
    expect(svc.getInbox('a')).toEqual([])

    // 新消息到达 → 只返回新的
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '第三条' })
    expect(svc.getInbox('a').map((m) => m.content)).toEqual(['第三条'])
  })

  it('投递确认按成员独立（a 读了不影响 b）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '给 a' })
    await svc.sendMessage({ caller: 'lead', target: 'b', content: '给 b' })
    await svc.markInboxDelivered('a')
    expect(svc.getInbox('a')).toEqual([])
    expect(svc.getInbox('b').map((m) => m.content)).toEqual(['给 b'])
  })

  it('投递确认跨重建服务仍生效（落日志 = 真相）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '旧的' })
    await svc.markInboxDelivered('a')
    // 重建服务（同一 log）
    const rebuilt = new TeamService(log, { spawnPeer: async () => 'ok', appendEvent: makeAnnotator(log) })
    expect(rebuilt.getInbox('a')).toEqual([])
  })
})

describe('并发 spawn 必须真并行（临界区与执行分离）', () => {
  it('两个成员同时 spawn → 执行区间重叠（不因串行化退化）', async () => {
    // 确定性屏障（不用固定 sleep 窗口）：两个执行体都进入后才放行。
    // 判据不变——「两个 start 都在各自 end 之前」= 执行区间重叠；若实现退化成串行，
    // 第二个执行体永远进不来 → 超时 fail（明确报「疑似串行化」，而非吊死）。
    const order: string[] = []
    let entered = 0
    let release!: () => void
    const bothEntered = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('两个成员未同时进入执行体（疑似串行化退化）')), 2000)
      release = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    const { svc } = await service({
      spawnPeer: async (name: string) => {
        order.push(`${name}:start`)
        entered += 1
        if (entered === 2) release()
        await bothEntered // 等另一个也进入（证明两者同时在跑）
        order.push(`${name}:end`)
        return 'ok'
      },
    })
    await Promise.all([
      svc.spawnTeammate({ name: 'a', prompt: 'p' }),
      svc.spawnTeammate({ name: 'b', prompt: 'p' }),
    ])
    // 真并行 = 两个 start 相邻在各自 end 之前
    expect(order.slice(0, 2).sort()).toEqual(['a:start', 'b:start'])
  })

  it('串行段仍保证校验原子（并发同名 spawn 只有一个成功）', async () => {
    const { svc } = await service()
    const results = await Promise.allSettled([
      svc.spawnTeammate({ name: 'same', prompt: 'p1' }),
      svc.spawnTeammate({ name: 'same', prompt: 'p2' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  })
})

describe('成员状态模型（durable phase + 派生 status，对齐 dsh TeamMemberView）', () => {
  it('跑完的成员 → status=idle（不落盘；phase 仍是 active 的记录）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    const view = svc.getMemberView('w')!
    expect(view.status).toBe('idle') // 跑完 = 空闲可唤醒
    expect(view.phase).toBe('active') // 落盘记录不变（曾 provisioning 成功）
  })

  it('运行中的成员 → status=running', async () => {
    let entered!: () => void
    const running = new Promise<void>((r) => { entered = r })
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const { svc } = await service({
      spawnPeer: async (name: string) => { if (name === 'busy') { entered(); await gate } return 'ok' },
    })
    const p = svc.spawnTeammate({ name: 'busy', prompt: 'p' })
    await running
    expect(svc.getMemberView('busy')!.status).toBe('running')
    release(); await p
  })

  it('failed 成员 → status=failed（不可唤醒）', async () => {
    const { svc } = await service({
      spawnPeer: async () => { throw new Error('boom') },
    })
    await expect(svc.spawnTeammate({ name: 'bad', prompt: 'p' })).rejects.toThrow()
    expect(svc.getMemberView('bad')!.status).toBe('failed')
  })

  it('派生 status 带未读数（唤醒决策依据）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'w', content: '新活' })
    expect(svc.getMemberView('w')!.unread).toBe(1)
  })

  it('listMemberViews 列全部成员（含 status）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    expect(svc.listMemberViews().map((v) => `${v.name}:${v.status}`)).toEqual(['a:idle', 'b:idle'])
  })
})

describe('唤醒成员（wake_member：跑完的成员可接新活）', () => {
  it('唤醒 idle 成员 → 用其已有会话续跑，带上新指令', async () => {
    const seen: { name: string; prompt: string; logFile: string }[] = []
    let logFileOf: (n: string) => string = () => ''
    const { svc } = await service({
      spawnPeer: async (name: string, prompt: string) => {
        seen.push({ name, prompt, logFile: logFileOf(name) })
        return `回复:${prompt}`
      },
    })
    logFileOf = (n: string) => peerLogFile(n)
    await svc.spawnTeammate({ name: 'w', prompt: '第一件活' })
    const reply = await svc.wakeMember({ name: 'w', prompt: '第二件活' })
    expect(reply).toBe('回复:第二件活')
    expect(seen).toHaveLength(2)
    // 同一会话续跑（logFile 不变 = 上下文保留）
    expect(seen[0]!.logFile).toBe(seen[1]!.logFile)
  })

  it('唤醒时自动带上未读消息（不丢协作上下文）', async () => {
    const prompts: string[] = []
    const { svc } = await service({
      spawnPeer: async (_n: string, prompt: string) => { prompts.push(prompt); return 'ok' },
    })
    await svc.spawnTeammate({ name: 'w', prompt: '初始' })
    await svc.sendMessage({ caller: 'lead', target: 'w', content: '追加要求 X' })
    await svc.wakeMember({ name: 'w', prompt: '继续' })
    // 唤醒的 prompt 里应并入未读消息
    expect(prompts[1]).toContain('追加要求 X')
    // 唤醒后未读清零（已消费）
    expect(svc.getMemberView('w')!.unread).toBe(0)
  })

  it('唤醒 running 成员 → 拒（已在跑，不能重入）', async () => {
    let entered!: () => void
    const runningP = new Promise<void>((r) => { entered = r })
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const { svc } = await service({
      spawnPeer: async (name: string) => { if (name === 'busy') { entered(); await gate } return 'ok' },
    })
    const p = svc.spawnTeammate({ name: 'busy', prompt: 'p' })
    await runningP
    await expect(svc.wakeMember({ name: 'busy', prompt: 'x' })).rejects.toMatchObject({ code: 'TEAM_MEMBER_RUNNING' })
    release(); await p
  })

  it('唤醒 failed 成员 → 拒（未能启动的成员不可唤醒）', async () => {
    const { svc } = await service({ spawnPeer: async () => { throw new Error('boom') } })
    await expect(svc.spawnTeammate({ name: 'bad', prompt: 'p' })).rejects.toThrow()
    await expect(svc.wakeMember({ name: 'bad', prompt: 'x' })).rejects.toMatchObject({ code: 'TEAM_MEMBER_NOT_WAKEABLE' })
  })

  it('唤醒不存在的成员 → 拒', async () => {
    const { svc } = await service()
    await expect(svc.wakeMember({ name: 'nobody', prompt: 'x' })).rejects.toMatchObject({ code: 'TEAM_UNKNOWN_MEMBER' })
  })
})

describe('成员异步执行（A1：不再阻塞 Lead）', () => {
  it('spawn 带 background → 立即返回，不等成员跑完', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const { svc } = await service({
      spawnPeer: async () => { await gate; return '跑完了' },
    })
    const t0 = Date.now()
    const r = await svc.spawnTeammate({ name: 'bg', prompt: 'p', background: true })
    const elapsed = Date.now() - t0
    // 立即返回（不等 gate）——若阻塞会等到 release 才返回
    expect(elapsed).toBeLessThan(200)
    expect(r).toMatchObject({ name: 'bg', background: true })
    // 此刻成员应在运行中
    expect(svc.getMemberView('bg')!.status).toBe('running')
    release()
    await waitForBackground(svc, 'bg') // 确定性等待，不用 setTimeout 猜
    expect(svc.getMemberView('bg')!.status).toBe('idle')
  })

  it('后台成员的产出可经 getMemberResult 取回', async () => {
    const { svc } = await service({ spawnPeer: async () => '后台产出内容' })
    await svc.spawnTeammate({ name: 'bg', prompt: 'p', background: true })
    await waitForBackground(svc, 'bg')
    expect(svc.getMemberResult('bg')).toMatchObject({ status: 'completed', reply: '后台产出内容' })
  })

  it('后台成员失败 → 结果记 failed（不静默）', async () => {
    const { svc } = await service({ spawnPeer: async () => { throw new Error('后台炸了') } })
    await svc.spawnTeammate({ name: 'bg', prompt: 'p', background: true })
    await waitForBackground(svc, 'bg')
    expect(svc.getMemberResult('bg')?.status).toBe('failed')
  })

  it('同步 spawn（缺省）行为不变——仍返回成员回复', async () => {
    const { svc } = await service({ spawnPeer: async () => '同步产出' })
    const r = await svc.spawnTeammate({ name: 'sync', prompt: 'p' })
    expect(r).toBe('同步产出')
  })

  it('wakeMember 也支持 background', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let call = 0
    const { svc } = await service({
      // 第一次（spawn）立即返回；第二次（唤醒）挂住 —— 验证唤醒是后台的
      spawnPeer: async () => { call += 1; if (call === 2) await gate; return 'ok' },
    })
    await svc.spawnTeammate({ name: 'w', prompt: 'p' }) // 同步 spawn，立即返回
    const t0 = Date.now()
    const r = await svc.wakeMember({ name: 'w', prompt: '继续', background: true })
    expect(Date.now() - t0).toBeLessThan(200) // 后台：不等第二次跑完
    expect(r).toMatchObject({ name: 'w', background: true })
    expect(svc.getMemberView('w')!.status).toBe('running') // 此刻正在后台跑
    release()
    await waitForBackground(svc, 'w')
    expect(svc.getMemberView('w')!.status).toBe('idle')
  })
})

describe('配置边界校验（审计 V4：此前只有 ?? 兜底，坏配置静默生效）', () => {
  const bad = [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]

  it('maxMembers 非正整数 → 构造时 fail loud（对齐 dsh positiveLimit）', async () => {
    const log = await tempLog()
    for (const v of bad) {
      expect(
        () => new TeamService(log, { maxMembers: v, spawnPeer: async () => 'ok', appendEvent: makeAnnotator(log) }),
      ).toThrow()
    }
  })

  it('maxTasks 非正整数 → 构造时 fail loud', async () => {
    const log = await tempLog()
    for (const v of bad) {
      expect(
        () => new TeamService(log, { maxTasks: v, spawnPeer: async () => 'ok', appendEvent: makeAnnotator(log) }),
      ).toThrow()
    }
  })

  it('缺省/合法值 → 正常构造（不误伤）', async () => {
    const { svc } = await service() // 缺省
    expect(svc.getProjectionFailures()).toEqual([])
    const { svc: svc2 } = await service({ maxMembers: 1, maxTasks: 1 }) // 边界值 1 合法
    expect(svc2.getProjectionFailures()).toEqual([])
  })
})

describe('任务状态机（审计 T12/T9/T10：状态前置与流转缺失）', () => {
  it('T12：pending 无主任务**不可 complete**（须先 claim 认领）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'complete', expectedRevision: 1 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
  })

  it('T12：in_progress 任务可 complete（正常流转）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 })
    await svc.reportTaskResult({ caller: 'lead', taskId: t.id, status: 'completed', summary: 'done' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'complete', expectedRevision: 2 })
    expect(svc.getTaskBoard()[0]!.status).toBe('completed')
  })

  it('T10：reassign 后状态转 in_progress（指派即开工）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reassign', expectedRevision: 1, ownerName: 'w' })
    const task = svc.getTaskBoard()[0]!
    expect(task.ownerName).toBe('w')
    expect(task.status).toBe('in_progress') // 不只是改 owner
  })

  it('T9：reassign 给空 → 解除指派并回 pending（可再被认领）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reassign', expectedRevision: 1, ownerName: 'w' })
    // 解除指派
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reassign', expectedRevision: 2 })
    const task = svc.getTaskBoard()[0]!
    expect(task.ownerName).toBeUndefined()
    expect(task.status).toBe('pending') // 回到可认领
  })

  it('已完成任务不可再 reassign（防改派已交付的活）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 })
    await svc.reportTaskResult({ caller: 'lead', taskId: t.id, status: 'completed', summary: 'done' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'complete', expectedRevision: 2 })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reassign', expectedRevision: 3, ownerName: 'w' }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
  })
})

describe('成员释放（临时 team 用完就散）', () => {
  it('dismiss → phase 变 released，名字与额度**释放**', async () => {
    const { svc, log } = await service()
    await svc.spawnTeammate({ name: '查bug-1', prompt: '查 A' })
    expect(svc.getRoster()).toHaveLength(1)
    await svc.dismissMember({ caller: 'lead', name: '查bug-1' })
    // 花名册（活跃）里没了
    expect(svc.getRoster()).toHaveLength(0)
    // 但**日志里仍在**（墓碑可审计）
    expect(log.state.team.members.find((m) => m.name === '查bug-1')?.phase).toBe('released')
  })

  it('释放后**同名可重新 spawn**（临时工轮换）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: '查bug-1', prompt: '第一轮' })
    await svc.dismissMember({ caller: 'lead', name: '查bug-1' })
    // 同名再建（上一轮已散伙）——不该报 TEAM_MEMBER_NAME_TAKEN
    await expect(svc.spawnTeammate({ name: '查bug-1', prompt: '第二轮' })).resolves.toBeDefined()
  })

  // 60 次串行 spawn/dismiss（各带 append）——满量并发跑时可能超过默认 5s 上限，故显式放宽
  it('**额度按活跃算**：查 10 轮 bug（每轮 3 人散伙）不爆 maxMembers', { timeout: 20_000 }, async () => {
    const { svc } = await service({ maxMembers: 3 })
    for (let round = 1; round <= 10; round++) {
      for (const n of ['a', 'b', 'c']) await svc.spawnTeammate({ name: `${n}-r${round}`, prompt: 'p' })
      for (const n of ['a', 'b', 'c']) await svc.dismissMember({ caller: 'lead', name: `${n}-r${round}` })
    }
    expect(svc.getRoster()).toHaveLength(0) // 全散伙
  })

  it('已 released 的成员不可唤醒（终态）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await svc.dismissMember({ caller: 'lead', name: 'w' })
    await expect(svc.wakeMember({ name: 'w', prompt: 'x' })).rejects.toMatchObject({ code: 'TEAM_MEMBER_NOT_WAKEABLE' })
  })

  it('未 released 的名字仍不可重用（防活跃重名）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await expect(svc.spawnTeammate({ name: 'w', prompt: 'p' })).rejects.toMatchObject({ code: 'TEAM_MEMBER_NAME_TAKEN' })
  })

  it('释放不存在的成员 → 拒', async () => {
    const { svc } = await service()
    await expect(svc.dismissMember({ caller: 'lead', name: 'nobody' })).rejects.toMatchObject({ code: 'TEAM_UNKNOWN_MEMBER' })
  })
})

describe('两套配额（用户定 A 方案：临时成员与议会编制互不挤占）', () => {
  it('席位不占 maxMembers（临时成员已满，仍能建席位）', async () => {
    const { svc } = await service({ maxMembers: 2 })
    // 占满临时成员额度
    await svc.spawnTeammate({ name: '临时1', prompt: 'p' })
    await svc.spawnTeammate({ name: '临时2', prompt: 'p' })
    await expect(svc.spawnTeammate({ name: '临时3', prompt: 'p' })).rejects.toMatchObject({ code: 'TEAM_MEMBER_LIMIT' })
    // 但席位**不受 maxMembers 限制**（它走 councilSeats 配额）
    await expect(
      svc.spawnTeammate({ name: '元始天尊', prompt: 'p', kind: 'seat' }, { caller: 'lead' }),
    ).resolves.toBeDefined()
  })

  it('席位配额独立（councilSeats 满 → 拒绝新席位，但不影响临时成员）', async () => {
    const { svc } = await service({ maxMembers: 8, councilSeats: 2 })
    await svc.spawnTeammate({ name: '元始天尊', prompt: 'p', kind: 'seat' }, { caller: 'lead' })
    await svc.spawnTeammate({ name: '灵宝天尊', prompt: 'p', kind: 'seat' }, { caller: 'lead' })
    await expect(
      svc.spawnTeammate({ name: '道德天尊', prompt: 'p', kind: 'seat' }, { caller: 'lead' }),
    ).rejects.toMatchObject({ code: 'TEAM_SEAT_LIMIT' })
    // 临时成员仍能建（互不挤占）
    await expect(svc.spawnTeammate({ name: '临时1', prompt: 'p' })).resolves.toBeDefined()
  })

  it('临时成员满不影响已建席位的唤醒（席位常驻）', async () => {
    const { svc } = await service({ maxMembers: 1, councilSeats: 1 })
    await svc.spawnTeammate({ name: '元始天尊', prompt: 'p', kind: 'seat' }, { caller: 'lead' })
    await svc.spawnTeammate({ name: '临时1', prompt: 'p' })
    // 额度已满，但席位唤醒不受影响
    await expect(svc.wakeMember({ name: '元始天尊', prompt: '继续' })).resolves.toBeDefined()
  })

  it('默认 councilSeats 有值（否则席位建不出来）', async () => {
    const { svc } = await service() // 全缺省
    await expect(
      svc.spawnTeammate({ name: '元始天尊', prompt: 'p', kind: 'seat' }, { caller: 'lead' }),
    ).resolves.toBeDefined()
  })
})

describe('任务写作用域（决策 16，对齐 dsh writeScope）', () => {
  it('create 带 writeScopes → 归一化后落事件 + 进任务板', async () => {
    const { log, svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: '改 runner', writeScopes: ['./src\\agent/runner.ts', 'src/agent/'] })
    expect(t.writeScopes).toEqual(['src/agent/runner.ts', 'src/agent'])
    expect(log.state.team.tasks[0]!.writeScopes).toEqual(['src/agent/runner.ts', 'src/agent'])
  })

  it('未声明写作用域 → 缺省空数组（不阻塞既有用法）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    expect(t.writeScopes).toEqual([])
    expect(svc.writeScopeWarnings()).toEqual([])
  })

  it('**非法作用域 fail loud**（绝对路径 / 逃逸段）——不静默丢弃', async () => {
    const { svc } = await service()
    await expect(
      svc.createTask({ caller: 'lead', subject: 's', writeScopes: ['/etc/passwd'] }),
    ).rejects.toMatchObject({ code: 'TEAM_INVALID_WRITE_SCOPE' })
    await expect(
      svc.createTask({ caller: 'lead', subject: 's', writeScopes: ['../outside'] }),
    ).rejects.toMatchObject({ code: 'TEAM_INVALID_WRITE_SCOPE' })
    // 拒 = 未落事件，任务板干净
    expect(svc.getTaskBoard()).toHaveLength(0)
  })

  it('重叠告警：目录与其中文件重叠（按路径段前缀）——且需有一方在办', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a', writeScopes: ['src/agent'] })
    const b = await svc.createTask({ caller: 'lead', subject: 'b', writeScopes: ['src/agent/runner.ts'] })
    // 对齐 dsh：两条都没开工 → 不告警（还没到会互相覆盖的时候）
    expect(svc.writeScopeWarnings()).toEqual([])
    await svc.updateTask({ caller: 'lead', taskId: b.id, action: 'claim', expectedRevision: 1 })
    expect(svc.writeScopeWarnings()).toEqual([{ taskId: a.id, otherTaskId: b.id, a: 'src/agent', b: 'src/agent/runner.ts' }])
  })

  it('前缀相同但非完整段 → 不告警（src 与 srcx 是两回事）', async () => {
    const { svc } = await service()
    await svc.createTask({ caller: 'lead', subject: 'a', writeScopes: ['src'] })
    await svc.createTask({ caller: 'lead', subject: 'b', writeScopes: ['srcx/a.ts'] })
    expect(svc.writeScopeWarnings()).toEqual([])
  })

  it('**告警不阻塞**：重叠仍可建任务（advisory，不是硬闸）', async () => {
    const { svc } = await service()
    await svc.createTask({ caller: 'lead', subject: 'a', writeScopes: ['src'] })
    await expect(svc.createTask({ caller: 'lead', subject: 'b', writeScopes: ['src/a.ts'] })).resolves.toBeDefined()
    expect(svc.getTaskBoard()).toHaveLength(2)
  })

  it('已完成任务不再参与重叠比对（活干完了，不再改文件）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a', writeScopes: ['src'] })
    await svc.createTask({ caller: 'lead', subject: 'b', writeScopes: ['src/a.ts'] })
    await svc.updateTask({ caller: 'lead', taskId: a.id, action: 'claim', expectedRevision: 1 })
    expect(svc.writeScopeWarnings()).toHaveLength(1) // a 在办 → 才告警
    await svc.reportTaskResult({ caller: 'lead', taskId: a.id, status: 'completed', summary: 'done' })
    await svc.updateTask({ caller: 'lead', taskId: a.id, action: 'complete', expectedRevision: 2 })
    expect(svc.writeScopeWarnings()).toEqual([])
  })

  it('edit：owner 可改写作用域 + 归一化；改后告警随之更新', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'reviewer', prompt: 'p' })
    const a = await svc.createTask({ caller: 'lead', subject: 'a', writeScopes: ['src/a.ts'] })
    const b = await svc.createTask({ caller: 'lead', subject: 'b' })
    await svc.updateTask({ caller: 'reviewer', taskId: b.id, action: 'claim', expectedRevision: 1 })
    expect(svc.writeScopeWarnings()).toEqual([])
    await svc.updateTask({ caller: 'reviewer', taskId: b.id, action: 'edit', expectedRevision: 2, writeScopes: ['./src/a.ts'] })
    expect(svc.getTaskBoard().find((t) => t.id === b.id)).toMatchObject({ writeScopes: ['src/a.ts'], revision: 3 })
    expect(svc.writeScopeWarnings()).toEqual([{ taskId: a.id, otherTaskId: b.id, a: 'src/a.ts', b: 'src/a.ts' }])
  })

  it('edit：改 title（subject）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: '旧标题' })
    await svc.updateTask({ caller: 'lead', taskId: a.id, action: 'edit', expectedRevision: 1, subject: '新标题' })
    expect(svc.getTaskBoard()[0]).toMatchObject({ subject: '新标题', revision: 2 })
  })

  it('edit：**至少要给一项**（subject 或 writeScopes）——对齐 dsh TEAM_INVALID_ARGUMENT', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'edit', expectedRevision: 1 }),
    ).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
  })

  it('edit：非 owner 且非 Lead 拒（授权与其它变更一致）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'r1', prompt: 'p' })
    await svc.spawnTeammate({ name: 'r2', prompt: 'p' })
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    await svc.updateTask({ caller: 'r1', taskId: a.id, action: 'claim', expectedRevision: 1 })
    await expect(
      svc.updateTask({ caller: 'r2', taskId: a.id, action: 'edit', expectedRevision: 2, subject: 'x' }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_UNAUTHORIZED' })
  })

  it('edit：非法写作用域 fail loud（与建任务同规则）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: a.id, action: 'edit', expectedRevision: 1, writeScopes: ['/abs'] }),
    ).rejects.toMatchObject({ code: 'TEAM_INVALID_WRITE_SCOPE' })
  })
})

describe('任务动作面（T5：对齐 dsh 8 个动作）', () => {
  /** 完成任务 a 的辅助。 */
  async function completed(svc: TeamService, subject = 'a') {
    const t = await svc.createTask({ caller: 'lead', subject })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 })
    await svc.reportTaskResult({ caller: 'lead', taskId: t.id, status: 'completed', summary: 'done' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'complete', expectedRevision: 2 })
    return t
  }

  it('**release：在办任务退回池子**（清 owner + 回 pending）——owner 自己就能退', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 'a' })
    await svc.updateTask({ caller: 'w', taskId: t.id, action: 'claim', expectedRevision: 1 })
    // owner（非 Lead）自己 release——此前只有 Lead 专属 reassign 能解除指派
    await svc.updateTask({ caller: 'w', taskId: t.id, action: 'release', expectedRevision: 2 })
    expect(svc.getTaskBoard()[0]).toMatchObject({ status: 'pending', revision: 3 })
    expect(svc.getTaskBoard()[0]!.ownerName).toBeUndefined()
  })

  it('release：只对 in_progress 有效（pending 退不了）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 'a' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'release', expectedRevision: 1 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
  })

  it('release：非 owner 且非 Lead 拒', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'r1', prompt: 'p' })
    await svc.spawnTeammate({ name: 'r2', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 'a' })
    await svc.updateTask({ caller: 'r1', taskId: t.id, action: 'claim', expectedRevision: 1 })
    await expect(
      svc.updateTask({ caller: 'r2', taskId: t.id, action: 'release', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_UNAUTHORIZED' })
  })

  it('**reopen：已完成打回待办**（返工）——清 owner 可再被认领', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    const t = await completed(svc)
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reopen', expectedRevision: 3 })
    expect(svc.getTaskBoard()[0]).toMatchObject({ status: 'pending', revision: 4 })
    expect(svc.getTaskBoard()[0]!.ownerName).toBeUndefined()
    // 可再被认领（返工闭环）
    await svc.updateTask({ caller: 'w', taskId: t.id, action: 'claim', expectedRevision: 4 })
    expect(svc.getTaskBoard()[0]).toMatchObject({ status: 'in_progress', ownerName: 'w' })
  })

  it('reopen：只对 completed 有效（在办任务不能 reopen）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 'a' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reopen', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
  })

  it('**reassign 指派被阻塞的任务 → 拒**（指派即开工，不可假开工；对齐 dsh task-board.ts:188）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    const dep = await svc.createTask({ caller: 'lead', subject: '前置' })
    const t = await svc.createTask({ caller: 'lead', subject: '后置', blockedBy: [dep.id] })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'reassign', expectedRevision: 1, ownerName: 'w' }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })
  })

})

describe('wait_agent（等待后台成员，决策 17）', () => {
  it('等后台成员跑完 → 拿到产出（真等待）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'auditor', prompt: '查 bug', background: true })
    const r = await svc.waitForMember('auditor', 2000)
    expect(r).toMatchObject({ name: 'auditor', status: 'completed', reply: 'auditor 干完了', waited: true })
  })

  it('已有终态结果 → 立即返回（waited=false，不无谓阻塞）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'auditor', prompt: 'p', background: true })
    await svc.waitForMember('auditor', 2000)
    const again = await svc.waitForMember('auditor', 2000)
    expect(again).toMatchObject({ status: 'completed', waited: false })
  })

  it('成员失败 → status=failed + 原因（不 throw，等待本身是查询）', async () => {
    const { svc } = await service({
      spawnPeer: async () => {
        throw new Error('member boom')
      },
    })
    await svc.spawnTeammate({ name: 'bad', prompt: 'p', background: true })
    const r = await svc.waitForMember('bad', 2000)
    expect(r.status).toBe('failed')
    expect(r.reply).toMatch(/member boom/)
  })

  it('成员没跑过后台活 → idle（无待收产出，不阻塞）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'idle-one', prompt: 'p' }) // 同步跑完，无后台结果
    const r = await svc.waitForMember('idle-one', 2000)
    expect(r).toMatchObject({ status: 'idle', waited: false })
  })

  it('未知成员 → 拒（不静默返回 idle）', async () => {
    const { svc } = await service()
    await expect(svc.waitForMember('nobody', 100)).rejects.toMatchObject({ code: 'TEAM_UNKNOWN_MEMBER' })
  })

  it('**超时不吞活**：仍在跑 → status=running + timedOut（不是错误）', async () => {
    const { svc } = await service({ spawnPeer: () => new Promise<string>(() => {}) })
    await svc.spawnTeammate({ name: 'slow', prompt: 'p', background: true })
    const r = await svc.waitForMember('slow', 20)
    expect(r).toMatchObject({ name: 'slow', status: 'running', waited: true, timedOut: true })
  })

  it('waitForAnyMember：等最先跑完的那个', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p', background: true })
    await svc.spawnTeammate({ name: 'b', prompt: 'p', background: true })
    const r = await svc.waitForAnyMember(2000)
    expect(['a', 'b']).toContain(r.name)
    expect(r.status).toBe('completed')
  })

  it('waitForAnyMember：无在飞成员 → idle（不阻塞）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    const r = await svc.waitForAnyMember(2000)
    expect(r).toMatchObject({ name: '', status: 'idle', waited: false })
  })
})

describe('成员视图暴露 kind（TODO P2：Lead 才能分清该不该释放）', () => {
  it('临时成员 kind=temp，议会席位 kind=seat（视图与花名册一致）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'borrow-1', prompt: 'p' })
    await svc.spawnTeammate({ name: '元始天尊', prompt: 'p', kind: 'seat' }, { caller: 'lead' })
    expect(svc.getMemberView('borrow-1')!.kind).toBe('temp')
    expect(svc.getMemberView('元始天尊')!.kind).toBe('seat')
  })
})

describe('看板过滤 + 分页（决策 18，对齐 dsh team_task_list）', () => {
  async function seeded() {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'r1', prompt: 'p' })
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b', blockedBy: [a.id] })
    const c = await svc.createTask({ caller: 'lead', subject: 'c' })
    await svc.updateTask({ caller: 'r1', taskId: c.id, action: 'claim', expectedRevision: 1 })
    return { svc, a, b, c }
  }

  it('status 过滤', async () => {
    const { svc } = await seeded()
    expect(svc.queryTaskBoard({ status: 'pending' }).tasks.map((t) => t.subject)).toEqual(['a', 'b'])
    expect(svc.queryTaskBoard({ status: 'in_progress' }).tasks.map((t) => t.subject)).toEqual(['c'])
    expect(svc.queryTaskBoard({ status: 'completed' }).tasks).toEqual([])
  })

  it('ownerName 过滤', async () => {
    const { svc } = await seeded()
    expect(svc.queryTaskBoard({ ownerName: 'r1' }).tasks.map((t) => t.subject)).toEqual(['c'])
    expect(svc.queryTaskBoard({ ownerName: 'nobody' }).tasks).toEqual([])
  })

  it('ready 过滤：只列前置全完成、可认领的任务（读时派生）', async () => {
    const { svc, c } = await seeded()
    // a 无前置 → ready；b 依赖 a → 未 ready；c 已认领 → ready 但非 pending
    const readyIds = svc.queryTaskBoard({ ready: true }).tasks.map((t) => t.id)
    expect(readyIds).toContain('task-1')
    expect(readyIds).not.toContain('task-2')
    expect(svc.queryTaskBoard({ ready: false }).tasks.map((t) => t.id)).toEqual(['task-2'])
    // 前置完成后 b 变 ready
    await svc.updateTask({ caller: 'lead', taskId: 'task-1', action: 'claim', expectedRevision: 1 })
    await svc.reportTaskResult({ caller: 'lead', taskId: 'task-1', status: 'completed', summary: 'done' })
    await svc.updateTask({ caller: 'lead', taskId: 'task-1', action: 'complete', expectedRevision: 2 })
    expect(svc.queryTaskBoard({ ready: true }).tasks.map((t) => t.id)).toContain('task-2')
    void c
  })

  it('分页：limit/offset + total/hasMore', async () => {
    const { svc } = await seeded()
    const page1 = svc.queryTaskBoard({ limit: 2 })
    expect(page1.tasks.map((t) => t.subject)).toEqual(['a', 'b'])
    expect(page1.total).toBe(3)
    expect(page1.hasMore).toBe(true)
    const page2 = svc.queryTaskBoard({ limit: 2, offset: 2 })
    expect(page2.tasks.map((t) => t.subject)).toEqual(['c'])
    expect(page2.hasMore).toBe(false)
  })

  it('缺省 limit 防整表灌爆（256 条默认页 50）', async () => {
    const { svc } = await service()
    for (let i = 0; i < 60; i += 1) await svc.createTask({ caller: 'lead', subject: `t${i}` })
    const r = svc.queryTaskBoard()
    expect(r.tasks).toHaveLength(50)
    expect(r.total).toBe(60)
    expect(r.hasMore).toBe(true)
  })

  it('每个视图带派生 ready（不改落盘快照）', async () => {
    const { svc, a } = await seeded()
    const view = svc.queryTaskBoard({}).tasks.find((t) => t.id === a.id)!
    expect(view.ready).toBe(true)
    // 快照本体无 ready 字段（派生不落盘）
    expect(svc.getTaskBoard()[0]).not.toHaveProperty('ready')
  })
})


describe('interrupt_agent（中断在跑成员，决策 19）', () => {
  /** 可中断桩：挂 signal，abort 时 reject；`resolveFrom` 之后改正常返回（测再唤醒）。 */
  function abortablePeer(opts: { resolveFrom?: number } = {}) {
    let calls = 0
    return (_n: string, _p: string, _c: 'fresh' | 'fork', _m?: string, signal?: AbortSignal): Promise<string> => {
      calls += 1
      if (opts.resolveFrom !== undefined && calls >= opts.resolveFrom) return Promise.resolve('ok')
      return new Promise<string>((_resolve, reject) => {
        const fail = (): void => reject(new Error('aborted'))
        if (signal?.aborted) fail()
        else signal?.addEventListener('abort', fail)
      })
    }
  }

  async function runningMember(spawnPeer = abortablePeer()) {
    const { svc } = await service({ spawnPeer })
    await svc.spawnTeammate({ name: 'slow', prompt: '长活', background: true })
    expect(svc.getMemberResult('slow')!.status).toBe('running') // 后台登记是同步的
    return svc
  }

  it('中断在跑成员 → 结果 interrupted（不是 failed）', async () => {
    const svc = await runningMember()
    svc.interruptMember({ caller: 'lead', name: 'slow' })
    await waitForBackground(svc, 'slow')
    expect(svc.getMemberResult('slow')).toMatchObject({ status: 'interrupted' })
  })

  it('**中断不落 failed**（failed 永久占名）——无 failed 墓碑、不在运行、可再唤醒', async () => {
    const svc = await runningMember()
    svc.interruptMember({ caller: 'lead', name: 'slow' })
    await waitForBackground(svc, 'slow')
    // 中断的是「当前这次执行」：**不写 failed**（那会永久占名、不可唤醒）。
    // 首轮未跑完 → phase 停在 provisioning（它确实从未激活过——不是谎言记录）。
    expect(svc.getMemberView('slow')!.phase).not.toBe('failed')
    expect(svc.getMemberView('slow')!.status).not.toBe('running')
    expect(svc.getMemberResult('slow')!.status).toBe('interrupted')
  })

  it('**保留 inbox**：中断不动消息与已读游标', async () => {
    const svc = await runningMember()
    await svc.sendMessage({ caller: 'lead', target: 'slow', content: '待办事项' })
    expect(svc.getMemberView('slow')!.unread).toBe(1)
    svc.interruptMember({ caller: 'lead', name: 'slow' })
    await waitForBackground(svc, 'slow')
    expect(svc.getMemberView('slow')!.unread).toBe(1) // 未被消费/清空
  })

  it('仅 Lead 可中断（成员越权拒）', async () => {
    const svc = await runningMember()
    await svc.spawnTeammate({ name: 'peer1', prompt: 'p', background: true })
    expect(() => svc.interruptMember({ caller: 'peer1', name: 'slow' })).toThrow(/只有 Team Lead/)
  })

  it('未在运行的成员 → 拒（不静默）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'idle-one', prompt: 'p' })
    expect(() => svc.interruptMember({ caller: 'lead', name: 'idle-one' })).toThrow(/未在运行/)
  })

  it('未知成员 → 拒', async () => {
    const { svc } = await service()
    expect(() => svc.interruptMember({ caller: 'lead', name: 'nobody' })).toThrow(/未知成员/)
  })

  it('中断后可正常再唤醒（同名复用，不占名）', async () => {
    const svc = await runningMember(abortablePeer({ resolveFrom: 2 }))
    svc.interruptMember({ caller: 'lead', name: 'slow' })
    await waitForBackground(svc, 'slow')
    await expect(svc.wakeMember({ name: 'slow', prompt: '再来一次' })).resolves.toBe('ok')
  })
})

describe('成员身份 id（决策 20：名字可重用，身份不可重用）', () => {
  it('**同名重建不再破投影**（此前 fold 按名建索引 → 新成员被当墓碑复活整条拒收）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: '查bug-1', prompt: 'p1' })
    await svc.dismissMember({ caller: 'lead', name: '查bug-1' })
    await svc.spawnTeammate({ name: '查bug-1', prompt: 'p2' })
    // 新身份进 roster、可见、无投影违规（旧实现在此 roster 为空 + 2 条 failures）
    expect(log.state.team.failures).toEqual([])
    expect(svc.getRoster().map((m) => [m.name, m.id, m.phase])).toEqual([['查bug-1', 'mem-2', 'active']])
    expect(svc.getMemberView('查bug-1')).toMatchObject({ id: 'mem-2', phase: 'active' })
    // 两个身份都在日志里（append-only 可审计）
    expect(svc.getAllMembers().map((m) => m.id)).toEqual(['mem-1', 'mem-2'])
  })

  it('**收件箱按身份隔离**：新成员不继承前任的消息（同名不是同人）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'w', content: '给前任的活' })
    expect(svc.getMemberView('w')!.unread).toBe(1)
    await svc.dismissMember({ caller: 'lead', name: 'w' })
    await svc.spawnTeammate({ name: 'w', prompt: 'p2' })
    // 新身份收件箱为空——前任的消息不会「串味」给新成员
    expect(svc.getMemberView('w')!.unread).toBe(0)
  })

  it('**已读游标按身份隔离**：新成员不会继承前任的已读位置', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'w', content: 'm1' })
    await svc.markInboxDelivered('w') // 前任已读
    expect(svc.getMemberView('w')!.unread).toBe(0)
    await svc.dismissMember({ caller: 'lead', name: 'w' })
    await svc.spawnTeammate({ name: 'w', prompt: 'p2' })
    await svc.sendMessage({ caller: 'lead', target: 'w', content: 'm2' })
    expect(svc.getMemberView('w')!.unread).toBe(1) // 只有发给新身份的那条
  })

  it('**历史消息不失指**：名字被重用后，旧消息仍指向原身份 id', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'w', content: '给 mem-1 的' })
    await svc.dismissMember({ caller: 'lead', name: 'w' })
    await svc.spawnTeammate({ name: 'w', prompt: 'p2' })
    const first = svc.getMessages()[0]!
    expect(first.targetId).toBe('mem-1') // 身份不变，名字相同也不歧义
    expect(first.targetName).toBe('w')
  })

  it('唤醒**复用同一身份**（不新建 id——同一 peer 会话继续）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await svc.wakeMember({ name: 'w', prompt: '再来' })
    expect(svc.getAllMembers().map((m) => m.id)).toEqual(['mem-1'])
  })

  it('Lead 的保留身份 id 是 `lead`（消息可来自/发给 Lead）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'w', content: 'hi' })
    await svc.sendMessage({ caller: 'w', target: 'lead', content: 'hi back' })
    const [toW, toLead] = svc.getMessages()
    expect(toW).toMatchObject({ senderId: 'lead', targetId: 'mem-1' })
    expect(toLead).toMatchObject({ senderId: 'mem-1', targetId: 'lead' })
  })
})

describe('依赖建模校验（对齐 dsh task-graph.ts：缺/重/环）', () => {
  it('create：**重复 blocker 拒**（TEAM_INVALID_ARGUMENT，对齐 dsh duplicate）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    await expect(
      svc.createTask({ caller: 'lead', subject: 'b', blockedBy: [a.id, a.id] }),
    ).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
  })

  it('set_dependencies：重复 blocker 拒（同一前置写两遍是建模错误）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 'a' })
    const b = await svc.createTask({ caller: 'lead', subject: 'b' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: b.id, action: 'set_dependencies', expectedRevision: 1, blockedBy: [a.id, a.id] }),
    ).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
  })
})

describe('任务 description（对齐 dsh subject/description 双段）', () => {
  it('create 落 description；缺省为空串（旧事件兼容）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: '标题', description: '细节' })
    expect(a.description).toBe('细节')
    const b = await svc.createTask({ caller: 'lead', subject: '无细节' })
    expect(b.description).toBe('')
  })

  it('edit 可改 description（与 subject/writeScopes 同一条动作路径）', async () => {
    const { svc } = await service()
    const a = await svc.createTask({ caller: 'lead', subject: 's', description: '旧' })
    await svc.updateTask({ caller: 'lead', taskId: a.id, action: 'edit', expectedRevision: 1, description: '新' })
    expect(svc.getTaskBoard()[0]).toMatchObject({ description: '新', revision: 2 })
  })
})

describe('成员失败原因落快照（对齐 dsh roster.ts:297,425 的 error）', () => {
  it('启动失败 → 视图带 error（可归因，而非只有 failed）', async () => {
    const { svc } = await service({
      spawnPeer: async () => {
        throw new Error('session boom')
      },
    })
    await expect(svc.spawnTeammate({ name: 'bad', prompt: 'p' })).rejects.toMatchObject({ code: 'TEAM_PROVISIONING_FAILED' })
    const view = svc.getMemberView('bad')!
    expect(view.phase).toBe('failed')
    expect(view.error).toMatch(/session boom/)
  })
})

describe('任务 revision 从 1 起（对齐 dsh projection.ts:265 / task-board.ts:62）', () => {
  it('create → revision=1（0 是「还不存在」的味道，与已建区分）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    expect(t.revision).toBe(1)
  })

  it('CAS 以 1 为首个合法 expectedRevision（0 过期）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 0 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 })
    expect(svc.getTaskBoard()[0]!.revision).toBe(2)
  })
})

describe('成员 description 落快照（对齐 dsh roster.ts:258）', () => {
  it('spawn 携带 description；active/failed/released 各阶段都保留（不丢职责）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', description: '查 bug', prompt: 'p' })
    expect(svc.getMemberView('w')!.description).toBe('查 bug') // active
    await svc.dismissMember({ caller: 'lead', name: 'w' })
    expect(svc.getAllMembers().find((m) => m.name === 'w')!.description).toBe('查 bug') // released 墓碑
  })

  it('失败路径也保留 description（可归因 + 职责都在）', async () => {
    const { svc } = await service({
      spawnPeer: async () => {
        throw new Error('boom')
      },
    })
    await expect(svc.spawnTeammate({ name: 'bad', description: '审查员', prompt: 'p' })).rejects.toMatchObject({
      code: 'TEAM_PROVISIONING_FAILED',
    })
    const view = svc.getMemberView('bad')!
    expect(view.description).toBe('审查员')
    expect(view.error).toMatch(/boom/)
  })
})

describe('消息双事件（决策 27：queued 入队 + delivered 投递确认）', () => {
  it('发送 → 落 `team/message/queued`（durable 入队，先于任何投递尝试）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: 'm' })
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('team/message/queued')
    expect(types).not.toContain('team/message') // 旧单事件已废
  })

  it('**目标消费时**才写 delivered（不是发送时）——pending = queued − delivered', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: 'm1' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: 'm2' })
    // 未读 = 2（发送不产生 delivered）
    expect(svc.getInbox('a')).toHaveLength(2)
    await svc.markInboxDelivered('a')
    expect(log.snapshot().filter((e) => e.type === 'team/message/delivered')).toHaveLength(2) // 逐条确认
    // 全部投递后 → 待收清空；再发一条 → 只这一条
    expect(svc.getInbox('a')).toHaveLength(0)
    await svc.sendMessage({ caller: 'lead', target: 'a', content: 'm3' })
    expect(svc.getInbox('a').map((m) => m.content)).toEqual(['m3'])
  })

  it('唤醒时并入未读 → 同时记为已投递（否则永远滞留）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: '待办' })
    await svc.wakeMember({ name: 'a', prompt: '继续' })
    expect(svc.getInbox('a')).toHaveLength(0) // 已并入 prompt → 已投递
    expect(log.snapshot().some((e) => e.type === 'team/message/delivered')).toBe(true)
  })

  it('**待收上限**（对齐 dsh maxPendingMessagesPerMember=64 / TEAM_MAILBOX_FULL）', async () => {
    const { svc } = await service({ maxPendingMessagesPerMember: 2 })
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: 'm1' })
    await svc.sendMessage({ caller: 'lead', target: 'a', content: 'm2' })
    await expect(svc.sendMessage({ caller: 'lead', target: 'a', content: 'm3' })).rejects.toMatchObject({
      code: 'TEAM_MAILBOX_FULL',
    })
    // 消费后可再发（上限按**待收**算，不是累计）
    await svc.markInboxDelivered('a')
    await expect(svc.sendMessage({ caller: 'lead', target: 'a', content: 'm4' })).resolves.toBeDefined()
  })
})

describe('执行回执 + 义务核验（spec/council.md 决策 13）', () => {
  /** 建在办任务（lead 认领），返回 id。 */
  async function inProgress(svc: TeamService, over: Record<string, unknown> = {}, subject = 's') {
    const t = await svc.createTask({ caller: 'lead', subject, ...over })
    await svc.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 })
    return t.id
  }

  it('**无回执不可完成**（complete 只是状态 → 服务拒绝并要求先交结论）', async () => {
    const { svc } = await service()
    const id = await inProgress(svc)
    await expect(
      svc.updateTask({ caller: 'lead', taskId: id, action: 'complete', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_RESULT_REQUIRED' })
  })

  it('交了成功回执 → 可完成；回执含结论与度量（不是全文）', async () => {
    const { svc } = await service()
    const id = await inProgress(svc)
    await svc.reportTaskResult({
      caller: 'lead',
      taskId: id,
      status: 'completed',
      summary: '改成 LRU，命中率 92%',
      metrics: { toolUses: 12, durationMs: 34_000 },
    })
    await svc.updateTask({ caller: 'lead', taskId: id, action: 'complete', expectedRevision: 2 })
    const r = svc.latestTaskResult(id)!
    expect(r).toMatchObject({ status: 'completed', summary: '改成 LRU，命中率 92%', by: 'lead' })
    expect(r.metrics).toEqual({ toolUses: 12, durationMs: 34_000 })
  })

  it('**failed 回执 → 不可完成**（没干成不能算完成）；被叫停（interrupted）同理', async () => {
    const { svc } = await service()
    const id1 = await inProgress(svc, {}, 'a')
    await svc.reportTaskResult({ caller: 'lead', taskId: id1, status: 'failed', summary: '编译不过', error: 'TS2345' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: id1, action: 'complete', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_RESULT_REQUIRED' })

    const id2 = await inProgress(svc, {}, 'b')
    await svc.reportTaskResult({ caller: 'lead', taskId: id2, status: 'interrupted', summary: '被叫停' })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: id2, action: 'complete', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_RESULT_REQUIRED' })
  })

  it('**义务核验**：声明了核验命令 → 证据没覆盖（或 exitCode≠0）→ 拒绝完成并点名', async () => {
    const { svc } = await service()
    const id = await inProgress(svc, { obligations: ['npm run check'] })
    // 只跑了别的命令 → 未满足
    await svc.reportTaskResult({
      caller: 'lead',
      taskId: id,
      status: 'completed',
      summary: 'done',
      evidence: [{ command: 'npm test', exitCode: 0 }],
    })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: id, action: 'complete', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_OBLIGATION_UNMET' })
    // 跑了但失败（exitCode≠0）→ 仍未满足
    await svc.reportTaskResult({
      caller: 'lead',
      taskId: id,
      status: 'completed',
      summary: 'done',
      evidence: [{ command: 'npm run check', exitCode: 1 }],
    })
    await expect(
      svc.updateTask({ caller: 'lead', taskId: id, action: 'complete', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_OBLIGATION_UNMET' })
    // 跑过且 exitCode=0 → 放行
    await svc.reportTaskResult({
      caller: 'lead',
      taskId: id,
      status: 'completed',
      summary: 'done',
      evidence: [{ command: 'npm run check', exitCode: 0 }],
    })
    await svc.updateTask({ caller: 'lead', taskId: id, action: 'complete', expectedRevision: 2 })
    expect(svc.getTaskBoard()[0]!.status).toBe('completed')
  })

  it('回执授权：非 owner 且非 Lead 拒；非在办任务拒', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'a', prompt: 'p' })
    await svc.spawnTeammate({ name: 'b', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'a', taskId: t.id, action: 'claim', expectedRevision: 1 })
    await expect(
      svc.reportTaskResult({ caller: 'b', taskId: t.id, status: 'completed', summary: 'x' }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_UNAUTHORIZED' })
    // pending（未 claim）→ 不可交
    const t2 = await svc.createTask({ caller: 'lead', subject: 'p' })
    await expect(
      svc.reportTaskResult({ caller: 'lead', taskId: t2.id, status: 'completed', summary: 'x' }),
    ).rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
  })

  it('回执落**身份 id**（by）而非名字（决策 20）', async () => {
    const { svc } = await service()
    await svc.spawnTeammate({ name: 'w', prompt: 'p' })
    const t = await svc.createTask({ caller: 'lead', subject: 's' })
    await svc.updateTask({ caller: 'w', taskId: t.id, action: 'claim', expectedRevision: 1 })
    await svc.reportTaskResult({ caller: 'w', taskId: t.id, status: 'completed', summary: 'done' })
    expect(svc.latestTaskResult(t.id)!.by).toBe('mem-1')
  })

  it('义务规范化：trim + 去空 + 去重（同一条写两遍不让核验重复）', async () => {
    const { svc } = await service()
    const t = await svc.createTask({ caller: 'lead', subject: 's', obligations: [' npm run check ', '', 'npm run check'] })
    expect(t.obligations).toEqual(['npm run check'])
  })
})

describe('成员运行预算（spec/budget.md）', () => {
  it('缺省 memberBudget = maxTurns 200（对齐 claudecode 子代理缺省）', async () => {
    const { svc } = await service()
    expect(svc.memberBudget).toEqual({ maxTurns: 200 })
  })

  it('可配置；坏配置 fail loud（0/负数/小数都不行——`??` 兜不住 0）', async () => {
    const { svc } = await service({ memberBudget: { maxTurns: 5, maxDurationMs: 60_000 } })
    expect(svc.memberBudget).toEqual({ maxTurns: 5, maxDurationMs: 60_000 })
    expect(() => new TeamService({} as never, { spawnPeer: async () => '', appendEvent: async () => {}, memberBudget: { maxTurns: 0 } })).toThrow()
  })
})
