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

describe('globTool', () => {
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
})
