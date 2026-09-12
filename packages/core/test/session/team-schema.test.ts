import { describe, expect, it } from 'vitest'

import { SessionEvent } from '../../src/session/event/schema.ts'
import { emptySession, foldSession } from '../../src/session/fold.ts'

/**
 * team/* 事件契约与 fold 投影（spec/agent-team.md）。
 * 红线：契约是基座第一块石头——本测试与 schema/fold 同 commit。
 */

const base = { sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z' }

describe('team/member 契约与投影', () => {
  /** 造成员事件（决策 20：身份 id + 可重用名字）。 */
  const mk = (id: string, name: string, phase: string, extra: Record<string, unknown> = {}) =>
    SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id, name, context: 'fresh', kind: 'temp', phase, ...extra } })

  it('parse 通过 + fold 进 roster（生命周期：provisioning → active）', () => {
    // 单条 active 不是合法生命周期起点（审计 R2 / fold 校验）——首现必须 provisioning。
    const s = foldSession([mk('mem-1', 'reviewer', 'provisioning'), mk('mem-1', 'reviewer', 'active')])
    expect(s.team.members).toEqual([{ id: 'mem-1', name: 'reviewer', description: '', context: 'fresh', kind: 'temp', phase: 'active' }])
    expect(s.team.failures).toEqual([])
  })

  it('同 id 后续事件覆盖 phase（provisioning → active）', () => {
    const s = foldSession([mk('mem-1', 'r', 'provisioning'), mk('mem-1', 'r', 'active')])
    expect(s.team.members).toHaveLength(1)
    expect(s.team.members[0]!.phase).toBe('active')
  })

  it('**同名不同 id = 不同成员**（released 释放名字 → 可重建为新身份）', () => {
    // 这是身份重构修掉的真 bug：此前按名建索引，同名重建被判「墓碑复活」整条拒收。
    const s = foldSession([
      mk('mem-1', '查bug-1', 'provisioning'),
      mk('mem-1', '查bug-1', 'active'),
      mk('mem-1', '查bug-1', 'released'),
      mk('mem-2', '查bug-1', 'provisioning'),
      mk('mem-2', '查bug-1', 'active'),
    ])
    expect(s.team.failures).toEqual([])
    expect(s.team.members).toHaveLength(2) // 两个身份，名字相同
    expect(s.team.members.map((m) => [m.id, m.phase])).toEqual([['mem-1', 'released'], ['mem-2', 'active']])
  })

  it('**名字仅在活跃期唯一**：另一 id 用同名 → 拒（名字只在 released 后释放）', () => {
    const s = foldSession([mk('mem-1', 'r', 'provisioning'), mk('mem-2', 'r', 'provisioning')])
    expect(s.team.members).toHaveLength(1)
    expect(s.team.failures).toHaveLength(1)
    expect(s.team.failures[0]).toMatch(/已被活跃成员/)
  })

  it('同一身份 released 是终态（不可复活）——但同名新身份不受影响', () => {
    const s = foldSession([mk('mem-1', 'r', 'provisioning'), mk('mem-1', 'r', 'released'), mk('mem-1', 'r', 'active')])
    expect(s.team.members[0]!.phase).toBe('released')
    expect(s.team.failures).toHaveLength(1)
    expect(s.team.failures[0]).toMatch(/终态不可复活/)
  })

  it('context 只接受 fresh/fork；phase 只接受三态', () => {
    expect(() => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: 'r', context: 'other', kind: 'temp', phase: 'active' } })).toThrow()
    expect(() => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: 'r', context: 'fresh', kind: 'temp', phase: 'unknown' } })).toThrow()
  })

  it('id / name 非空（缺则 parse 拒）', () => {
    // 缺 id：身份是必填（名字可重用，故不能用名字代替身份）
    expect(() => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { name: 'r', context: 'fresh', kind: 'temp', phase: 'active' } })).toThrow()
    expect(() => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id: '', name: 'r', context: 'fresh', kind: 'temp', phase: 'active' } })).toThrow()
    expect(() => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: '', context: 'fresh', kind: 'temp', phase: 'active' } })).toThrow()
  })
})

describe('team/message/queued 契约与投影', () => {
  it('parse 通过 + fold 按序累积（对等：sender 与 target 可以是任意成员）', () => {
    const msg = (id: string, fromId: string, toId: string) =>
      SessionEvent.parse({ ...base, type: 'team/message/queued', teamId: 's1', message: { id, senderId: fromId, senderName: fromId, targetId: toId, targetName: toId, content: `hi ${toId}` } })
    const s = foldSession([msg('m1', 'mem-1', 'mem-2'), msg('m2', 'mem-2', 'mem-1')])
    expect(s.team.messages.map((m) => `${m.senderId}->${m.targetId}`)).toEqual(['mem-1->mem-2', 'mem-2->mem-1'])
  })

  it('sender/target 的 id 与 name 均非空（缺则 parse 拒）', () => {
    const m = (over: Record<string, unknown>) =>
      SessionEvent.parse({ ...base, type: 'team/message/queued', teamId: 's1', message: { id: 'm1', senderId: 'mem-1', senderName: 'a', targetId: 'mem-2', targetName: 'b', content: 'c', ...over } })
    expect(() => SessionEvent.parse({ ...base, type: 'team/message/queued', teamId: 's1', message: { id: 'm1', senderName: 'a', targetName: 'b', content: 'c' } })).toThrow()
    expect(() => m({ senderName: '' })).toThrow()
    expect(() => m({ targetId: '' })).toThrow()
  })
})

describe('team/task 契约与投影', () => {
  const task = (over: Record<string, unknown> = {}) => ({
    id: 'task-1', subject: '审查 diff', status: 'pending', blockedBy: [], revision: 1, ...over,
  })

  it('parse 通过 + fold 进任务板', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: task() })
    expect(foldSession([e]).team.tasks).toHaveLength(1)
  })

  it('同 id 后续快照覆盖（revision 演进，不累积多行）', () => {
    const mk = (revision: number, status: string, owner?: string) =>
      SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: task({ revision, status, ...(owner ? { ownerName: owner } : {}) }) })
    const s = foldSession([mk(1, 'pending'), mk(2, 'in_progress', 'reviewer'), mk(3, 'completed', 'reviewer')])
    expect(s.team.tasks).toHaveLength(1)
    expect(s.team.tasks[0]).toMatchObject({ status: 'completed', ownerName: 'reviewer', revision: 3 })
  })

  it('blockedBy 是数组（DAG 边）；status 四态含 deleted 墓碑', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: task({ blockedBy: ['task-0'], status: 'deleted' }) })
    expect(foldSession([e]).team.tasks[0]!.blockedBy).toEqual(['task-0'])
    expect(() => SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: task({ status: 'bogus' }) })).toThrow()
  })

  it('revision 非负整数', () => {
    expect(() => SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: task({ revision: -1 }) })).toThrow()
  })
})

describe('空会话与既有契约不受影响', () => {
  it('emptySession 有空的 team 态', () => {
    expect(emptySession().team).toEqual({ members: [], messages: [], tasks: [], results: [], delivered: new Set(), failures: [] })
  })

  it('team 事件不污染 messages（协作态独立投影）', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: 'r', context: 'fresh', kind: 'temp', phase: 'active' } })
    expect(foldSession([e]).messages).toEqual([])
  })
})

describe('team 事件契约防回归（改名后的字段形态锁定）', () => {
  it('team/member 用 context 字段（非 provider）——防回退到撞义命名', () => {
    const ok = {
      sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/member', teamId: 's1',
      member: { id: 'mem-1', name: 'r', context: 'fresh', kind: 'temp', phase: 'active' },
    }
    expect(SessionEvent.parse(ok)).toMatchObject({ type: 'team/member' })

    // 旧名 provider 必须被拒——它的语义是「上下文来源」，与「模型供应商」撞义
    // （Tianshu council 的 provider 才是模型供应商；一旦引入议会模式两者会并存）。
    const legacy = { ...ok, member: { id: 'mem-1', name: 'r', provider: 'fresh', phase: 'active' } }
    expect(() => SessionEvent.parse(legacy)).toThrow()
  })

  it('成员模型不在事件里（模型是运行时装配，非协作真相）', () => {
    const withModel = {
      sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/member', teamId: 's1',
      member: { id: 'mem-1', name: 'r', context: 'fresh', kind: 'temp', phase: 'active', model: 'glm-4' },
    }
    // zod 默认 strip 未知键——model 被丢弃，不进契约
    const parsed = SessionEvent.parse(withModel)
    expect(parsed.type === 'team/member' ? parsed.member : null).not.toHaveProperty('model')
  })
})

describe('team/message/delivered 契约（投递确认，spec 决策 27）', () => {
  it('合法事件 parse 通过（messageId + targetId）', () => {
    const e = {
      sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/message/delivered', teamId: 's1', messageId: 'msg-1', targetId: 'mem-1',
    }
    expect(SessionEvent.parse(e)).toMatchObject({ type: 'team/message/delivered', messageId: 'msg-1' })
  })

  it('messageId / targetId 非空（缺则 parse 拒）', () => {
    const base = { sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'team/message/delivered', teamId: 's1' }
    expect(() => SessionEvent.parse({ ...base, targetId: 'mem-1' })).toThrow()
    expect(() => SessionEvent.parse({ ...base, messageId: 'msg-1' })).toThrow()
  })
})

describe('投递确认的投影校验（对齐 dsh：delivered 必须先 queued）', () => {
  const queued = (id: string, targetId = 'mem-b') =>
    SessionEvent.parse({ ...base, type: 'team/message/queued', teamId: 's1', message: { id, senderId: 'mem-a', senderName: 'a', targetId, targetName: 'b', content: 'c' } })
  const delivered = (messageId: string, targetId = 'mem-b') =>
    SessionEvent.parse({ ...base, type: 'team/message/delivered', teamId: 's1', messageId, targetId })

  it('先入队再确认 → 记入 delivered 集；pending 即 queued − delivered', () => {
    const s = foldSession([queued('msg-1'), queued('msg-2'), delivered('msg-1')])
    expect([...s.team.delivered]).toEqual(['msg-1'])
    expect(s.team.messages).toHaveLength(2)
    expect(s.team.failures).toEqual([])
  })

  it('**未入队就确认** → 拒（坏日志，对齐 dsh「delivered before queueing」）', () => {
    const s = foldSession([delivered('msg-9')])
    expect(s.team.delivered.size).toBe(0)
    expect(s.team.failures).toHaveLength(1)
    expect(s.team.failures[0]).toMatch(/先于入队/)
  })

  it('确认的 target 与入队不符 → 拒（防张冠李戴）', () => {
    const s = foldSession([queued('msg-1', 'mem-b'), delivered('msg-1', 'mem-OTHER')])
    expect(s.team.delivered.size).toBe(0)
    expect(s.team.failures[0]).toMatch(/目标不符/)
  })

  it('重复确认 → 幂等（不重复记、不算违规）', () => {
    const s = foldSession([queued('msg-1'), delivered('msg-1'), delivered('msg-1')])
    expect([...s.team.delivered]).toEqual(['msg-1'])
    expect(s.team.failures).toEqual([])
  })
})

describe('fold 层校验（审计 A4：此前零校验，坏事件静默污染）', () => {
  const ev = (over: Record<string, unknown>) => SessionEvent.parse({ ...base, ...over })
  const member = (name: string, context: string, phase: string) =>
    ev({ type: 'team/member', teamId: 's1', member: { id: `mem-${name}`, name, context, kind: 'temp', phase } })
  const task = (id: string, revision: number, extra: Record<string, unknown> = {}) =>
    ev({ type: 'team/task', teamId: 's1', task: { id, subject: 's', status: 'pending', blockedBy: [], revision, ...extra } })

  it('**revision 回退** → 拒应用 + 记录违规（此前照单全收）', () => {
    // rev1 → rev2（合法）→ rev1（回退，期望 3 实收 1）→ rev 拒
    const s = foldSession([task('task-1', 1), task('task-1', 2), task('task-1', 1)])
    expect(s.team.tasks[0]!.revision).toBe(2) // 回退那条被拒，保留 rev2
    expect(s.team.failures).toHaveLength(1)
    expect(s.team.failures[0]).toMatch(/revision 非连续/)
  })

  it('**revision 必须连续**（+1）：跳号拒', () => {
    const s = foldSession([task('task-1', 1), task('task-1', 3)])
    expect(s.team.tasks[0]!.revision).toBe(1)
    expect(s.team.failures).toHaveLength(1)
  })

  it('首现 revision 必须是 1（非 1 拒，对齐 dsh projection.ts:265）', () => {
    const s = foldSession([task('task-1', 4)])
    expect(s.team.tasks).toHaveLength(0)
    expect(s.team.failures).toHaveLength(1)
  })

  it('**blockedBy 成环** → 拒（spec 判据「blockedBy 环拒」）', () => {
    const s = foldSession([
      task('task-1', 1),
      task('task-2', 1, { blockedBy: ['task-1'] }),
      task('task-1', 2, { blockedBy: ['task-2'] }), // 让 task-1 反过来依赖 task-2 → 成环
    ])
    expect(s.team.failures).toHaveLength(1)
    // 成环的那条被拒，task-1 仍是无依赖态
    expect(s.team.tasks.find((t) => t.id === 'task-1')!.blockedBy).toEqual([])
  })

  it('自环拒', () => {
    const s = foldSession([task('task-1', 1), task('task-1', 2, { blockedBy: ['task-1'] })])
    expect(s.team.failures).toHaveLength(1)
  })

  it('**phase 非法跃迁** → 拒（只允许 provisioning → active|failed）', () => {
    const s = foldSession([
      member('r', 'fresh', 'provisioning'),
      member('r', 'fresh', 'active'),
      member('r', 'fresh', 'provisioning'), // 回退 → 拒
      member('r', 'fresh', 'failed'),       // active → failed 也非法（已 active 过）
    ])
    expect(s.team.members[0]!.phase).toBe('active')
    expect(s.team.failures).toHaveLength(2)
  })

  it('**首现必须是 provisioning**（直接 active 拒）', () => {
    const s = foldSession([member('r', 'fresh', 'active')])
    expect(s.team.members).toHaveLength(0)
    expect(s.team.failures).toHaveLength(1)
  })

  it('**身份字段不可变**：同名成员改 context → 拒（审计 R3）', () => {
    const s = foldSession([
      member('r', 'fresh', 'provisioning'),
      member('r', 'fresh', 'active'),
      member('r', 'fork', 'active'), // context 变了 → 拒
    ])
    expect(s.team.members[0]!.context).toBe('fresh')
    expect(s.team.failures).toHaveLength(1)
  })

  it('**消息 id 重复** → 拒（防重放/并发撞号污染收件箱）', () => {
    const msg = (id: string, c: string) =>
      ev({ type: 'team/message/queued', teamId: 's1', message: { id, senderId: 'mem-a', senderName: 'a', targetId: 'mem-b', targetName: 'b', content: c } })
    const s = foldSession([msg('msg-1', 'one'), msg('msg-1', 'two')])
    expect(s.team.messages).toHaveLength(1)
    expect(s.team.messages[0]!.content).toBe('one')
    expect(s.team.failures).toHaveLength(1)
  })

  it('**teamId ≠ sessionId 的事件直接跳过**（审计 S4：别队事件不污染本队）', () => {
    // 需先有 session/created 才能判定 teamId 归属（TeamId = Root SessionId）
    const created = SessionEvent.parse({ ...base, type: 'session/created' })
    const otherTeam = SessionEvent.parse({
      ...base, seq: 2, type: 'team/member', teamId: 'OTHER',
      member: { id: 'mem-1', name: 'r', context: 'fresh', kind: 'temp', phase: 'provisioning' },
    })
    const ownTeam = SessionEvent.parse({
      ...base, seq: 3, type: 'team/member', teamId: 's1',
      member: { id: 'mem-1', name: 'own', context: 'fresh', kind: 'temp', phase: 'provisioning' },
    })
    const s = foldSession([created, otherTeam, ownTeam])
    expect(s.team.members.map((m) => m.name)).toEqual(['own']) // 别队的被跳过
    // 跳过 ≠ 违规（那是别的团队的事件，不是坏事件）
    expect(s.team.failures).toEqual([])
  })

  it('**合法事件流不产生 failure**（不误伤正常日志）', () => {
    const s = foldSession([
      member('r', 'fresh', 'provisioning'),
      member('r', 'fresh', 'active'),
      task('task-1', 1),
      task('task-2', 1, { blockedBy: ['task-1'] }),
      task('task-1', 2, { status: 'completed' }),
      task('task-2', 2, { status: 'in_progress', ownerName: 'r' }),
    ])
    expect(s.team.failures).toEqual([])
    expect(s.team.tasks).toHaveLength(2)
  })
})

describe('fold 校验能识别真实历史 bug 的痕迹（2026-09-11 组队审查日志）', () => {
  it('三条不同任务撞同一 id（B1 并发 bug 的真实形态）→ 后两条被拒并记录', () => {
    // 真实日志形态：三个成员并发建任务，都算出 task-1（id = tasks.length + 1）
    const mk = (seq: number, subject: string) =>
      SessionEvent.parse({
        ...base, seq, type: 'team/task', teamId: 's1',
        task: { id: 'task-1', subject, status: 'pending', blockedBy: [], revision: 1 },
      })
    const s = foldSession([
      mk(1, '读 dsh 参考实现'),
      mk(2, '读 claudecode 参考实现'),
      mk(3, '审查 daluo 实现'),
    ])
    // 只有第一条保留；后两条 revision 不连续（期望 2，收到 1）→ 拒
    expect(s.team.tasks).toHaveLength(1)
    expect(s.team.tasks[0]!.subject).toBe('读 dsh 参考实现')
    expect(s.team.failures).toHaveLength(2)
    expect(s.team.failures.every((f) => f.includes('revision 非连续'))).toBe(true)
  })
})

describe('成员释放（released 墓碑：临时 team 用完就散）', () => {
  it('phase 接受 released（第四个终态）', () => {
    const e = SessionEvent.parse({
      ...base, seq: 1, type: 'team/member', teamId: 's1',
      member: { id: 'mem-1', name: '查bug-1', context: 'fresh', kind: 'temp', phase: 'released' },
    })
    expect(e.type === 'team/member' ? e.member.phase : null).toBe('released')
  })

  it('**released 是墓碑不是删除**：投影后成员仍在日志（可审计），只是标记为已释放', () => {
    const mk = (seq: number, phase: string) =>
      SessionEvent.parse({ ...base, seq, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: 'w', context: 'fresh', kind: 'temp', phase } })
    const s = foldSession([mk(1, 'provisioning'), mk(2, 'active'), mk(3, 'released')])
    // 名单里仍有这条记录（日志 append-only，不删）——但 phase 已是 released
    expect(s.team.members).toHaveLength(1)
    expect(s.team.members[0]!.phase).toBe('released')
  })

  it('active → released 合法；released 后不可再活（终态）', () => {
    const mk = (seq: number, phase: string) =>
      SessionEvent.parse({ ...base, seq, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: 'w', context: 'fresh', kind: 'temp', phase } })
    // released 后再 active → fold 拒（终态不可逆）
    const s = foldSession([mk(1, 'provisioning'), mk(2, 'active'), mk(3, 'released'), mk(4, 'active')])
    expect(s.team.members[0]!.phase).toBe('released')
    expect(s.team.failures.length).toBeGreaterThan(0)
  })
})

describe('任务写作用域（决策 16，对齐 dsh writeScope）', () => {
  const mk = (seq: number, id: string, revision: number, writeScopes?: string[]) =>
    SessionEvent.parse({
      ...base,
      seq,
      type: 'team/task',
      teamId: 's1',
      task: { id, subject: 's', status: 'pending', blockedBy: [], revision, ...(writeScopes ? { writeScopes } : {}) },
    })

  it('缺省 []（旧事件不带该字段 → parse 后视为未声明，向后兼容）', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: { id: 'task-1', subject: 's', status: 'pending', blockedBy: [], revision: 1 } })
    expect(e.type === 'team/task' && e.task.writeScopes).toEqual([])
  })

  it('规范化相对路径投影进任务板', () => {
    const s = foldSession([mk(1, 'task-1', 1, ['src/a.ts', 'packages/core'])])
    expect(s.team.tasks[0]!.writeScopes).toEqual(['src/a.ts', 'packages/core'])
    expect(s.team.failures).toEqual([])
  })

  it('**未归一化** scope（`./src` / `src/` / 反斜杠）→ fold 拒应用 + 记录（不能拿未归一化路径比 prefix）', () => {
    for (const bad of ['./src', 'src/', 'src\\a.ts']) {
      const s = foldSession([mk(1, 'task-1', 1, [bad])])
      expect(s.team.tasks).toHaveLength(0)
      expect(s.team.failures).toHaveLength(1)
      expect(s.team.failures[0]).toMatch(/写作用域非法/)
    }
  })

  it('绝对路径 / 逃逸段 → fold 拒应用（防作用域指向项目外）', () => {
    for (const bad of ['/etc/passwd', '../outside', 'C:/x']) {
      const s = foldSession([mk(1, 'task-1', 1, [bad])])
      expect(s.team.tasks).toHaveLength(0)
      expect(s.team.failures[0]).toMatch(/写作用域非法/)
    }
  })

  it('后一条坏快照被拒后，任务板保留**上一个合法状态**（不整场丢）', () => {
    const s = foldSession([mk(1, 'task-1', 1, ['src/a.ts']), mk(2, 'task-1', 2, ['/abs'])])
    expect(s.team.tasks[0]!.writeScopes).toEqual(['src/a.ts'])
    expect(s.team.failures).toHaveLength(1)
  })
})

describe('任务 description 契约（对齐 dsh subject/description 双段）', () => {
  const ev = (over: Record<string, unknown>) =>
    SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: { id: 'task-1', subject: 's', status: 'pending', blockedBy: [], revision: 1, ...over } })

  it('description 缺省为 `\'\'`（加字段前的旧事件 parse 后视为未写）', () => {
    const e = ev({})
    expect(e.type === 'team/task' && e.task.description).toBe('')
  })

  it('显式 description 投影进任务板', () => {
    const s = foldSession([ev({ description: '完整细节' })])
    expect(s.team.tasks[0]!.description).toBe('完整细节')
    expect(s.team.failures).toEqual([])
  })
})

describe('成员 error 字段（失败原因，对齐 dsh 快照）', () => {
  const ev = (over: Record<string, unknown>) =>
    SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: 'r', context: 'fresh', kind: 'temp', phase: 'provisioning', ...over } })

  it('error 可选（旧事件不带 → parse 通过且无该键）', () => {
    const e = ev({})
    expect(e.type === 'team/member' && e.member.error).toBeUndefined()
  })

  it('failed 带 error → 投影保留原因', () => {
    const s = foldSession([ev({}), ev({ phase: 'failed', error: '启动炸了' })])
    expect(s.team.members[0]).toMatchObject({ phase: 'failed', error: '启动炸了' })
    expect(s.team.failures).toEqual([])
  })
})

describe('成员 description 契约（对齐 dsh）', () => {
  const ev = (over: Record<string, unknown>) =>
    SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: 'r', description: '职责', context: 'fresh', kind: 'temp', phase: 'provisioning', ...over } })

  it('缺省为空串（加字段前的旧事件 parse 后视为未写）', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { id: 'mem-1', name: 'r', context: 'fresh', kind: 'temp', phase: 'provisioning' } })
    expect(e.type === 'team/member' && e.member.description).toBe('')
  })

  it('description 是身份字段：后续 stage 事件改它 → fold 拒（防职责说明静默丢失）', () => {
    const s = foldSession([ev({}), ev({ phase: 'active', description: '换了说法' })])
    expect(s.team.failures).toHaveLength(1)
    expect(s.team.failures[0]).toMatch(/身份字段不可变/)
  })
})

describe('任务回执契约（决策 13：team/task/result）', () => {
  const taskEvent = () =>
    SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: { id: 'task-1', subject: 's', status: 'in_progress', blockedBy: [], revision: 1 } })
  const resultEvent = (over: Record<string, unknown> = {}) =>
    SessionEvent.parse({ ...base, seq: 2, type: 'team/task/result', teamId: 's1', result: { taskId: 'task-1', status: 'completed', summary: 'done', by: 'lead', ...over } })

  it('obligations 缺省 []（加字段前旧事件兼容）', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: { id: 'task-1', subject: 's', status: 'pending', blockedBy: [], revision: 1 } })
    expect(e.type === 'team/task' && e.task.obligations).toEqual([])
  })

  it('回执投影进 results 流水；status 三态含 interrupted', () => {
    const s = foldSession([taskEvent(), resultEvent({ evidence: [{ command: 'npm test', exitCode: 0 }] })])
    expect(s.team.results).toHaveLength(1)
    expect(s.team.results[0]).toMatchObject({ taskId: 'task-1', status: 'completed', by: 'lead' })
    expect(s.team.results[0]!.evidence).toEqual([{ command: 'npm test', exitCode: 0 }])
    expect(s.team.failures).toEqual([])
  })

  it('**悬空回执**（引用不存在的任务）→ 拒应用 + 记违规', () => {
    const s = foldSession([resultEvent({ taskId: 'task-99' })])
    expect(s.team.results).toHaveLength(0)
    expect(s.team.failures).toHaveLength(1)
    expect(s.team.failures[0]).toMatch(/不存在的任务/)
  })
})
