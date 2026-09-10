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
