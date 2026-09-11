import { describe, expect, it } from 'vitest'

import { SessionEvent } from '../../src/session/event/schema.ts'
import { emptySession, foldSession } from '../../src/session/fold.ts'

/**
 * team/* 事件契约与 fold 投影（spec/agent-team.md）。
 * 红线：契约是基座第一块石头——本测试与 schema/fold 同 commit。
 */

const base = { sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z' }

describe('team/member 契约与投影', () => {
  it('parse 通过 + fold 进 roster', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { name: 'reviewer', context: 'fresh', phase: 'active' } })
    const s = foldSession([e])
    expect(s.team.members).toEqual([{ name: 'reviewer', context: 'fresh', phase: 'active' }])
  })

  it('同名后续事件覆盖 phase（provisioning → active）', () => {
    const mk = (phase: string) => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { name: 'r', context: 'fresh', phase } })
    const s = foldSession([mk('provisioning'), mk('active')])
    expect(s.team.members).toHaveLength(1)
    expect(s.team.members[0]!.phase).toBe('active')
  })

  it('context 只接受 fresh/fork；phase 只接受三态', () => {
    expect(() => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { name: 'r', context: 'other', phase: 'active' } })).toThrow()
    expect(() => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { name: 'r', context: 'fresh', phase: 'unknown' } })).toThrow()
  })

  it('name 非空', () => {
    expect(() => SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { name: '', context: 'fresh', phase: 'active' } })).toThrow()
  })
})

describe('team/message 契约与投影', () => {
  it('parse 通过 + fold 按序累积（对等：sender 与 target 可以是任意成员）', () => {
    const msg = (id: string, from: string, to: string) =>
      SessionEvent.parse({ ...base, type: 'team/message', teamId: 's1', message: { id, senderName: from, targetName: to, content: `hi ${to}` } })
    const s = foldSession([msg('m1', 'reviewer', 'explorer'), msg('m2', 'explorer', 'reviewer')])
    expect(s.team.messages.map((m) => `${m.senderName}->${m.targetName}`)).toEqual(['reviewer->explorer', 'explorer->reviewer'])
  })

  it('sender/target 非空（缺则 parse 拒）', () => {
    expect(() => SessionEvent.parse({ ...base, type: 'team/message', teamId: 's1', message: { id: 'm1', senderName: '', targetName: 'x', content: 'c' } })).toThrow()
  })
})

describe('team/task 契约与投影', () => {
  const task = (over: Record<string, unknown> = {}) => ({
    id: 'task-1', subject: '审查 diff', status: 'pending', blockedBy: [], revision: 0, ...over,
  })

  it('parse 通过 + fold 进任务板', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: task() })
    expect(foldSession([e]).team.tasks).toHaveLength(1)
  })

  it('同 id 后续快照覆盖（revision 演进，不累积多行）', () => {
    const mk = (revision: number, status: string, owner?: string) =>
      SessionEvent.parse({ ...base, type: 'team/task', teamId: 's1', task: task({ revision, status, ...(owner ? { ownerName: owner } : {}) }) })
    const s = foldSession([mk(0, 'pending'), mk(1, 'in_progress', 'reviewer'), mk(2, 'completed', 'reviewer')])
    expect(s.team.tasks).toHaveLength(1)
    expect(s.team.tasks[0]).toMatchObject({ status: 'completed', ownerName: 'reviewer', revision: 2 })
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
    expect(emptySession().team).toEqual({ members: [], messages: [], tasks: [], inboxCursors: new Map() })
  })

  it('team 事件不污染 messages（协作态独立投影）', () => {
    const e = SessionEvent.parse({ ...base, type: 'team/member', teamId: 's1', member: { name: 'r', context: 'fresh', phase: 'active' } })
    expect(foldSession([e]).messages).toEqual([])
  })
})

describe('team 事件契约防回归（改名后的字段形态锁定）', () => {
  it('team/member 用 context 字段（非 provider）——防回退到撞义命名', () => {
    const ok = {
      sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/member', teamId: 's1',
      member: { name: 'r', context: 'fresh', phase: 'active' },
    }
    expect(SessionEvent.parse(ok)).toMatchObject({ type: 'team/member' })

    // 旧名 provider 必须被拒——它的语义是「上下文来源」，与「模型供应商」撞义
    // （Tianshu council 的 provider 才是模型供应商；一旦引入议会模式两者会并存）。
    const legacy = { ...ok, member: { name: 'r', provider: 'fresh', phase: 'active' } }
    expect(() => SessionEvent.parse(legacy)).toThrow()
  })

  it('成员模型不在事件里（模型是运行时装配，非协作真相）', () => {
    const withModel = {
      sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/member', teamId: 's1',
      member: { name: 'r', context: 'fresh', phase: 'active', model: 'glm-4' },
    }
    // zod 默认 strip 未知键——model 被丢弃，不进契约
    const parsed = SessionEvent.parse(withModel)
    expect(parsed.type === 'team/member' ? parsed.member : null).not.toHaveProperty('model')
  })
})

describe('team/inbox-read 契约（已读游标，spec 决策 10）', () => {
  it('合法事件 parse 通过（member + 非负 cursor）', () => {
    const e = {
      sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/inbox-read', teamId: 's1', member: 'a', cursor: 2,
    }
    expect(SessionEvent.parse(e)).toMatchObject({ type: 'team/inbox-read', cursor: 2 })
  })

  it('负 cursor / 非整数 → 拒（fail loud）', () => {
    const base = {
      sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z',
      type: 'team/inbox-read', teamId: 's1', member: 'a',
    }
    expect(() => SessionEvent.parse({ ...base, cursor: -1 })).toThrow()
    expect(() => SessionEvent.parse({ ...base, cursor: 1.5 })).toThrow()
  })
})
