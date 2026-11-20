import { describe, expect, it } from 'vitest'

import { ProfileEscalation, createEscalationTool } from '../../src/agent/escalation.ts'
import { createPolicy } from '../../src/agent/policy.ts'

/** 会话级权限升级（escalation）：运行时提升 profile + policy getProfile 消费。 */

describe('ProfileEscalation', () => {
  it('只能升不能降', () => {
    const e = new ProfileEscalation('read-only')
    expect(e.escalate('workspace')).toBe(true)
    expect(e.profile).toBe('workspace')
    expect(e.escalate('danger-full')).toBe(true)
    expect(e.profile).toBe('danger-full')
    expect(e.escalate('workspace')).toBe(false) // 不能降
    expect(e.profile).toBe('danger-full')
  })
})

describe('createEscalationTool', () => {
  it('ask 用户同意 → 提升 profile', async () => {
    const e = new ProfileEscalation('read-only')
    const tool = createEscalationTool(e, async () => true)
    const out = await tool.run({ to: 'workspace' })
    expect(out.kind).toBe('success')
    expect(e.profile).toBe('workspace')
  })

  it('用户拒绝 → 不提升', async () => {
    const e = new ProfileEscalation('read-only')
    const tool = createEscalationTool(e, async () => false)
    const out = await tool.run({ to: 'danger-full' })
    expect(out.kind).toBe('error')
    expect(e.profile).toBe('read-only')
  })

  it('无通道 → fail-closed 拒绝', async () => {
    const e = new ProfileEscalation('read-only')
    const tool = createEscalationTool(e)
    const out = await tool.run({ to: 'workspace' })
    expect(out.kind).toBe('error')
    expect(e.profile).toBe('read-only')
  })

  it('不能降级（已是 danger-full 再升 workspace）→ error', async () => {
    const e = new ProfileEscalation('danger-full')
    const tool = createEscalationTool(e, async () => true)
    const out = await tool.run({ to: 'workspace' })
    expect(out.kind).toBe('error')
  })
})

describe('policy getProfile 消费 escalation', () => {
  it('escalation 提升后，policy 用新 profile 自动放行（read-only → workspace 后 write 仍 ask，danger-full 后放行）', () => {
    const e = new ProfileEscalation('read-only')
    const policy = createPolicy({ cwd: '/w', forbiddenCommands: [], getProfile: () => e.profile })

    const writeExec = { toolCallId: 'c', toolName: 'write_file', input: { path: '/w/a.ts' }, meta: { readOnly: false, pathScoped: true, fileAccess: { op: 'write' as const } } } as never
    // read-only 下 write → ask
    expect(policy(writeExec).kind).toBe('ask')

    // 提升到 danger-full → write 放行
    e.escalate('danger-full')
    expect(policy(writeExec).kind).toBe('allow')
  })
})

// ── P1-10：escalation TTL + 审计摘要（2026-11-20） ────────────────────────────────────────
import { ESCALATION_TTL_ENV, escalationTtlMsFromEnv } from '../../src/agent/escalation.ts'

describe('escalation TTL（临时提升到期自动回落）', () => {
  it('★ 给了 ttlMs ⇒ 到期后 profile 回落到初始档（不用重启进程）；不给自己不会过期', () => {
    let now = Date.parse('2026-11-20T00:00:00.000Z')
    const e = new ProfileEscalation('read-only', () => now)
    expect(e.escalate('workspace', { ttlMs: 60_000 })).toBe(true)
    expect(e.profile).toBe('workspace')
    now += 30_000
    expect(e.profile, '未到期仍是提升后的档').toBe('workspace')
    now += 31_000
    expect(e.profile, '过期自动回落').toBe('read-only')
    // 过期后能再次提升（新一轮 TTL）
    expect(e.escalate('workspace', { ttlMs: 60_000 })).toBe(true)
    expect(e.profile).toBe('workspace')

    const 永久 = new ProfileEscalation('read-only', () => Date.parse('2030-01-01T00:00:00.000Z'))
    永久.escalate('workspace', { at: '2026-11-20T00:00:00.000Z' })
    expect(永久.profile).toBe('workspace')
  })

  it('审计摘要：列出提升/撤销、来源、到期状态（纯派生）', () => {
    let now = Date.parse('2026-11-20T00:00:00.000Z')
    const e = new ProfileEscalation('read-only', () => now)
    e.escalate('workspace', { at: '2026-11-20T00:00:00.000Z', detail: 'escalate 工具（用户批准）', ttlMs: 60_000 })
    e.escalate('danger-full', { at: '2026-11-20T00:00:01.000Z', detail: 'escalate 工具（用户批准）' })
    expect(e.summary()).toEqual([
      'danger-full：allow（2026-11-20T00:00:01.000Z 由 escalate 工具（用户批准）；不过期）',
      'workspace：allow（2026-11-20T00:00:00.000Z 由 escalate 工具（用户批准）；至 2026-11-20T00:01:00.000Z）',
    ])
    now += 120_000
    expect(e.summary().join('\n')).toContain('已过期（2026-11-20T00:01:00.000Z）')
  })

  it('工具成功文案带「N 秒后自动回落」；env 旋钮只认正整数', async () => {
    const e = new ProfileEscalation('read-only')
    const tool = createEscalationTool(e, async () => true, { ttlMs: () => 90_000 })
    const out = await tool.run({ to: 'workspace' })
    expect(out.kind).toBe('success')
    expect((out as { output: string }).output).toContain('90 秒后自动回落到 read-only')

    expect(escalationTtlMsFromEnv({ [ESCALATION_TTL_ENV]: '60000' })).toBe(60_000)
    expect(escalationTtlMsFromEnv({ [ESCALATION_TTL_ENV]: '  ' })).toBeUndefined()
    expect(escalationTtlMsFromEnv({ [ESCALATION_TTL_ENV]: '0' })).toBeUndefined()
    expect(escalationTtlMsFromEnv({ [ESCALATION_TTL_ENV]: 'abc' })).toBeUndefined()
    expect(escalationTtlMsFromEnv({})).toBeUndefined()
  })
})

describe('escalate 工具的 status（审计摘要入口）', () => {
  it('★ status 不需要 to：空记录如实说；有记录时列出档位/来源/到期', async () => {
    const e = new ProfileEscalation('read-only')
    const tool = createEscalationTool(e, async () => true)
    const 空 = await tool.run({ action: 'status' })
    expect(空.kind).toBe('success')
    expect((空 as { output: string }).output).toContain('没有提升记录')

    await tool.run({ to: 'workspace' })
    const 有 = await tool.run({ action: 'status' })
    expect((有 as { output: string }).output).toContain('workspace：allow')
    expect((有 as { output: string }).output).toContain('escalate 工具（用户批准）')
  })
})
