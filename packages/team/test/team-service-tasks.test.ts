import { afterEach, describe, expect, it } from 'vitest'
import { EventLog, enqueueInput, makeAnnotator, withEventLogWriteLock } from '@daluo/core/internal'
import { TeamService } from '../src/service.ts'

import { createTeamHarness } from './team-harness.ts'

/** TeamService 任务动作面：动作 / wait / 看板 / interrupt / 依赖 / 回执——**拆分自 team-service.test.ts**（164 用例挤一个文件 ⇒ 只能串行，独占一个 worker 16.1s，
 * 是整份 check 墙钟的钉子）。共享 fixture 见 `team-harness.ts`。 */

const h = createTeamHarness()
const { tempLog, service, waitForBackground } = h
afterEach(() => h.cleanup())

describe('已持日志锁时调用 TeamService（team-panel 形状）', () => {
  it('★ 外部持锁 + 另一任务排队等锁时，锁内调用仍可重入完成（不死锁）', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'alice', prompt: 'p' })
    let 已持锁!: () => void
    const 持锁 = new Promise<void>((resolve) => { 已持锁 = resolve })
    let 外部任务已排队!: () => void
    const 排队 = new Promise<void>((resolve) => { 外部任务已排队 = resolve })

    const 持锁调用 = withEventLogWriteLock(log.file, async () => {
      已持锁()
      await 排队
      // team-panel 的形状：已持同一日志锁，再调运行中的 TeamService。
      await svc.sendMessage({ caller: 'lead', target: 'alice', content: '锁内消息' })
    })
    await 持锁
    const 等锁任务 = svc.createTask({ caller: 'lead', subject: '锁外任务' })
    外部任务已排队()

    await expect(Promise.race([
      持锁调用.then(() => 'done'),
      new Promise<string>((resolve) => setTimeout(() => resolve('deadlock'), 1500)),
    ])).resolves.toBe('done')
    await 等锁任务
    expect(log.state.team.messages.some((m) => m.content === '锁内消息')).toBe(true)
    expect(log.state.team.tasks.some((t) => t.subject === '锁外任务')).toBe(true)
  })
})

describe('TeamService 与 live queue 共用写锁（GitHub #118 复审）', () => {
  it('★ 团队变更与 queue 入队交叉并发：不死锁、seq 连续、两边都落盘', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'alice', prompt: 'p' })
    const queue = withEventLogWriteLock(log.file, async () => {
      await enqueueInput(log, { content: '并发队列' })
    })
    const task = svc.createTask({ caller: 'lead', subject: '并发任务' })
    await expect(Promise.race([
      Promise.all([queue, task]).then(() => 'done'),
      new Promise<string>((resolve) => setTimeout(() => resolve('deadlock'), 2000)),
    ])).resolves.toBe('done')
    const restored = await EventLog.restore(log.file, { onTruncated: () => undefined })
    const seq = restored.snapshot().map((event) => event.seq)
    expect(seq).toEqual(seq.map((_, i) => i + 1))
    expect(restored.snapshot().some((event) => event.type === 'inbox/queued' && event.content === '并发队列')).toBe(true)
    expect(restored.state.team.tasks.some((t) => t.subject === '并发任务')).toBe(true)
  })
})

describe('跨 TeamService 实例的读改写原子性（GitHub #124）', () => {
  it('★ 两实例同 expectedRevision 并发 claim：最多一个成功，另一个必须 STALE', async () => {
    const { log, svc } = await service()
    await svc.spawnTeammate({ name: 'alice', prompt: 'p' })
    const task = await svc.createTask({ caller: 'lead', subject: '并发认领' })

    const 共享annotator = makeAnnotator(log)
    let appendCalls = 0
    let 首个append开始!: () => void
    const 已开始 = new Promise<void>((resolve) => { 首个append开始 = resolve })
    let 放行!: () => void
    const 闸门 = new Promise<void>((resolve) => { 放行 = resolve })
    const 受控append = async (event: Parameters<typeof 共享annotator>[0]): Promise<void> => {
      appendCalls += 1
      if (appendCalls === 1) {
        首个append开始()
        await 闸门
      }
      await 共享annotator(event)
    }
    const opts = {
      spawnPeer: async () => 'ok',
      appendEvent: 受控append,
    }
    const first = new TeamService(log, opts)
    const second = new TeamService(log, opts)

    const p1 = first.updateTask({ caller: 'alice', taskId: task.id, action: 'claim', expectedRevision: 1 })
    await 已开始
    let 第二结算 = false
    const p2 = second.updateTask({ caller: 'alice', taskId: task.id, action: 'claim', expectedRevision: 1 }).then(
      () => { 第二结算 = true; return 'fulfilled' as const },
      (e: { code?: string }) => { 第二结算 = true; return e },
    )
    // 给第二个实例足够多的事件循环机会：它必须卡在 withLogLock，连 append 都进不来。
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve))
    expect(appendCalls, '第一个事务未提交前，第二个实例不能进入读改写段').toBe(1)
    expect(第二结算).toBe(false)

    放行()
    await expect(p1).resolves.toBeUndefined()
    const 第二结果 = await p2
    expect(第二结果).toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    expect(appendCalls, '第二个实例在 CAS 前就被拒，不应产生第二个 team/task 事件').toBe(1)
    const folded = log.state.team.tasks.find((t) => t.id === task.id)
    expect(folded, '投影只能有一个 revision 2 的 claim').toMatchObject({ revision: 2, status: 'in_progress', ownerName: 'alice' })
    expect(log.snapshot().filter((e) => e.type === 'team/task' && (e as { task?: { id?: string } }).task?.id === task.id)).toHaveLength(2)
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
