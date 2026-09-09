import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createPolicy, isPolicyDenied } from '../../src/agent/policy.ts'
import type { PendingToolCall } from '../../src/hooks/decision-points.ts'

/** 权限策略（spec/policy.md）：cwd 白名单 + bash 禁命令。拒绝= __policyDenied 标记，不 throw。 */

const cwd = '/home/user/work'

function call(partial: Partial<PendingToolCall> & { toolName: string }): PendingToolCall {
  return { toolCallId: 'c1', input: {}, ...partial }
}

describe('createPolicy cwd 白名单', () => {
  it('read_file 在 cwd 内 → 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'read_file', input: { path: resolve(cwd, 'a.txt') } }))
    expect(isPolicyDenied(out.input)).toBe(false)
  })

  it('read_file 逃逸 cwd（../）→ 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'read_file', input: { path: resolve(cwd, '../etc/passwd') } }))
    expect(isPolicyDenied(out.input)).toBe(true)
    const in_ = out.input as { __policyDenied?: string }; expect(in_.__policyDenied).toMatch(/权限|cwd|外/)
  })

  it('write_file 绝对路径出 cwd → 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'write_file', input: { path: '/tmp/x.txt', content: 'x' } }))
    expect(isPolicyDenied(out.input)).toBe(true)
  })

  it('非路径工具（无 path）→ 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'some_tool', input: { x: 1 } }))
    expect(isPolicyDenied(out.input)).toBe(false)
  })

  it('相对路径放行时重写为 cwd 内绝对（与白名单判定一致）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'read_file', input: { path: 'a.txt' } }))
    expect(isPolicyDenied(out.input)).toBe(false)
    const rewritten = out.input as { path: string }
    expect(rewritten.path).toBe(resolve(cwd, 'a.txt')) // 已重写为绝对，工具不再按进程 cwd 解析
  })
})

describe('createPolicy bash 禁命令', () => {
  it('bash echo → 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: ['rm -rf /'] })
    const out = policy(call({ toolName: 'bash', input: { command: 'echo hi' } }))
    expect(isPolicyDenied(out.input)).toBe(false)
  })

  it('bash rm -rf / → 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: ['rm -rf /'] })
    const out = policy(call({ toolName: 'bash', input: { command: 'rm -rf /' } }))
    expect(isPolicyDenied(out.input)).toBe(true)
  })

  it('禁命令用子串匹配（含在更长命令中）→ 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: ['rm -rf /'] })
    const out = policy(call({ toolName: 'bash', input: { command: 'cd /tmp && rm -rf /' } }))
    expect(isPolicyDenied(out.input)).toBe(true)
  })

  it('bash 放行时注入 cwd（命令默认在工作目录执行）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'bash', input: { command: 'echo hi' } }))
    expect(isPolicyDenied(out.input)).toBe(false)
    const input = out.input as { cwd?: string }
    expect(input.cwd).toBe(cwd)
  })

  it('bash 路径逃逸（cd /）→ 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'bash', input: { command: 'cd / && ls' } }))
    expect(isPolicyDenied(out.input)).toBe(true)
  })

  it('不传 forbiddenCommands 时默认表兜底（rm -rf / 被拒）', () => {
    const policy = createPolicy({ cwd }) // 不传 → 用 DEFAULT_FORBIDDEN
    const out = policy(call({ toolName: 'bash', input: { command: 'rm -rf / --no-preserve-root' } }))
    expect(isPolicyDenied(out.input)).toBe(true)
  })
})

describe('createPolicy enableBashSandbox（默认安全装配的 OS 沙箱注入）', () => {
  it('enableBashSandbox: true → 放行 bash 注入 sandbox.workspace=cwd', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], enableBashSandbox: true })
    const out = policy(call({ toolName: 'bash', input: { command: 'echo hi' } }))
    expect(isPolicyDenied(out.input)).toBe(false)
    const input = out.input as { sandbox?: { workspace?: string } }
    expect(input.sandbox).toEqual({ workspace: cwd }) // darwin 下 sandbox-exec 生效
  })

  it('缺省（false）→ 不注入 sandbox（测试/非 darwin 环境保原语义）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'bash', input: { command: 'echo hi' } }))
    const input = out.input as { sandbox?: unknown; cwd?: string }
    expect(input.cwd).toBe(cwd)
    expect(input.sandbox).toBeUndefined()
  })
})
