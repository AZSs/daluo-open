import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { matchBashRules, tokenizeCommand, type BashRule } from '../../src/agent/bash-rules.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { hasActiveSandbox } from '../../src/agent/tools/sandbox.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'

describe('bash-rules 分词', () => {
  it('简单命令 → tokens；引号组词；反斜杠转义', () => {
    expect(tokenizeCommand('rm -rf /tmp/x')).toEqual({ ok: true, tokens: ['rm', '-rf', '/tmp/x'] })
    expect(tokenizeCommand('echo "hello world"')).toEqual({ ok: true, tokens: ['echo', 'hello world'] })
    expect(tokenizeCommand("git commit -m 'msg'")).toEqual({ ok: true, tokens: ['git', 'commit', '-m', 'msg'] })
  })

  it('含元字符/未闭合引号 → 保守不分词（歧义不自动放行）', () => {
    expect(tokenizeCommand('echo hi | wc -l').ok).toBe(false)
    expect(tokenizeCommand('ls > out.txt').ok).toBe(false)
    expect(tokenizeCommand('echo "unclosed').ok).toBe(false)
    expect(tokenizeCommand('x=1; echo').ok).toBe(false)
  })
})

describe('bash-rules 匹配（token 前缀 first-match）', () => {
  const rules: BashRule[] = [
    { program: 'rm', args: ['-rf'], action: 'deny' },
    { program: 'git', action: 'allow' },
    { program: 'npm', args: ['install'], action: 'ask' },
  ]

  it('program+args 前缀命中；命令短于 program+args 不命中', () => {
    expect(matchBashRules(rules, tokenizeCommand('rm -rf /tmp/x'))?.action).toBe('deny')
    expect(matchBashRules(rules, tokenizeCommand('rm file.txt'))).toBeUndefined() // rm 无 -rf 不命中 deny
    expect(matchBashRules(rules, tokenizeCommand('git status'))?.action).toBe('allow') // 无 args → 任意调用命中
    expect(matchBashRules(rules, tokenizeCommand('git'))?.action).toBe('allow')
  })

  it('歧义分词 → 不命中（回落启发式）', () => {
    expect(matchBashRules(rules, tokenizeCommand('rm -rf / | echo'))).toBeUndefined()
  })

  it('npm install ask 命中', () => {
    expect(matchBashRules(rules, tokenizeCommand('npm install lodash'))?.action).toBe('ask')
  })
})

describe('Policy Profile 三档 + DSL 接入', () => {
  const metaOf = (n: string): ToolMetadata | undefined =>
    n === 'bash' ? { readOnly: false, shell: true } : n === 'read_file' ? { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } } : n === 'write_file' ? { readOnly: false, pathScoped: true, fileAccess: { op: 'write' } } : undefined
  const callFor = (toolName: string, input: Record<string, unknown>) => ({ toolCallId: 'c1', toolName, input, meta: metaOf(toolName) }) as import('../../src/hooks/decision-points.ts').ToolPreExecution

  it('danger-full（缺省）：普通 bash 自动放行注入 cwd，无哨兵', () => {
    const p = createPolicy({ cwd: resolve('/ws') })
    const out = p(callFor('bash', { command: 'echo hi' }))
    expect(out.kind === 'deny').toBe(false)
    expect(out.kind === 'ask').toBe(false)
    expect(((out.kind === 'allow' ? out.input : {}) as Record<string, unknown>).cwd).toBe(resolve('/ws'))
  })

  it('read-only：read_file 自动；write_file/非只读 bash 降 ask', () => {
    const p = createPolicy({ cwd: resolve('/ws'), profile: 'read-only' })
    expect(p(callFor('read_file', { path: '/ws/a.ts' })).kind).toBe('allow')
    expect(p(callFor('write_file', { path: '/ws/b.ts', content: 'x' })).kind).toBe('ask')
    expect(p(callFor('bash', { command: 'cat /ws/x' })).kind).toBe('allow') // 只读安全命令自动
    expect(p(callFor('bash', { command: 'touch /ws/x' })).kind).toBe('ask') // 副作用 → ask
  })

  it('workspace：OS 沙箱未激活 → 非只读 bash 降 ask', () => {
    const noSandbox = createPolicy({ cwd: resolve('/ws'), profile: 'workspace', enableBashSandbox: false })
    expect(noSandbox(callFor('bash', { command: 'make build' })).kind).toBe('ask')
    expect(noSandbox(callFor('bash', { command: 'ls /ws' })).kind).toBe('allow') // 只读安全自动
  })

  // 激活门是**平台能力**（darwin seatbelt / linux bwrap）：无 OS 沙箱的平台（如 win32）
  // 恒为 ask 才是正确行为，故该断言只在真有沙箱的平台上跑（对齐 sandbox.test 的 skipIf 惯例）。
  it.skipIf(!hasActiveSandbox())('workspace：OS 沙箱激活 → 非只读 bash 自动放行', () => {
    const withSandbox = createPolicy({ cwd: resolve('/ws'), profile: 'workspace', enableBashSandbox: true })
    expect(withSandbox(callFor('bash', { command: 'make build' })).kind).toBe('allow')
  })

  it('DSL deny 覆盖默认放行；DSL allow 先于 ask 子串', () => {
    const p = createPolicy({
      cwd: resolve('/ws'),
      bashRules: [{ program: 'rm', args: ['-rf'], action: 'deny' }, { program: 'git', action: 'allow' }],
      ask: { commands: ['status'] }, // 子串 ask——但 DSL allow git 已命中先行
    })
    expect(p(callFor('bash', { command: 'rm -rf logs' })).kind).toBe('deny') // DSL deny（避开默认子串路径）
    const git = p(callFor('bash', { command: 'git status' }))
    expect(git.kind).toBe('allow') // DSL allow 命中 → 不落 ask 子串
    expect(git.kind).not.toBe('deny')
  })
})
