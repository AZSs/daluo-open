import { afterEach, describe, expect, it } from 'vitest'
import { TeamService } from '../../src/agent/team/service.ts'
import { makeAnnotator } from '../../src/agent/runner.ts'
import { peerLogFile, setPeersDir } from '../../src/agent/team/peer.ts'

import { createTeamHarness } from './team-harness.ts'

/** TeamService 成员与投递：消息投递语义 / 并发 spawn / 状态模型 / 唤醒 / 配额——**拆分自 team-service.test.ts**（164 用例挤一个文件 ⇒ 只能串行，独占一个 worker 16.1s，
 * 是整份 check 墙钟的钉子）。共享 fixture 见 `team-harness.ts`。 */

const h = createTeamHarness()
const { tempLog, service, waitForBackground } = h
afterEach(() => h.cleanup())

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
