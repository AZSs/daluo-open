import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createPolicy, isPolicyDenied, isPolicyAsk } from '../../src/agent/policy.ts'
import type { PendingToolCall } from '../../src/hooks/decision-points.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'

/** 权限策略（spec/policy.md）：cwd 白名单 + bash 禁命令。拒绝= __policyDenied 标记，不 throw。 */

const cwd = '/home/user/work'

/** 测试按 toolName 声明 call，helper 补全执行元数据（policy 现读 meta 而非 toolName 判分支）。 */
function metaOf(toolName: string): ToolMetadata | undefined {
  const map: Record<string, ToolMetadata> = {
    read_file: { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } },
    write_file: { readOnly: false, pathScoped: true, fileAccess: { op: 'write' } },
    edit: { readOnly: false, pathScoped: true, fileAccess: { op: 'edit' } },
    bash: { readOnly: false, shell: true },
    lsp: { readOnly: true, pathScoped: true },
  }
  return map[toolName]
}

function call(partial: Partial<PendingToolCall> & { toolName: string }): PendingToolCall {
  return { toolCallId: 'c1', input: {}, ...partial, meta: partial.meta ?? metaOf(partial.toolName) }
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

describe('createPolicy lsp 路径门（spec/c3-lsp.md 演进）', () => {
  it('lsp 查 cwd 内文件 → 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'lsp', input: { operation: 'hover', path: resolve(cwd, 'a.ts') } }))
    expect(isPolicyDenied(out.input)).toBe(false)
  })

  it('lsp 查 cwd 外文件 → 拒绝（只读工具也受 cwd 白名单约束）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'lsp', input: { operation: 'hover', path: resolve(cwd, '../etc/x.ts') } }))
    expect(isPolicyDenied(out.input)).toBe(true)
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

describe('createPolicy ask 规则（allow/ask/deny 三态，spec/c1-permission-ask.md）', () => {
  it('write_file 命中 ask.paths（.env）→ __policyAsk（非放行非拒）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ask: { paths: ['.env', '.daluo'] } })
    const out = policy(call({ toolName: 'write_file', input: { path: resolve(cwd, '.env'), content: 'x' } }))
    expect(isPolicyDenied(out.input)).toBe(false) // 不是硬拒
    expect(isPolicyAsk(out.input)).toBe(true)
    const ask = out.input as { __policyAsk?: string }
    expect(ask.__policyAsk).toContain('.env')
  })

  it('ask.paths 目录前缀命中子路径（.daluo/foo）→ ask', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ask: { paths: ['.daluo'] } })
    const out = policy(call({ toolName: 'read_file', input: { path: resolve(cwd, '.daluo/memory.jsonl') } }))
    expect(isPolicyAsk(out.input)).toBe(true)
  })

  it('bash 命中 ask.commands 子串 → __policyAsk', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ask: { commands: ['git push'] } })
    const out = policy(call({ toolName: 'bash', input: { command: 'git push origin main' } }))
    expect(isPolicyAsk(out.input)).toBe(true)
  })

  it('deny 硬规则优先于 ask（命令同时命中 forbidden 与 ask → 拒绝非询问）', () => {
    const policy = createPolicy({
      cwd, forbiddenCommands: ['rm -rf /'], ask: { commands: ['rm -rf'] },
    })
    const out = policy(call({ toolName: 'bash', input: { command: 'rm -rf / --no-preserve-root' } }))
    expect(isPolicyDenied(out.input)).toBe(true)
    expect(isPolicyAsk(out.input)).toBe(false)
  })

  it('未命中 ask（普通 cwd 内文件/普通命令）→ 原 allow 语义', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ask: { paths: ['.env'], commands: ['git push'] } })
    const w = policy(call({ toolName: 'write_file', input: { path: resolve(cwd, 'src/a.ts') } }))
    expect(isPolicyAsk(w.input)).toBe(false)
    expect(isPolicyDenied(w.input)).toBe(false)
    const b = policy(call({ toolName: 'bash', input: { command: 'echo hi' } }))
    expect(isPolicyAsk(b.input)).toBe(false)
  })
})
