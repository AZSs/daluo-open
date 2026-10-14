import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { fileHash, type CodeGraphIndex } from '../../src/agent/code-graph.ts'
import { createRepoGraphTool } from '../../src/agent/tools/repo-graph.ts'

/**
 * `repo_graph` 的**陈旧检测**（`G2-66`，spec/code-graph.md 演进节）。
 *
 * 索引是快照：文件在索引之后被改/被删，答案就是**旧的**——而旧结构最坏的形态是**静默**（模型照着它动手）。
 * 判据钉：改过的文件 ⇒ 答案顶上带提醒；没改 ⇒ 不加噪音；`stats`（不点文件）不硬猜。
 */

const dirs: string[] = []
function tempRepo(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-cg-'))
  dirs.push(d)
  mkdirSync(join(d, '.daluo', 'index'), { recursive: true })
  mkdirSync(join(d, 'src'), { recursive: true })
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

/** 铺一个两文件的小索引（hash 与内容对得上 ⇒ 不陈旧）。 */
function 铺索引(根: string): void {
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
        imports: [{ spec: './a', resolved: 'src/a.ts', kind: 'static', confidence: 'resolved' }],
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

describe('repo_graph 陈旧检测（G2-66）', () => {
  it('★ 索引与盘上一致 ⇒ **不加提醒**（没有陈旧项就不许刷屏）', async () => {
    const 根 = tempRepo()
    铺索引(根)
    const 出 = await 跑(根, { query: 'who-imports', path: 'src/a.ts' })
    expect(出).toContain('直接依赖 src/a.ts')
    expect(出).not.toContain('已过期')
  })

  it('★ 答案点到的文件被改过 ⇒ 顶上带「已过期」提醒并点名（旧结构不许静默）', async () => {
    const 根 = tempRepo()
    铺索引(根)
    writeFileSync(join(根, 'src', 'a.ts'), 'export function a() { return 1 }\n', 'utf8')
    const 出 = await 跑(根, { query: 'who-imports', path: 'src/a.ts' })
    expect(出.startsWith('⚠️ 代码图**已过期**'), '提醒要在答案**顶上**（模型先看到它）').toBe(true)
    expect(出).toContain('src/a.ts')
    expect(出).toContain('node scripts/code-graph.ts')
    expect(出, '答案本身照给（提醒不是拒绝）').toContain('直接依赖 src/a.ts')
  })

  it('★ 点到的文件**被删** ⇒ 也算过期（说「已删/读不到」）', async () => {
    const 根 = tempRepo()
    铺索引(根)
    rmSync(join(根, 'src', 'a.ts'))
    const 出 = await 跑(根, { query: 'module', path: 'src/a.ts' })
    expect(出).toContain('已过期')
    expect(出).toContain('已删/读不到：src/a.ts')
  })

  it('★ **只比答案点到**的那几个文件（不为一次查询读整仓）', async () => {
    const 根 = tempRepo()
    铺索引(根)
    // 改 b.ts：它是索引里的条目，但 **module(a) 这条答案不点它** ⇒ 不许报
    writeFileSync(join(根, 'src', 'b.ts'), "export function b() {}\n// 改了\n", 'utf8')
    const 出 = await 跑(根, { query: 'module', path: 'src/a.ts' })
    expect(出, 'module(a) 只点 a.ts（与它的内部依赖）⇒ b 改了与这条答案无关').not.toContain('已过期')
    // 同一次改动，换成**会点到 b 的那条查询** ⇒ 必须报（证明上一条不是「检测失效」）
    const 出2 = await 跑(根, { query: 'who-imports', path: 'src/a.ts' })
    expect(出2, 'who-imports(a) 的答案里就有 b.ts').toContain('已过期')
  })

  it('stats 不点文件 ⇒ 不含逐文件提醒（它给的是生成时间与规模）', async () => {
    const 根 = tempRepo()
    铺索引(根)
    writeFileSync(join(根, 'src', 'a.ts'), 'export function a() {}\n// 改过\n', 'utf8')
    const 出 = await 跑(根, { query: 'stats' })
    expect(出).toContain('索引基准：生成时间=')
    expect(出).not.toContain('已过期')
  })
})
