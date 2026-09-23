import { describe, expect, it } from 'vitest'

import { createEscalationTool, ProfileEscalation } from '../../src/agent/escalation.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { listAuthorization, persistedLedger } from '../../src/authorization/ledger.ts'

/**
 * 会话内档位提升是**授权对象**（S-01 的「两作用域」那一半，`spec/authorization.md`）。
 *
 * 缺口：提升过就只能**等进程结束**——「数不出来、撤不掉」在档位这条轴上的原话。
 * 现在：每次提升在**会话账本**里落一条 `profile:<档>`（带来源与时刻 ⇒ 可枚举），且**可撤销**（回落）。
 */

describe('提升 = 会话账本里的一条授权（可枚举、有来源）', () => {
  it('★ 提升落一条 session 授权：来源是运行期批准、时刻可查', () => {
    const e = new ProfileEscalation('read-only')
    expect(e.escalate('workspace', { at: '2026-09-22T10:00:00.000Z', detail: 'escalate 工具（用户批准）' })).toBe(true)
    const 条 = e.ledgerSnapshot['profile:workspace']!
    expect(条).toMatchObject({ decision: 'allow', scope: 'session', at: '2026-09-22T10:00:00.000Z' })
    expect(条.source).toMatchObject({ kind: 'runtime', detail: 'escalate 工具（用户批准）' })
  })

  it('★★ 会话作用域 = **不落盘**：`persistedLedger` 对它恒为空（机械保证，不靠调用方自觉）', () => {
    const e = new ProfileEscalation('read-only')
    e.escalate('workspace', { at: 't' })
    e.escalate('danger-full', { at: 't2' })
    expect(Object.keys(persistedLedger(e.ledgerSnapshot))).toEqual([])
  })

  it('★ 枚举：一次数得出「本会话提升了哪几档」，且带来源与时刻', () => {
    const e = new ProfileEscalation('read-only')
    e.escalate('workspace', { at: '2026-09-22T10:00:00.000Z' })
    const rows = listAuthorization(e.authorizations, [])
    expect(rows.map((r) => r.key)).toEqual(['profile:workspace'])
    expect(rows[0]).toMatchObject({ allowed: true, scope: 'session', at: '2026-09-22T10:00:00.000Z' })
    expect(rows[0]!.source!.kind).toBe('runtime')
  })

  it('拒绝批准 ⇒ 账本**不落**（没发生的事不该留下决定）', async () => {
    const e = new ProfileEscalation('read-only')
    const tool = createEscalationTool(e, async () => false)
    expect((await tool.run({ to: 'danger-full' })).kind).toBe('error')
    expect(e.ledgerSnapshot, '拒绝不记账').toEqual({})
  })
})

describe('★ 撤销：回落（此前只能等进程结束）', () => {
  it('撤销已提升的档 ⇒ 档位回落，且账本里那条变成 `null` 清除（留痕）', () => {
    const e = new ProfileEscalation('read-only')
    e.escalate('workspace', { at: 't1' })
    expect(e.profile).toBe('workspace')
    expect(e.revoke('workspace', { at: 't2' })).toBe(true)
    expect(e.profile, '撤销即回落').toBe('read-only')
    const 条 = e.ledgerSnapshot['profile:workspace']!
    expect(条.decision).toBeNull()
    expect(条.history.map((h) => h.decision), '留痕看得见「批准 → 撤销」').toEqual(['allow', null])
  })

  it('★ 多档提升时撤一档：只回落到**剩下那档**（不是一刀切回初始档）', () => {
    const e = new ProfileEscalation('read-only')
    e.escalate('workspace', { at: 't1' })
    e.escalate('danger-full', { at: 't2' })
    expect(e.revoke('danger-full', { at: 't3' })).toBe(true)
    expect(e.profile).toBe('workspace')
    expect(e.revoke('workspace', { at: 't4' })).toBe(true)
    expect(e.profile).toBe('read-only')
  })

  it('★ 撤销不是单向门：撤掉之后还能再提升（历史留痕两条决定）', () => {
    const e = new ProfileEscalation('read-only')
    e.escalate('workspace', { at: 't1' })
    e.revoke('workspace', { at: 't2' })
    expect(e.escalate('workspace', { at: 't3' })).toBe(true)
    expect(e.profile).toBe('workspace')
    expect(e.ledgerSnapshot['profile:workspace']!.history.map((h) => h.decision)).toEqual(['allow', null, 'allow'])
  })

  it('★ 没提升过的档 ⇒ false 且**不记账**（撤销动作本身也要有边界）', () => {
    const e = new ProfileEscalation('read-only')
    expect(e.revoke('workspace', { at: 't' })).toBe(false)
    expect(e.ledgerSnapshot).toEqual({})
    // 撤一档**没提升过**的（初始 workspace 时只有 danger-full 被提过）：tools 说撤 workspace ⇒ 无事可撤
    const 已提 = new ProfileEscalation('workspace')
    已提.escalate('danger-full', { at: 't1' })
    expect(已提.revoke('danger-full', { at: 't2' }), '提过的档撤得掉').toBe(true)
    expect(已提.revoke('workspace', { at: 't3' }), '没提过的档撤不了').toBe(false)
    expect(已提.ledgerSnapshot['profile:workspace'], '没提过的档不进账本').toBeUndefined()
  })

  it('★ 工具面：`action: "revoke"` **不需要审批通道**（收紧权限的方向不该再问一次）', async () => {
    const e = new ProfileEscalation('read-only')
    const 无通道 = createEscalationTool(e) // 无 askUser
    e.escalate('workspace', { at: 't1' })
    const out = await 无通道.run({ to: 'workspace', action: 'revoke' })
    expect(out.kind).toBe('success')
    expect(e.profile).toBe('read-only')
    // 而提升这条路在无通道时仍 fail-closed（既有判据，不回退）
    expect((await 无通道.run({ to: 'workspace' })).kind).toBe('error')
  })

  it('★ 接线：policy 消费回落（提升后 write 放行 → 撤销后回到 ask）', () => {
    const e = new ProfileEscalation('read-only')
    const policy = createPolicy({ cwd: '/w', forbiddenCommands: [], getProfile: () => e.profile })
    const writeExec = { toolCallId: 'c', toolName: 'write_file', input: { path: '/w/a.ts' }, meta: { readOnly: false, pathScoped: true, fileAccess: { op: 'write' as const } } } as never
    expect(policy(writeExec).kind, '初始 read-only ⇒ ask').toBe('ask')
    e.escalate('danger-full', { at: 't1' })
    expect(policy(writeExec).kind).toBe('allow')
    e.revoke('danger-full', { at: 't2' })
    expect(policy(writeExec).kind, '撤销后回到 ask（权限真的收回去了）').toBe('ask')
  })
})
