import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createPolicy } from '../../src/agent/policy.ts'
import type { ToolPreExecution, PreExecuteOutcome } from '../../src/hooks/decision-points.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'

/** 权限策略（spec/policy.md）：cwd 白名单 + bash 禁命令。policy 返回 PreExecuteOutcome（allow/deny/ask）。 */

const cwd = '/home/user/work'

/** 测试按 toolName 声明 exec，helper 补全执行元数据（policy 读 meta 而非 toolName 判分支）。 */
function metaOf(toolName: string): ToolMetadata | undefined {
  const map: Record<string, ToolMetadata> = {
    read_file: { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } },
    write_file: { readOnly: false, pathScoped: true, fileAccess: { op: 'write' } },
    edit: { readOnly: false, pathScoped: true, fileAccess: { op: 'edit' } },
    bash: { readOnly: false, shell: true },
    lsp: { readOnly: true, pathScoped: true },
    multiedit: { readOnly: false, pathScoped: true, fileAccess: { op: 'edit' } },
  }
  return map[toolName]
}

function call(partial: Partial<ToolPreExecution> & { toolName: string }): ToolPreExecution {
  return { toolCallId: 'c1', input: {}, ...partial, meta: partial.meta ?? metaOf(partial.toolName) }
}

/** allow 分支取 input（deny/ask/complete 无 input）。 */
const inputOf = (o: PreExecuteOutcome): unknown => (o.kind === 'allow' ? o.input : undefined)

describe('createPolicy cwd 白名单', () => {
  it('read_file 在 cwd 内 → 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    expect(policy(call({ toolName: 'read_file', input: { path: resolve(cwd, 'a.txt') } })).kind).toBe('allow')
  })

  it('read_file 逃逸 cwd（../）→ 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'read_file', input: { path: resolve(cwd, '../etc/passwd') } }))
    expect(out.kind).toBe('deny')
    expect(out.kind === 'deny' ? out.reason : '').toMatch(/权限|cwd|外/)
  })

  it('write_file 绝对路径出 cwd → 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    expect(policy(call({ toolName: 'write_file', input: { path: '/tmp/x.txt', content: 'x' } })).kind).toBe('deny')
  })

  it('非路径工具（无 path）→ 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    expect(policy(call({ toolName: 'some_tool', input: { x: 1 } })).kind).toBe('allow')
  })

  it('相对路径放行时重写为 cwd 内绝对（与白名单判定一致）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'read_file', input: { path: 'a.txt' } }))
    expect(out.kind).toBe('allow')
    expect((inputOf(out) as { path: string }).path).toBe(resolve(cwd, 'a.txt')) // 已重写为绝对
  })
})

describe('createPolicy lsp 路径门（spec/c3-lsp.md 演进）', () => {
  it('lsp 查 cwd 内文件 → 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    expect(policy(call({ toolName: 'lsp', input: { operation: 'hover', path: resolve(cwd, 'a.ts') } })).kind).toBe('allow')
  })

  it('lsp 查 cwd 外文件 → 拒绝（只读工具也受 cwd 白名单约束）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    expect(policy(call({ toolName: 'lsp', input: { operation: 'hover', path: resolve(cwd, '../etc/x.ts') } })).kind).toBe('deny')
  })

  it('multiedit 多文件：任一 path 逃逸 cwd → 拒绝；全 cwd 内 → 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const ok = policy(call({ toolName: 'multiedit', input: { edits: [{ path: resolve(cwd, 'a.ts'), old_string: 'a', new_string: 'b' }, { path: resolve(cwd, 'b.ts'), old_string: 'c', new_string: 'd' }] } }))
    expect(ok.kind).toBe('allow')
    const escape = policy(call({ toolName: 'multiedit', input: { edits: [{ path: resolve(cwd, 'a.ts'), old_string: 'a', new_string: 'b' }, { path: resolve(cwd, '../etc/passwd'), old_string: 'c', new_string: 'd' }] } }))
    expect(escape.kind).toBe('deny')
  })
})

describe('createPolicy bash 禁命令', () => {
  it('bash echo → 放行', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: ['rm -rf /'] })
    expect(policy(call({ toolName: 'bash', input: { command: 'echo hi' } })).kind).toBe('allow')
  })

  it('bash rm -rf / → 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: ['rm -rf /'] })
    expect(policy(call({ toolName: 'bash', input: { command: 'rm -rf /' } })).kind).toBe('deny')
  })

  it('禁命令用子串匹配（含在更长命令中）→ 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: ['rm -rf /'] })
    expect(policy(call({ toolName: 'bash', input: { command: 'cd /tmp && rm -rf /' } })).kind).toBe('deny')
  })

  it('bash 放行时注入 cwd（命令默认在工作目录执行）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'bash', input: { command: 'echo hi' } }))
    expect(out.kind).toBe('allow')
    expect((inputOf(out) as { cwd?: string }).cwd).toBe(cwd)
  })

  it('bash 路径逃逸（cd /）→ 拒绝', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    expect(policy(call({ toolName: 'bash', input: { command: 'cd / && ls' } })).kind).toBe('deny')
  })

  it('不传 forbiddenCommands 时默认表兜底（rm -rf / 被拒）', () => {
    const policy = createPolicy({ cwd }) // 不传 → 用 DEFAULT_FORBIDDEN
    expect(policy(call({ toolName: 'bash', input: { command: 'rm -rf / --no-preserve-root' } })).kind).toBe('deny')
  })
})

describe('createPolicy enableBashSandbox（默认安全装配的 OS 沙箱注入）', () => {
  it('enableBashSandbox: true → 放行 bash 注入 sandbox.workspace=cwd', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], enableBashSandbox: true })
    const out = policy(call({ toolName: 'bash', input: { command: 'echo hi' } }))
    expect(out.kind).toBe('allow')
    expect((inputOf(out) as { sandbox?: { workspace?: string } }).sandbox).toEqual({ workspace: cwd })
  })

  it('缺省（false）→ 不注入 sandbox（测试/非 darwin 环境保原语义）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'bash', input: { command: 'echo hi' } }))
    const input = inputOf(out) as { sandbox?: unknown; cwd?: string }
    expect(input.cwd).toBe(cwd)
    expect(input.sandbox).toBeUndefined()
  })
})

describe('createPolicy ask 规则（allow/ask/deny 三态，spec/c1-permission-ask.md）', () => {
  it('write_file 命中 ask.paths（.env）→ ask（非放行非拒）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ask: { paths: ['.env', '.daluo'] } })
    const out = policy(call({ toolName: 'write_file', input: { path: resolve(cwd, '.env'), content: 'x' } }))
    expect(out.kind).toBe('ask')
    expect(out.kind === 'ask' ? out.question : '').toContain('.env')
  })

  it('ask.paths 目录前缀命中子路径（.daluo/foo）→ ask', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ask: { paths: ['.daluo'] } })
    expect(policy(call({ toolName: 'read_file', input: { path: resolve(cwd, '.daluo/memory.jsonl') } })).kind).toBe('ask')
  })

  it('bash 命中 ask.commands 子串 → ask', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ask: { commands: ['git push'] } })
    expect(policy(call({ toolName: 'bash', input: { command: 'git push origin main' } })).kind).toBe('ask')
  })

  it('bash ask 携带注入后 input（允许后仍有 cwd/sandbox——修复历史 ask→allow 丢失注入 bug）', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], enableBashSandbox: true, ask: { commands: ['git push'] } })
    const out = policy(call({ toolName: 'bash', input: { command: 'git push origin main' } }))
    expect(out.kind).toBe('ask')
    const input = out.kind === 'ask' ? out.input as { cwd?: string; sandbox?: { workspace?: string } } : undefined
    expect(input?.cwd).toBe(cwd)
    expect(input?.sandbox).toEqual({ workspace: cwd })
  })

  it('deny 硬规则优先于 ask（命令同时命中 forbidden 与 ask → 拒绝非询问）', () => {
    const policy = createPolicy({
      cwd, forbiddenCommands: ['rm -rf /'], ask: { commands: ['rm -rf'] },
    })
    expect(policy(call({ toolName: 'bash', input: { command: 'rm -rf / --no-preserve-root' } })).kind).toBe('deny')
  })

  it('未命中 ask（普通 cwd 内文件/普通命令）→ 原 allow 语义', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ask: { paths: ['.env'], commands: ['git push'] } })
    expect(policy(call({ toolName: 'write_file', input: { path: resolve(cwd, 'src/a.ts') } })).kind).toBe('allow')
    expect(policy(call({ toolName: 'bash', input: { command: 'echo hi' } })).kind).toBe('allow')
  })
})
