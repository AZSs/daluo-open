import { describe, expect, it } from 'vitest'

import { createSessionGrants } from '../../src/authorization/session-grants.ts'
import { authorizationKey, evaluateAuthorization, listAuthorization } from '../../src/authorization/ledger.ts'

/**
 * 会话授予（`spec/permission-response.md` 决策 3）：`allow-session` 选中后本会话内该工具免确认。
 *
 * 要锁死的性质：
 * ①**缺省是拒**（没批过就不免确认——缺省放行等于把确认关掉）；
 * ②**幂等**（同状态重复授予不灌账本、不重复留痕，同 S-01 口径）；
 * ③**可枚举**（总览数得出来，含来源与时刻）且**可撤销**（撤销后立刻不再免确认）；
 * ④撤销写的是 `null`（显式清除）而不是 `deny`——「本层不表态」不该等于「比原状更强的拒绝」。
 */

const 时刻 = (n: number) => `2026-09-22T0${n}:00:00.000Z`

describe('会话授予：缺省拒 / 幂等 / 可撤销', () => {
  it('★ 新建的授予对任何工具都是「没授过」（has = false）', () => {
    const g = createSessionGrants()
    expect(g.has('bash')).toBe(false)
    expect(g.has('write_file')).toBe(false)
    expect(g.snapshot()).toEqual({})
  })

  it('★ 授予后 has = true；撤销后立刻回到 false', () => {
    const g = createSessionGrants()
    expect(g.grant('bash', { at: 时刻(1) })).toBe(true)
    expect(g.has('bash')).toBe(true)
    expect(g.revoke('bash', { at: 时刻(2) })).toBe(true)
    expect(g.has('bash')).toBe(false)
  })

  it('★ 幂等：同状态重复授予/撤销 → changed = false 且**不重复留痕**', () => {
    const g = createSessionGrants()
    expect(g.grant('bash', { at: 时刻(1) })).toBe(true)
    expect(g.grant('bash', { at: 时刻(2) })).toBe(false) // 已经是 allow
    expect(g.snapshot()[authorizationKey({ kind: 'tool', name: 'bash' })]!.history.length).toBe(1)
    expect(g.revoke('bash', { at: 时刻(3) })).toBe(true)
    expect(g.revoke('bash', { at: 时刻(4) })).toBe(false) // 已经是清除
    // 撤销**没授过**的也不行（不留痕——否则总览会被空撤销灌满）
    expect(g.revoke('write_file', { at: 时刻(5) })).toBe(false)
    expect(g.snapshot()[authorizationKey({ kind: 'tool', name: 'write_file' })]).toBeUndefined()
  })

  it('★ 撤销写的是 `null` 显式清除（不是 deny）：条目在、决定是 null、仍可枚举', () => {
    const g = createSessionGrants()
    g.grant('bash', { at: 时刻(1), reason: '第一次' })
    g.revoke('bash', { at: 时刻(2), reason: '借机器给别人' })
    const 条 = g.snapshot()[authorizationKey({ kind: 'tool', name: 'bash' })]!
    expect(条.decision).toBeNull()
    expect(条.scope).toBe('session')
    expect(条.reason).toBe('借机器给别人')
    expect(条.history.length).toBe(2)
  })

  it('★ 可枚举：总览里看得见「谁在什么时候批的」（来源 + 时刻 + 人话名字）', () => {
    const g = createSessionGrants()
    g.grant('bash', { at: 时刻(1) })
    const 行 = g.list()
    expect(行.length).toBe(1)
    expect(行[0]!.key).toBe('tool:bash')
    expect(行[0]!.allowed).toBe(true)
    expect(行[0]!.basis).toBe('allow')
    expect(行[0]!.scope).toBe('session')
    expect(行[0]!.at).toBe(时刻(1))
    expect(行[0]!.source).toMatchObject({ kind: 'runtime', detail: 'permission-ask' })
    expect(行[0]!.description).toContain('bash')
    // 撤销之后**仍在总览里**（审计事实：我撤过它），只是不再放行
    g.revoke('bash', { at: 时刻(2) })
    expect(g.list()[0]!.allowed).toBe(false)
    expect(g.list()[0]!.basis).toBe('default') // 清除 ⇒ 回落类别缺省（拒）
  })

  it('★ 账本里是 `session` 作用域 ⇒ 不会被 `persistedLedger` 带上盘（绝不落文件）', async () => {
    const g = createSessionGrants()
    g.grant('bash', { at: 时刻(1) })
    const { persistedLedger } = await import('../../src/authorization/ledger.ts')
    expect(persistedLedger(g.snapshot())).toEqual({})
    // 而 `tool` 类别的缺省是拒——不注入 grants 的装配方行为逐字不变
    expect(evaluateAuthorization({ persistent: {} }, { kind: 'tool', name: 'bash' }).allowed).toBe(false)
    expect(listAuthorization({ persistent: {} }, [{ kind: 'tool', name: 'bash' }])[0]!.allowed).toBe(false)
  })
})
