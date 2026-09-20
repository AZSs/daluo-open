import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { buildBwrapProfileArgs, setBwrapRun, setSandboxChains, setSandboxProbe } from '../../../src/agent/tools/sandbox.ts'
import { grepTool, globTool, rgExecForm } from '../../../src/agent/tools/grep-glob.ts'
import { createPolicy } from '../../../src/agent/policy.ts'
import { toolMetaOf } from '../../../src/agent/tool-dispatch.ts'

/** grep/glob 工具（spec/grep-glob.md）：ripgrep 搜索（真实临时代码库）。 */

const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-gg-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('grepTool', () => {
  it('找到含 pattern 的文件+行号（结构化）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const value = 1\nfunction helper() { return value }\n', 'utf8')
    await writeFile(join(repo, 'b.ts'), 'const other = 2\n', 'utf8')

    const result = await grepTool.run({ pattern: 'helper', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const matches = result.output as { matches: { path: string; lineNumber: number; line: string }[]; total: number }
      expect(matches.total).toBe(1)
      expect(matches.matches[0]?.lineNumber).toBe(2)
      expect(matches.matches[0]?.line).toContain('helper')
    }
  })

  it('无命中 → 空结果', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const value = 1\n', 'utf8')

    const result = await grepTool.run({ pattern: 'no_such_symbol', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      expect((result.output as { total: number }).total).toBe(0)
    }
  })

  it('忽略 node_modules', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const TARGET = 1\n', 'utf8')
    await mkdir(join(repo, 'node_modules'), { recursive: true })
    await writeFile(join(repo, 'node_modules', 'dep.ts'), 'const TARGET = 999\n', 'utf8')

    const result = await grepTool.run({ pattern: 'TARGET', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const matches = (result.output as { matches: { path: string }[] }).matches
      expect(matches.some((m) => m.path.includes('node_modules'))).toBe(false)
    }
  })
})

describe('grep head_limit', () => {
  it('head_limit 截断 → matches 受限 + truncated/notice', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), Array.from({ length: 5 }, (_, i) => `hit line ${i}`).join('\n'), 'utf8')
    const result = await grepTool.run({ pattern: 'hit line', path: repo, head_limit: 2 })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: unknown[]; total: number; truncated: boolean; notice?: string }
      expect(out.matches.length).toBe(2)
      expect(out.truncated).toBe(true)
      expect(out.notice).toContain('截断')
    }
  })

  it('head_limit=0 → 不截断（全量）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), Array.from({ length: 5 }, (_, i) => `hit ${i}`).join('\n'), 'utf8')
    const result = await grepTool.run({ pattern: 'hit', path: repo, head_limit: 0 })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: unknown[]; truncated: boolean }
      expect(out.matches.length).toBe(5)
      expect(out.truncated).toBe(false)
    }
  })

  it('head_limit 恰好 == 命中数 → truncated=false（不误报截断）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), Array.from({ length: 2 }, (_, i) => `hit ${i}`).join('\n'), 'utf8')
    const result = await grepTool.run({ pattern: 'hit', path: repo, head_limit: 2 })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: unknown[]; total: number; truncated: boolean }
      expect(out.total).toBe(2)
      expect(out.truncated).toBe(false)
    }
  })

  it('include 参数：仅搜匹配 glob 的文件（*.ts，跳过 .txt）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const TARGET = 1\n', 'utf8')
    await writeFile(join(repo, 'b.txt'), 'const TARGET = 999\n', 'utf8')
    const result = await grepTool.run({ pattern: 'TARGET', path: repo, include: '*.ts' })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const matches = (result.output as { matches: { path: string }[] }).matches
      expect(matches.some((m) => m.path.endsWith('.ts'))).toBe(true)
      expect(matches.some((m) => m.path.endsWith('.txt'))).toBe(false)
    }
  })
})

describe('glob 截断', () => {
  it('结果超 100 → truncated/notice + 前 100', async () => {
    const repo = await tempRepo()
    for (let i = 0; i < 105; i++) await writeFile(join(repo, `f${String(i).padStart(3, '0')}.txt`), '', 'utf8')
    const result = await globTool.run({ pattern: '*.txt', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { files: string[]; truncated: boolean; notice?: string }
      expect(out.files.length).toBe(100)
      expect(out.truncated).toBe(true)
      expect(out.notice).toContain('截断')
    }
  })
})

describe('globTool 基本（回归）', () => {
  it('找匹配文件（忽略 node_modules）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await mkdir(join(repo, 'sub'), { recursive: true })
    await writeFile(join(repo, 'sub', 'b.ts'), '', 'utf8')
    await mkdir(join(repo, 'node_modules'), { recursive: true })
    await writeFile(join(repo, 'node_modules', 'dep.ts'), '', 'utf8')

    const result = await globTool.run({ pattern: '**/*.ts', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const files = (result.output as { files: string[] }).files
      expect(files).toContain('a.ts')
      expect(files).toContain('sub/b.ts')
      expect(files.some((f) => f.includes('node_modules'))).toBe(false)
    }
  })

  it('exclude：多项排除（真实日志里模型为此绕去 bash 手搓 rg --glob !… 并失败）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await writeFile(join(repo, 'b.md'), '', 'utf8')
    await mkdir(join(repo, 'docs'), { recursive: true })
    await writeFile(join(repo, 'docs', 'c.md'), '', 'utf8')

    const result = await globTool.run({ pattern: '**/*', path: repo, exclude: ['**/*.md'] })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const files = (result.output as { files: string[] }).files
      expect(files).toContain('a.ts')
      expect(files.some((f) => f.endsWith('.md'))).toBe(false)
    }
  })

  it('exclude：已带 ! 前缀不重复加；空串忽略（模型可能照抄 rg 写法）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await writeFile(join(repo, 'b.md'), '', 'utf8')

    const result = await globTool.run({ pattern: '**/*', path: repo, exclude: ['!**/*.md', '  '] })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const files = (result.output as { files: string[] }).files
      expect(files).toContain('a.ts')
      expect(files).not.toContain('b.md')
    }
  })

  it('exclude 缺省不改变行为（回归）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await writeFile(join(repo, 'b.md'), '', 'utf8')
    const result = await globTool.run({ pattern: '**/*', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      expect((result.output as { files: string[] }).files).toEqual(expect.arrayContaining(['a.ts', 'b.md']))
    }
  })
})



describe('ro 沙箱接线（spec/sandbox.md 演进：四个直 spawn 缺口收口——grep/glob 是唯一模型驱动的）', () => {
  afterEach(() => {
    setSandboxProbe(undefined)
    setSandboxChains(undefined)
    setBwrapRun(undefined)
  })

  it('★ rgExecForm：注入沙箱 ⇒ 包进 bwrap 只读形状（argv=构造器产物+rg+原参数）；没注入 ⇒ 裸 rg', async () => {
    const dir = await tempRepo()
    const argv = ['--json', '-n', 'needle', dir]
    expect(await rgExecForm(argv), '没注入就原样').toEqual({ command: 'rg', args: argv })
    setSandboxChains({ darwin: ['bwrap'] })
    setSandboxProbe(() => true)
    setBwrapRun(() => ({ status: 0, stderr: '' }))
    const form = await rgExecForm(argv, { workspace: dir, readOnly: true })
    expect(form.command).toBe('bwrap')
    expect(form.args, '形状探针跑的就是真构造器产物 ⇒ launch argv 与构造器逐字一致（含 inner 与参数）').toEqual([
      ...buildBwrapProfileArgs(dir, { readOnly: true, proc: 'fresh' }),
      'rg',
      ...argv,
    ])
  })

  it('★ 注入了沙箱但没有后端 ⇒ none 回落 inner ⇒ rg 原样跑（真 rg 真结果，不装假）', async () => {
    setSandboxChains({ darwin: [] })
    const dir = await tempRepo()
    await writeFile(join(dir, 'a.ts'), 'needle2 here\n')
    const out = (await grepTool.run({ pattern: 'needle2', path: dir, sandbox: { workspace: dir, readOnly: true } })) as { kind: string; output?: unknown }
    expect(out.kind, '回落裸跑也要能干活').toBe('success')
    expect(JSON.stringify(out.output)).toContain('a.ts')
  })

  it('★ policy 注入：workspace 档放行 grep ⇒ input 带 cwd + ro 沙箱（enableBashSandbox 开着）', () => {
    const policy = createPolicy({ cwd: '/ws', profile: 'workspace', enableBashSandbox: true, forbiddenCommands: [] })
    const out = policy({ toolCallId: 'c1', toolName: grepTool.name, input: { pattern: 'x' }, meta: toolMetaOf(grepTool) }) as { kind: string; input?: Record<string, unknown> }
    expect(out.kind).toBe('allow')
    expect(out.input?.sandbox).toEqual({ workspace: '/ws', readOnly: true })
    expect(out.input?.cwd).toBe('/ws')
  })

  it('★ 决策层路径门（pathScoped 翻面）：搜索根在允许根之外 ⇒ 拒（此前走「非路径工具放行」，任意路径可搜）', () => {
    const policy = createPolicy({ cwd: '/ws', profile: 'danger-full', enableBashSandbox: false, forbiddenCommands: [] })
    const out = policy({ toolCallId: 'c1', toolName: grepTool.name, input: { pattern: 'x', path: '/etc' }, meta: toolMetaOf(grepTool) }) as { kind: string; reason?: string }
    expect(out.kind, '即使 danger-full 也拒——路径门与档位独立（read_file 同款）').toBe('deny')
    expect(String(out.reason)).toContain('/etc')
  })

  it('★ 相对搜索根：重写为 cwd 内绝对，注入不丢', () => {
    const policy = createPolicy({ cwd: '/ws', profile: 'workspace', enableBashSandbox: true, forbiddenCommands: [] })
    const out = policy({ toolCallId: 'c1', toolName: globTool.name, input: { pattern: '**/*.ts', path: 'sub' }, meta: toolMetaOf(globTool) }) as { kind: string; input?: Record<string, unknown> }
    expect(out.kind).toBe('allow')
    expect(out.input?.path).toBe('/ws/sub')
    expect(out.input?.sandbox).toEqual({ workspace: '/ws', readOnly: true })
  })

  it('★ enableBashSandbox 关着 ⇒ 只读工具照常放行但**不注入**（开关语义与 bash 一致）', () => {
    const policy = createPolicy({ cwd: '/ws', profile: 'workspace', enableBashSandbox: false, forbiddenCommands: [] })
    const out = policy({ toolCallId: 'c1', toolName: grepTool.name, input: { pattern: 'x' }, meta: toolMetaOf(grepTool) }) as { kind: string; input?: Record<string, unknown> }
    expect(out.kind).toBe('allow')
    expect('sandbox' in (out.input ?? {})).toBe(false)
  })
})
