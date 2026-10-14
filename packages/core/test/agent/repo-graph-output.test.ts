import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { fileHash, type CodeGraphIndex } from '../../src/agent/code-graph.ts'
import { createRepoGraphTool } from '../../src/agent/tools/repo-graph.ts'

/**
 * `repo_graph` 的**盲区可见**（`G1-44`，spec/code-graph.md）。
 *
 * **缺陷对象**：索引里每条 import 边都带 `confidence`（`resolved` / `ambiguous`），而它**零消费方** ——
 * 于是「解析不到仓内文件」（外部包、路径解析失败）这件事**从不进输出**，模型看到的 `deps` 列表、
 * 以及 `who-imports` 给出的「叶节点」结论，都会被读成「它就是没有依赖」。派生索引是**快照**，
 * 有盲区不丢人；**静默的盲区**才丢人。
 *
 * 判据钉的是**输出面**（不是纯函数）：真跑工具、看模型拿到的那几行。
 */

const dirs: string[] = []
function tempRepo(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-cgblind-'))
  dirs.push(d)
  mkdirSync(join(d, '.daluo', 'index'), { recursive: true })
  mkdirSync(join(d, 'src'), { recursive: true })
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

/** 一个「有一条内部依赖 + 三条解析不到」的两文件索引。 */
function 铺索引(根: string, opts: { 盲区: boolean }): void {
  const a内容 = 'export function a() {}\n'
  const b内容 = 'import { a } from "./a"\nexport function b() { a() }\n'
  writeFileSync(join(根, 'src', 'a.ts'), a内容, 'utf8')
  writeFileSync(join(根, 'src', 'b.ts'), b内容, 'utf8')
  const index: CodeGraphIndex = {
    version: 2,
    root: 根,
    parser: 'tsc',
    generatedAt: '2026-10-14T00:00:00.000Z',
    files: {
      'src/a.ts': { hash: fileHash(a内容), lines: 1, symbols: [{ name: 'a', kind: 'function', line: 1 }], imports: [] },
      'src/b.ts': {
        hash: fileHash(b内容), lines: 2,
        symbols: [{ name: 'b', kind: 'function', line: 2 }],
        imports: [
          { spec: './a', resolved: 'src/a.ts', kind: 'static', confidence: 'resolved' },
          ...(opts.盲区
            ? [
                { spec: 'node:fs', kind: 'static' as const, confidence: 'ambiguous' as const },
                { spec: './missing', kind: 'static' as const, confidence: 'ambiguous' as const },
                { spec: 'vitest', kind: 'static' as const, confidence: 'ambiguous' as const },
              ]
            : []),
        ],
      },
    },
  }
  writeFileSync(join(根, '.daluo', 'index', 'code-graph.json'), JSON.stringify(index), 'utf8')
}

const 跑 = async (根: string, input: Record<string, unknown>): Promise<string> => {
  const tool = createRepoGraphTool(根)
  const r = await tool.run(input, new AbortController().signal)
  if (r.kind !== 'success') throw new Error(`期望成功，实际：${JSON.stringify(r)}`)
  return String(r.output)
}

describe('repo_graph：索引盲区（未解析的 import 边）要进输出（G1-44）', () => {
  it('★ stats：报未解析条数，并把「查不到 ≠ 没有依赖」写明', async () => {
    const 根 = tempRepo()
    铺索引(根, { 盲区: true })
    const 出 = await 跑(根, { query: 'stats' })
    expect(出, '解析到仓内的那一条照旧报').toContain('解析到仓内 1')
    expect(出, '盲区要报数').toContain('未解析 3 条')
    expect(出, '别让「查不到」被读成「不存在」').toContain('不等于')
  })

  it('★ stats：没有盲区 ⇒ **不刷屏**（零条不印那一句）', async () => {
    const 根 = tempRepo()
    铺索引(根, { 盲区: false })
    const 出 = await 跑(根, { query: 'stats' })
    expect(出).toContain('解析到仓内 1')
    expect(出).not.toContain('未解析')
  })

  it('★ module：内部依赖之外**点出**未解析的说明符原文（否则 deps 列表会被当成全集）', async () => {
    const 根 = tempRepo()
    铺索引(根, { 盲区: true })
    const 出 = await 跑(根, { query: 'module', path: 'src/b.ts' })
    expect(出).toContain('内部依赖（1）：src/a.ts')
    expect(出, '三条未解析按原文列出').toMatch(/未解析（索引外，3）：.*node:fs.*\.\/missing.*vitest/s)
  })

  it('★ module：没有盲区 ⇒ 不出现那一行', async () => {
    const 根 = tempRepo()
    铺索引(根, { 盲区: false })
    const 出 = await 跑(根, { query: 'module', path: 'src/b.ts' })
    expect(出).not.toContain('未解析')
  })
})
