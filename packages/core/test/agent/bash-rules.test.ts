import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { matchBashRules, tokenizeCommand, type BashRule, type BashRuleAction } from '../../src/agent/bash-rules.ts'
import { tokenizeSegment } from '../../src/agent/bash-escape.ts'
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

/**
 * `参数集合` 语义（issue #49）：与 `args` 的**逐位**前缀匹配互补 —— 选项在 argv 里怎么排、
 * 用短选项簇（`-Rf`）还是长选项（`--recursive`），都按「集合里某一项出现过没有」判。
 */
describe('bash-rules 参数集合（与选项位置无关）', () => {
  const 集合规则: BashRule[] = [
    { program: 'rm', 参数集合: [['-r', '-R', '--recursive'], ['-f', '--force']], action: 'deny' },
    { program: 'rm', 参数集合: [['-r', '-R', '--recursive']], action: 'ask' },
  ]
  const 判 = (command: string): BashRuleAction | undefined =>
    matchBashRules(集合规则, tokenizeCommand(command))?.action

  it.each([
    'rm -rf ./x',
    'rm -fr ./x',
    'rm -r -f ./x',
    'rm -f -r ./x',
    'rm -Rf ./x',
    'rm -fR ./x',
    'rm --recursive --force ./x',
    'rm --force --recursive ./x',
    'rm --no-preserve-root -rf /x',
    'rm -rf',
  ])('★ %s → deny（递归 AND 强制，顺序/写法无关）', (command) => {
    expect(判(command)).toBe('deny')
  })

  it.each(['rm -r ./x', 'rm -R ./x', 'rm --recursive ./x'])('%s → ask（只有递归）', (command) => {
    expect(判(command)).toBe('ask')
  })

  it.each(['rm file', 'rm -f file', 'rm --force file', 'rm -v file'])('%s → 不命中（非递归）', (command) => {
    expect(判(command)).toBeUndefined()
  })

  it('单条规则内多组是 AND：只命中一组不算命中', () => {
    const 单组: BashRule[] = [{ program: 'rm', 参数集合: [['-r'], ['-f']], action: 'deny' }]
    expect(matchBashRules(单组, tokenizeCommand('rm -r file'))).toBeUndefined()
    expect(matchBashRules(单组, tokenizeCommand('rm -rf file'))?.action).toBe('deny')
  })

  it('参数集合与 args 位置规则可叠加（都满足才命中）', () => {
    const 叠加: BashRule[] = [{ program: 'rm', args: ['-rf'], 参数集合: [['-f']], action: 'deny' }]
    expect(matchBashRules(叠加, tokenizeCommand('rm -rf file'))?.action).toBe('deny')
    expect(matchBashRules(叠加, tokenizeCommand('rm -f -r file'))).toBeUndefined() // args 位置不满足
  })
})

/**
 * ★ 差分不变式（issue #73）：同一批样本，两个分词器对**不含元字符**的输入必须给出相同的
 * program/args —— 否则「规则匹配侧知道、段扫描侧不知道」的同语义漏判会再次出现。
 * 含元字符/空引号时两边契约**不同**（`tokenizeCommand` 保守拒分词、`tokenizeSegment` 按段处理），
 * 那是刻意差异，不在差分范围内。
 */
describe('★ 分词口径差分（issue #73）', () => {
  const 样本 = [
    'rm -rf /tmp/x',
    'r\\m -rf /tmp/x',
    '\\rm -rf /tmp/x',
    'rm --no-preserve-root -rf /',
    'echo "a b"',
    "git commit -m 'msg'",
    'cat a\\ b',
    'env FOO=1 rm -rf /',
    'bash -ec "rm -rf /"',
    'busybox rm -rf /',
    // 二轮复核补：续行 / ANSI-C / 本地化引用也属于「不含元字符、不含空引号 token」的差分范围
    'r\\\nm -rf /tmp/x',
    "bash -c $'rm -rf /'",
    'echo $"a b"',
  ]
  it.each(样本)('%s：两边 tokens 相同', (command) => {
    const 旧 = tokenizeCommand(command)
    // 不设「旧分词器拒绝就跳过」的逃生口：样本集不含元字符，`ok:false` 本身就是漂移。
    expect(旧.ok, '样本不含元字符，两边都必须能分词').toBe(true)
    if (!旧.ok) return
    expect(tokenizeSegment(command)).toEqual(旧.tokens)
  })
})

/** 自审（2026-11-19）补：双引号内反斜杠的 POSIX 语义，以及两套分词器**如实钉住**的契约差异。 */
describe('bash-rules 分词：双引号反斜杠 / 契约差异（自审补）', () => {
  it('★ 双引号里只对 `$`/反引号/`"`/`\\` 转义：`"a\\"b"` 是一个 token `a"b`', () => {
    expect(tokenizeCommand('echo "a\\"b"')).toEqual({ ok: true, tokens: ['echo', 'a"b'] })
    expect(tokenizeCommand('echo "a\\zb"')).toEqual({ ok: true, tokens: ['echo', 'a\\zb'] })
    expect(tokenizeCommand('echo "a\\\\b"')).toEqual({ ok: true, tokens: ['echo', 'a\\b'] })
  })

  it('契约差异（如实钉住）：空引号 token 只有段分词保留、保守分词丢弃（前缀匹配口径）', () => {
    expect(tokenizeSegment('rm "" -rf x')).toEqual(['rm', '', '-rf', 'x'])
    expect(tokenizeCommand('rm "" -rf x')).toEqual({ ok: true, tokens: ['rm', '-rf', 'x'] })
  })
})
