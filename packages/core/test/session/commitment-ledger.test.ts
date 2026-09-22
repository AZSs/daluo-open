import { describe, expect, it } from 'vitest'

import {
  advanceCommitments,
  commitmentsFromEvents,
  describeBroken,
  DEFAULT_BROKEN_TURNS,
  type CommitmentState,
} from '../../src/session/commitment-ledger.ts'
import { commitmentReminders } from '../../src/agent/request-step.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 未兑现承诺账本（spec/agent-runner.md 演进「承诺账本」，G4-38 / H#5、H§2.3#1）。
 *
 * 缺陷对象：agent 在对话里许下的承诺、留下的 TODO、未验证的假设——**没有任何检测器**盯着它们；
 * `goal`/`todo` 只是「记下来」，没有「久了没兑现就告警」。参考实现 spica
 * `src/workflow/foreshadow-machine.ts:40`（`advanceForeshadow`：`plant`/`resolve`/`checkBroken`
 * 三动作，纯函数返回 `{state, ops}`；超阈值标 `broken` 并**产出 op**，副作用交编排层）。
 * 把「伏笔」抽象掉就是**「任何被承诺但未完成的事」**。
 */

const 状态 = (over: Partial<CommitmentState> = {}): CommitmentState => ({ currentTurn: 0, commitments: [], ...over })

describe('advanceCommitments（纯状态机：plant / resolve / checkBroken）', () => {
  it('plant ⇒ 记下承诺（状态 pending，记埋设轮次），无副作用 op', () => {
    const { state, ops } = advanceCommitments(状态({ currentTurn: 3 }), { type: 'plant', id: 'c1', desc: '补 README 的安装节' })
    expect(ops).toEqual([])
    expect(state.commitments).toEqual([{ id: 'c1', desc: '补 README 的安装节', status: 'pending', plantedTurn: 3 }])
  })

  it('★ 幂等之一：同 id 再 plant ⇒ **不覆盖**（原描述与原轮次都保留）', () => {
    const 甲 = advanceCommitments(状态({ currentTurn: 1 }), { type: 'plant', id: 'c1', desc: '原话' }).state
    const { state, ops } = advanceCommitments({ ...甲, currentTurn: 5 }, { type: 'plant', id: 'c1', desc: '改口' })
    expect(ops).toEqual([])
    expect(state.commitments).toEqual([{ id: 'c1', desc: '原话', status: 'pending', plantedTurn: 1 }])
  })

  it('resolve ⇒ 记回收轮次；★幂等之二：不存在的 id **无副作用**（状态引用都不变）', () => {
    const s0 = 状态({ currentTurn: 2 })
    const miss = advanceCommitments(s0, { type: 'resolve', id: 'nope' })
    expect(miss.ops).toEqual([])
    expect(miss.state, '不存在的 id 不产生新状态对象').toBe(s0)

    const 埋 = advanceCommitments(状态({ currentTurn: 1 }), { type: 'plant', id: 'c1', desc: 'x' }).state
    const { state } = advanceCommitments({ ...埋, currentTurn: 4 }, { type: 'resolve', id: 'c1' })
    expect(state.commitments[0]).toMatchObject({ status: 'resolved', resolvedTurn: 4 })
  })

  it('已 resolved 再 resolve ⇒ 无副作用（不重复记回收轮次）', () => {
    const 甲 = advanceCommitments(状态({ currentTurn: 1 }), { type: 'plant', id: 'c1', desc: 'x' }).state
    const 乙 = advanceCommitments({ ...甲, currentTurn: 2 }, { type: 'resolve', id: 'c1' }).state
    const 丙 = advanceCommitments({ ...乙, currentTurn: 3 }, { type: 'resolve', id: 'c1' })
    expect(丙.state.commitments[0]).toMatchObject({ resolvedTurn: 2 })
  })

  it('★ checkBroken：超阈值仍未回收 ⇒ 标 broken 并**产出 op**（副作用交编排层，状态机自己不写日志）', () => {
    const 甲 = advanceCommitments(状态({ currentTurn: 1 }), { type: 'plant', id: 'c1', desc: 'x' }).state
    const { state, ops } = advanceCommitments({ ...甲, currentTurn: 12 }, { type: 'checkBroken', threshold: 10 })  // 12−1=11 > 10
    expect(ops).toEqual([{ kind: 'warn-broken', id: 'c1', plantedTurn: 1 }])
    expect(state.commitments[0]).toMatchObject({ status: 'broken' })
  })

  it('阈值判定是**严格大于**（恰好等于不算断线）；已 resolved 的不查', () => {
    const 甲 = advanceCommitments(状态({ currentTurn: 1 }), { type: 'plant', id: 'c1', desc: 'x' }).state
    expect(advanceCommitments({ ...甲, currentTurn: 12 }, { type: 'checkBroken', threshold: 10 }).ops).toHaveLength(1) // 11 > 10
    expect(advanceCommitments({ ...甲, currentTurn: 11 }, { type: 'checkBroken', threshold: 10 }).ops, '恰好等于不算断线（严格大于）').toHaveLength(0)

    const 乙 = advanceCommitments({ ...甲, currentTurn: 2 }, { type: 'resolve', id: 'c1' }).state
    expect(advanceCommitments({ ...乙, currentTurn: 999 }, { type: 'checkBroken', threshold: 10 }).ops).toHaveLength(0)
  })

  it('★ 幂等：第二次 checkBroken **不重复产出** op（已 broken 的不再告警）', () => {
    const 甲 = advanceCommitments(状态({ currentTurn: 1 }), { type: 'plant', id: 'c1', desc: 'x' }).state
    const 一 = advanceCommitments({ ...甲, currentTurn: 20 }, { type: 'checkBroken', threshold: 5 })
    expect(一.ops).toHaveLength(1)
    expect(advanceCommitments({ ...一.state, currentTurn: 21 }, { type: 'checkBroken', threshold: 5 }).ops).toHaveLength(0)
  })

  it('默认阈值是常量（可审计；本仓口径 = 轮）', () => {
    expect(DEFAULT_BROKEN_TURNS).toBeGreaterThan(0)
  })

  it('describeBroken：人话能直接进提醒（含 id 与埋设轮次）', () => {
    const text = describeBroken({ kind: 'warn-broken', id: 'c1', plantedTurn: 3 })
    expect(text).toContain('c1')
    expect(text).toContain('3')
  })
})

describe('commitmentsFromEvents（账本从**事件日志**推导，不另立真相）', () => {
  const ev = (seq: number, e: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq, ts: '2026-09-21T00:00:00.000Z', ...e }) as SessionEvent
  const 清单 = (seq: number, todos: { id: string; content: string; status: string }[]): SessionEvent =>
    ev(seq, { type: 'todo/update', todos })

  it('★ 未完成项 ⇒ plant；之后清单里没了/完成了 ⇒ resolve', () => {
    const state = commitmentsFromEvents([
      ev(1, { type: 'session/created' }),
      清单(2, [{ id: 't1', content: '补测试', status: 'pending' }, { id: 't2', content: '写文档', status: 'completed' }]),
      清单(3, [{ id: 't1', content: '补测试', status: 'completed' }]),
    ])
    expect(state.commitments).toHaveLength(1)
    expect(state.commitments[0]).toMatchObject({ id: 't1', status: 'resolved' })
    expect(state.currentTurn, '当前轮次 = 最后一条事件的 seq').toBe(3)
  })

  it('★ 没完成且一直挂着 ⇒ 仍是 pending（账本的用处：它不会自己消失）', () => {
    const state = commitmentsFromEvents([清单(1, [{ id: 't1', content: '补测试', status: 'pending' }])])
    expect(state.commitments[0]).toMatchObject({ status: 'pending', plantedTurn: 1 })
  })


describe('commitmentReminders（request-step 用的提醒清单：纯函数 + 跨轮去重）', () => {
  const ev = (seq: number, e: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq, ts: '2026-09-21T00:00:00.000Z', ...e }) as SessionEvent
  const 事件 = (末尾: number): SessionEvent[] => [
    ev(1, { type: 'session/created' }),
    ev(2, { type: 'todo/update', todos: [{ id: 't1', content: '补测试', status: 'pending' }] }),
    ev(末尾, { type: 'message/user', content: '继续' }),
  ]

  it('★ 超过阈值仍在册 ⇒ 一条提醒；同一承诺**不重复提醒**（断线是状态不是新闻）', () => {
    const warned = new Set<string>()
    expect(commitmentReminders(事件(20), warned, 10)).toHaveLength(1)
    expect(commitmentReminders(事件(21), warned, 10), '第二轮不再提醒').toHaveLength(0)
  })

  it('没超阈值 ⇒ 不提醒（别打扰正常节奏）', () => {
    expect(commitmentReminders(事件(5), new Set<string>(), 10)).toHaveLength(0)
  })

  it('已完成的承诺 ⇒ 到死都不提醒', () => {
    const 完成 = [
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'todo/update', todos: [{ id: 't1', content: '补测试', status: 'pending' }] }),
      ev(3, { type: 'todo/update', todos: [{ id: 't1', content: '补测试', status: 'completed' }] }),
      ev(50, { type: 'message/user', content: '很久以后' }),
    ]
    expect(commitmentReminders(完成, new Set<string>(), 10)).toHaveLength(0)
  })
})
})
