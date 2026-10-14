import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { buildIndexFromFs, collectFiles, extractFile, resolveSpec } from '../../../../scripts/code-graph.ts'
import { queryFlow, type CodeGraphIndex } from '../../src/agent/code-graph.ts'

/**
 * 索引器（`scripts/code-graph.ts`，spec/code-graph.md）：**TS 编译器 API 抽导出符号 + import 边**。
 * 为什么测它：查询工具的一切都建立在这份索引上——抽错了，后面「引用变成查表」就变成「查表查错」。
 * 用临时 fixture 目录（不依赖本仓现状，改代码不会碰坏它）。
 */

const dirs: string[] = []
async function fixture(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cg-'))
  dirs.push(dir)
  for (const [p, content] of Object.entries(files)) {
    await mkdir(join(dir, p, '..'), { recursive: true })
    await writeFile(join(dir, p), content, 'utf8')
  }
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const A_TS = `import { g } from './b.ts'
import * as z from 'zod'
import { X } from '@daluo/cordis'
export function f(): void {}
export const K = 1
export type T = X
`
const B_TS = `export function g(): void {}`
const CORDIS = `export class X {}`
const A_TSX = `export const A = () => <div className="x" />
export function B(): void {}
`

describe('extractFile：只收导出符号 + 四种 import 边', () => {
  it('导出符号取 kind 与行号（函数/常量/类型）', () => {
    const { symbols } = extractFile('a.ts', A_TS)
    expect(symbols.map((s) => [s.name, s.kind])).toEqual([['f', 'function'], ['K', 'const'], ['T', 'type']])
    expect(symbols[0]!.line).toBe(4) // `export function f` 在第 4 行
  })

  it('四种边：static / 动态 import() / require() / 再导出', () => {
    const { imports } = extractFile('a.ts', `import { a } from './x.ts'
const p = import('./y.ts')
const q = require('./z.ts')
export { b } from './w.ts'
`)
    expect(imports.map((i) => [i.spec, i.kind])).toEqual([
      ['./x.ts', 'static'], ['./y.ts', 'dynamic'], ['./z.ts', 'require'], ['./w.ts', 'static'],
    ])
  })

  it('★ 再导出（`export { x } from`）标 kind=reexport——不是定义处（flow 据此跳过）', () => {
    const { symbols } = extractFile('a.ts', `export { foldSession } from './fold.ts'\n`)
    expect(symbols).toEqual([{ name: 'foldSession', kind: 'reexport', line: 1 }])
  })

  it('★ 两步式再导出（`import { x }` + `export { x }`）同样标 reexport——barrel 文件常用这种形式', () => {
    const { symbols } = extractFile('a.ts', `import { foldSession } from './fold.ts'\nexport { foldSession }\n`)
    expect(symbols).toEqual([{ name: 'foldSession', kind: 'reexport', line: 2 }])
  })

  it('两步式 export 的标识符**不是**来自 import（本地定义）→ 不算再导出，保持 other', () => {
    const { symbols } = extractFile('a.ts', `function local(): void {}\nexport { local }\n`)
    expect(symbols).toEqual([{ name: 'local', kind: 'other', line: 2 }])
  })

  it('非导出的顶层声明不进索引（控体积：要的是「这模块对外是什么」）', () => {
    expect(extractFile('a.ts', 'function hidden() {}\nconst alsoHidden = 1\n').symbols).toEqual([])
  })
})

describe('resolveSpec：相对路径与 workspace 包名', () => {
  const set = new Set(['packages/core/src/b.ts', 'packages/cordis/src/index.ts'])
  it('相对：`./b.ts` → 同目录；`.`/`..` 归一', () => {
    expect(resolveSpec('./b.ts', 'packages/core/src/a.ts', set)).toBe('packages/core/src/b.ts')
    expect(resolveSpec('../src/b.ts', 'packages/core/test/a.ts', set)).toBe('packages/core/src/b.ts')
  })
  it('workspace：`@daluo/cordis` → packages/cordis/src/index.ts', () => {
    expect(resolveSpec('@daluo/cordis', 'packages/core/src/a.ts', set)).toBe('packages/cordis/src/index.ts')
  })
  it('外部的解析不到 → undefined（调用方标 ambiguous，不假装）', () => {
    expect(resolveSpec('zod', 'packages/core/src/a.ts', set)).toBeUndefined()
    expect(resolveSpec('node:fs', 'packages/core/src/a.ts', set)).toBeUndefined()
  })
  it('★ NodeNext 风格 `.js` 说明符 → 映射到 `.ts` 真源（不加这对候选永远命不中）', () => {
    const withTs = new Set([...set, 'packages/core/src/y.ts', 'packages/core/src/mod/index.ts'])
    expect(resolveSpec('./y.js', 'packages/core/src/a.ts', withTs)).toBe('packages/core/src/y.ts')
    expect(resolveSpec('./mod.js', 'packages/core/src/a.ts', withTs)).toBe('packages/core/src/mod/index.ts')
  })
  it('★ `.tsx` 真源：`./w.js` → w.tsx，`./u` → u.tsx（JSX 组件常这样被引）', () => {
    const withTsx = new Set([...set, 'packages/core/src/w.tsx', 'packages/core/src/u.tsx'])
    expect(resolveSpec('./w.js', 'packages/core/src/a.ts', withTsx)).toBe('packages/core/src/w.tsx')
    expect(resolveSpec('./u', 'packages/core/src/a.ts', withTsx)).toBe('packages/core/src/u.tsx')
  })
})

describe('buildIndexFromFs：端到端（含增量）', () => {
  it('★ 真实抽取：导出符号与四种边的 resolved/ambiguous 判定正确', async () => {
    const root = await fixture({
      'packages/core/src/a.ts': A_TS,
      'packages/core/src/b.ts': B_TS,
      'packages/cordis/src/index.ts': CORDIS,
      'packages/core/test/a.test.ts': "import { f } from '../src/a.ts'\n",
    })
    const out = join(root, '.daluo/index/code-graph.json')
    await buildIndexFromFs({ root, out })
    await mkdir(join(root, '.daluo/index'), { recursive: true })
    // 第二次（写盘后）用以验证复用
    const { index, stats } = await buildIndexFromFs({ root, out })
    const a = index.files['packages/core/src/a.ts']!
    expect(a.symbols.map((s) => s.name)).toEqual(['f', 'K', 'T'])
    const bySpec = Object.fromEntries(a.imports.map((i) => [i.spec, i]))
    expect(bySpec['./b.ts']).toMatchObject({ resolved: 'packages/core/src/b.ts', confidence: 'resolved' })
    expect(bySpec['@daluo/cordis']).toMatchObject({ resolved: 'packages/cordis/src/index.ts', confidence: 'resolved' })
    expect(bySpec['zod']!.resolved).toBeUndefined()
    expect(bySpec['zod']!.confidence).toBe('ambiguous')
    expect(stats.total).toBe(4)
    expect(stats.reused).toBe(4) // 第二遍：内容未变 → 全复用（含上一条断言里那次写盘）
  })

  it('★ 确定性 + 可丢弃重建：两次构建（不同生成时间）除 generatedAt 外相等', async () => {
    const root = await fixture({ 'packages/core/src/a.ts': A_TS, 'packages/core/src/b.ts': B_TS })
    const out = join(root, 'cg.json')
    const i1 = (await buildIndexFromFs({ root, out, now: 'T1' })).index
    const i2 = (await buildIndexFromFs({ root, out, now: 'T2' })).index
    expect(i2).toEqual({ ...i1, generatedAt: 'T2' })
  })

  it('★ 旧索引损坏（坏 JSON）→ 视同无索引全量重建，不崩（读侧报错正是引导重跑，重跑必须自愈）', async () => {
    const root = await fixture({ 'packages/core/src/a.ts': A_TS, 'packages/core/src/b.ts': B_TS })
    const out = join(root, 'cg.json')
    await writeFile(out, '{ not json', 'utf8')
    const { index, stats } = await buildIndexFromFs({ root, out })
    expect(stats).toEqual({ total: 2, parsed: 2, reused: 0 }) // 全量重建、零复用
    expect(index.files['packages/core/src/a.ts']!.symbols.map((s) => s.name)).toEqual(['f', 'K', 'T'])
  })

  it('★ 两步式 barrel 端到端：queryFlow 从真定义出发（两步式再导出点不算 def）', async () => {
    const root = await fixture({
      'packages/core/src/fold.ts': 'export function foldSession(): void {}\n',
      'packages/core/src/index.ts': `import { foldSession } from './fold.ts'\nexport { foldSession }\n`,
    })
    const { index } = await buildIndexFromFs({ root, out: join(root, 'cg.json') })
    const defs = queryFlow(index, 'foldSession').nodes.filter((n) => n.direction === 'def')
    expect(defs.map((n) => n.path)).toEqual(['packages/core/src/fold.ts']) // index.ts 的两步式再导出不在此列
  })

  it('collectFiles：跳过 .d.ts（声明不是实现）与非源码目录', async () => {
    const root = await fixture({
      'packages/core/src/a.ts': A_TS,
      'packages/core/src/types.d.ts': 'export declare const x: number\n',
      'packages/core/dist/old.ts': 'export const old = 1\n',
      'packages/core/node_modules/z/index.ts': 'export const z = 1\n',
    })
    expect(collectFiles(root)).toEqual(['packages/core/src/a.ts'])
  })

  it('collectFiles：覆盖 apps/ 等非 packages 的源码根（曾静默漏掉 ZCode 的约 2670 个 .ts）', async () => {
    const root = await fixture({
      'apps/cli/src/a.ts': A_TS,
      'packages/core/src/b.ts': B_TS,
      'web/ui/c.ts': CORDIS,
    })
    expect(collectFiles(root)).toEqual(['apps/cli/src/a.ts', 'packages/core/src/b.ts', 'web/ui/c.ts'])
  })

  it('collectFiles：显式给 roots 时只扫那几棵子树（对齐某个引用宇宙）', async () => {
    const root = await fixture({
      'apps/cli/src/a.ts': A_TS,
      'packages/core/src/b.ts': B_TS,
    })
    expect(collectFiles(root, ['packages'])).toEqual(['packages/core/src/b.ts'])
  })

  it('collectFiles：收 .tsx（JSX 也是实现；曾整块漏掉 opencode 的 561 个 tsx）', async () => {
    const root = await fixture({
      'apps/web/src/a.tsx': A_TSX,
      'packages/core/src/b.ts': B_TS,
    })
    expect(collectFiles(root)).toEqual(['apps/web/src/a.tsx', 'packages/core/src/b.ts'])
  })
})
