import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { dispatchToolPoint, type ToolMetadata } from '@daluo/core'
import { applyDefaultPolicy } from '../src/cli-shared.ts'

/** 默认安全装配（spec/policy.md + sandbox.md）：真实 CLI 会话挂 policy——cwd 白名单 + bash 禁命令 + OS 沙箱注入。 */

const metaOf = (n: string): ToolMetadata | undefined =>
  n === 'bash' ? { readOnly: false, shell: true } : n === 'read_file' ? { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } } : undefined

const decisions: Context[] = []
afterEach(async () => {
  await Promise.all(decisions.splice(0).map((d) => d.fiber.dispose()))
})

describe('applyDefaultPolicy（CLI/server 默认装配）', () => {
  it('挂上后 bash 危险命令（rm -rf /）→ __policyDenied 拒绝', () => {
    const decision = new Context()
    decisions.push(decision)
    applyDefaultPolicy(decision, '/ws')
    const out = dispatchToolPoint(decision, { toolCallId: 'c', toolName: 'bash', input: { command: 'rm -rf /' }, meta: metaOf('bash') })
    expect(out.input).toMatchObject({ __policyDenied: expect.any(String) })
  })

  it('bash 逃逸 cwd（cd /）→ 拒绝；正常命令 → 注入 cwd + sandbox.workspace（OS 沙箱）', () => {
    const decision = new Context()
    decisions.push(decision)
    applyDefaultPolicy(decision, '/ws')

    const escape = dispatchToolPoint(decision, { toolCallId: 'e', toolName: 'bash', input: { command: 'cd / && ls' }, meta: metaOf('bash') })
    expect(escape.input).toMatchObject({ __policyDenied: expect.any(String) })

    const ok = dispatchToolPoint(decision, { toolCallId: 'o', toolName: 'bash', input: { command: 'echo hi' }, meta: metaOf('bash') })
    const input = ok.input as { cwd?: string; sandbox?: { workspace?: string } }
    expect(input.cwd).toBe('/ws')
    expect(input.sandbox).toEqual({ workspace: '/ws' }) // darwin sandbox-exec 激活键
  })

  it('read_file 逃逸 cwd 外 → 拒绝（白名单生效）', () => {
    const decision = new Context()
    decisions.push(decision)
    applyDefaultPolicy(decision, '/ws')
    const out = dispatchToolPoint(decision, { toolCallId: 'r', toolName: 'read_file', input: { path: '/etc/passwd' }, meta: metaOf('read_file') })
    expect(out.input).toMatchObject({ __policyDenied: expect.any(String) })
  })
})
