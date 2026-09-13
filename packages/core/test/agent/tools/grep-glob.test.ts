import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { grepTool, globTool } from '../../../src/agent/tools/grep-glob.ts'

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

