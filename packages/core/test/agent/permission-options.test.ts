import { describe, expect, it } from 'vitest'

import {
  effectOfOption,
  permissionOptionsFor,
  resolvePermissionAnswer,
} from '../../src/agent/permission-options.ts'

/**
 * 权限选项的投影与解析（`spec/permission-response.md` 决策 1）——**纯函数**。
 *
 * 要锁死的三条性质：
 * ①**选项由请求方给出**，且「不给会话选项」是真的会给（`plan` 只读约束 / 交互式终端）；
 * ②**效果预置在选项里**（按钮与效果一一对应——不出现「按钮说 A、效果是 B」）；
 * ③无效应答**不猜**（未知 `optionId` / 只喊 `modify` 没给输入 ⇒ `undefined`，由调用方按拒收尾）。
 */

describe('permissionOptionsFor：选项由请求方给出', () => {
  it('★ once 档（plan 只读约束 / 交互式终端）**不给** allow-session', () => {
    const 选项 = permissionOptionsFor({ 可会话记忆: false, 允许改写: false })
    expect(选项.map((o) => o.optionId)).toEqual(['allow-once', 'deny'])
    expect(选项.some((o) => o.optionId === 'allow-session')).toBe(false)
  })

  it('★ session 档（ask.paths / ask.commands / profile 降级）给 allow-session', () => {
    const 选项 = permissionOptionsFor({ 可会话记忆: true, 允许改写: false })
    expect(选项.map((o) => o.optionId)).toEqual(['allow-once', 'allow-session', 'deny'])
  })

  it('允许改写 ⇒ 含 modify；不允许 ⇒ 不含（且 deny 恒在，永不出现「没有按钮」的确认条）', () => {
    expect(permissionOptionsFor({ 可会话记忆: false, 允许改写: true }).map((o) => o.optionId))
      .toEqual(['allow-once', 'modify', 'deny'])
    for (const 可会话记忆 of [true, false]) {
      for (const 允许改写 of [true, false]) {
        const 选项 = permissionOptionsFor({ 可会话记忆, 允许改写 })
        expect(选项.some((o) => o.optionId === 'deny')).toBe(true)
        expect(选项.length).toBeGreaterThan(0)
      }
    }
  })

  it('★ 效果预置在选项里：optionId 与 effect.kind 一一对应（不出现「按钮说 A、效果是 B」）', () => {
    const 对应: Record<string, string> = {
      'allow-once': 'allow',
      'allow-session': 'allow-session',
      modify: 'modify',
      deny: 'deny',
    }
    for (const 选项 of permissionOptionsFor({ 可会话记忆: true, 允许改写: true })) {
      expect(选项.effect.kind, `${选项.optionId} 的效果`).toBe(对应[选项.optionId])
    }
  })

  it('会话选项带说明（用户要能知道它意味着什么、以及能撤）', () => {
    const 会话 = permissionOptionsFor({ 可会话记忆: true, 允许改写: false }).find((o) => o.optionId === 'allow-session')
    expect(会话?.description).toContain('本会话')
  })
})

describe('effectOfOption / resolvePermissionAnswer：唯一解析处（不猜）', () => {
  const 全 = permissionOptionsFor({ 可会话记忆: true, 允许改写: true })

  it('未知 optionId → undefined（拼错一个字符串不许变成一次授权）', () => {
    expect(effectOfOption(全, 'allow-sessionn')).toBeUndefined()
    expect(resolvePermissionAnswer(全, { optionId: 'allow-sessionn' })).toBeUndefined()
  })

  it('★ 无 optionId（旧客户端 / askUser 布尔路）→ 只看 allow；**不可能**得到会话语义', () => {
    expect(resolvePermissionAnswer(全, { allow: true })).toEqual({ kind: 'allow' })
    expect(resolvePermissionAnswer(全, { allow: false })).toEqual({ kind: 'deny' })
    expect(resolvePermissionAnswer(全, {})).toEqual({ kind: 'deny' })
    // 旧路上就算客户端硬回一个会话 id，也解析不出会话语义（**没有选项可解析**）：
    // 这正是「legacy 不许撒谎」的落点。
    expect(resolvePermissionAnswer([], { optionId: 'allow-session', allow: true })).toBeUndefined()
  })

  it('选项态按 id 定（比布尔更精确）：allow-session 带 allow:false 也算会话放行', () => {
    expect(resolvePermissionAnswer(全, { optionId: 'allow-session', allow: false })).toEqual({ kind: 'allow-session' })
    expect(resolvePermissionAnswer(全, { optionId: 'allow-once' })).toEqual({ kind: 'allow' })
    expect(resolvePermissionAnswer(全, { optionId: 'deny', allow: true })).toEqual({ kind: 'deny' })
  })

  it('★ 改后批准必须**带**改写输入：只喊 modify 却没给输入 → 无效应答', () => {
    expect(resolvePermissionAnswer(全, { optionId: 'modify' })).toBeUndefined()
    expect(resolvePermissionAnswer(全, { optionId: 'modify', modifiedInput: undefined })).toBeUndefined()
    expect(resolvePermissionAnswer(全, { optionId: 'modify', modifiedInput: { command: 'echo hi' } }))
      .toEqual({ kind: 'modify', input: { command: 'echo hi' } })
  })

  it('请求方没给 modify 选项时，回 modify 也无效（选项是请求方给的，不是呈现方声明的）', () => {
    const 不改 = permissionOptionsFor({ 可会话记忆: true, 允许改写: false })
    expect(resolvePermissionAnswer(不改, { optionId: 'modify', modifiedInput: { command: 'echo hi' } })).toBeUndefined()
  })
})

describe('riskLevel 进投影（spec/permission-response.md 演进 S-03）：「给哪些选项」的输入从触发档扩到风险档', () => {
  it('★ critical ⇒ 砍掉 allow-session（即使请求方说可会话记忆）——critical 的确认机械地不可能制造授予', () => {
    const 选项 = permissionOptionsFor({ 可会话记忆: true, 允许改写: true, 风险档: 'critical' })
    expect(选项.some((o) => o.optionId === 'allow-session')).toBe(false)
    // 但「允许一次 / 改后批准 / 拒绝」都还在——砍的是**持久化资格**，不是确认本身
    expect(选项.map((o) => o.optionId)).toEqual(['allow-once', 'modify', 'deny'])
  })

  it.each(['low', 'medium', 'high'] as const)('正例：%s ⇒ 会话档照常在（砍档只砍 critical，不一律砍光）', (档) => {
    const 选项 = permissionOptionsFor({ 可会话记忆: true, 允许改写: false, 风险档: 档 })
    expect(选项.some((o) => o.optionId === 'allow-session')).toBe(true)
  })

  it('缺省不传风险档 ⇒ 不裁任何档（没声明风险就不裁剪——不替请求方发明风险档）', () => {
    const 选项 = permissionOptionsFor({ 可会话记忆: true, 允许改写: false })
    expect(选项.some((o) => o.optionId === 'allow-session')).toBe(true)
  })
})

/**
 * 「总是允许（写进设置）」这一档（`spec/permission-response.md` 演进「刀67b」）。
 *
 * 它和会话授予的区别就在**范围与寿命**：会话授予按工具记、活到进程结束；这一档按请求方给的那条
 * **规则**记、写进设置（跨会话）。所以这里要锁死的是「规则是**预置在选项里**的」——呈现方只回 id，
 * 不许它（或通道）自己推导该写什么。
 */
describe('allow-persist（刀67b）：规则预置在选项里', () => {
  const 规则 = { action: 'allow', tool: 'bash', prefix: 'npm test' } as const

  it('请求方给了持久规则 ⇒ 多一档，且 effect 里带着**同一条**规则（不是让呈现方猜）', () => {
    const 选项 = permissionOptionsFor({ 可会话记忆: true, 允许改写: false, 持久规则: 规则 })
    expect(选项.map((o) => o.optionId)).toEqual(['allow-once', 'allow-session', 'allow-persist', 'deny'])
    const 档 = 选项.find((o) => o.optionId === 'allow-persist')
    expect(档?.effect).toEqual({ kind: 'allow-persist', rule: 规则 })
  })

  it('★ 说明里写明**落点**与**撤销方式**（写设置这件事必须可追溯）', () => {
    const 档 = permissionOptionsFor({ 可会话记忆: true, 允许改写: false, 持久规则: 规则 })
      .find((o) => o.optionId === 'allow-persist')
    expect(档?.description).toContain('permission.rules')
    expect(档?.description, '要说清这条规则的范围').toContain('allow bash ← npm test')
  })

  it('★ 没有持久规则 ⇒ 不出现这一档（说不清范围就不给这个按钮，不是"留个缺省"）', () => {
    expect(permissionOptionsFor({ 可会话记忆: true, 允许改写: true }).some((o) => o.optionId === 'allow-persist')).toBe(false)
  })

  it('deny 恒在末位（多几档都不影响「末位是拒绝」这个契约）', () => {
    const 选项 = permissionOptionsFor({ 可会话记忆: true, 允许改写: true, 持久规则: 规则 })
    expect(选项.at(-1)?.optionId).toBe('deny')
    expect(选项.map((o) => o.optionId)).toEqual(['allow-once', 'allow-session', 'allow-persist', 'modify', 'deny'])
  })

  it('应答解析：回 allow-persist ⇒ 效果与规则原样带出（不是退化成一个匿名 allow）', () => {
    const 选项 = permissionOptionsFor({ 可会话记忆: true, 允许改写: false, 持久规则: 规则 })
    expect(resolvePermissionAnswer(选项, { optionId: 'allow-persist' })).toEqual({ kind: 'allow-persist', rule: 规则 })
  })
})
