import { describe, expect, it, vi } from 'vitest'

import {
  buildCodeGraph,
  fileHash,
  queryFlow,
  queryModule,
  queryStats,
  queryWhoImports,
  type CodeGraphIndex,
  type ParsedFile,
} from '../../src/agent/code-graph.ts'

/**
 * 代码结构图（spec/code-graph.md）：**派生索引**（可丢弃、不当真相）+ 四个只读查询。
 * 本文件只测**纯逻辑**（哈希 / 增量合并 / 四查询 / 自洽性）——TS 编译器抽取在 scripts 侧，另测。
 */

const fakeParse = (path: string): ParsedFile => ({
  symbols: [{ name: path.split('/').pop()!.replace('.ts', ''), kind: 'function', line: 3 }],
  imports: [],
})

describe('fileHash：内容指纹（增量失效的依据）', () => {
  it('确定性 + 16 位十六进制 + 内容变则变', () => {
    const a = fileHash('export const x = 1\n')
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(fileHash('export const x = 1\n')).toBe(a) // 同内容同指纹
    expect(fileHash('export const x = 2\n')).not.toBe(a) // 变一位即不同
  })
})

describe('buildCodeGraph：确定性 + content-hash 增量', () => {
  const files = [
    { path: 'src/a.ts', content: 'export function a() {}\n' },
    { path: 'src/b.ts', content: 'export function b() {}\n' },
  ]

  it('★ 确定性：同输入两次构建，除 generatedAt 外深比较相等', () => {
    const parse = vi.fn(fakeParse)
    const i1 = buildCodeGraph({ root: '/r', files, parse, now: 'T1' }).index
    const i2 = buildCodeGraph({ root: '/r', files, parse, now: 'T2' }).index
    expect(i2).toEqual({ ...i1, generatedAt: 'T2' })
  })

  it('★ 增量：prev 里 hash 未变的文件**不重新解析**（假 parser 调用次数可判定）', () => {
    const parse1 = vi.fn(fakeParse)
    const first = buildCodeGraph({ root: '/r', files, parse: parse1, now: 'T1' })
    expect(parse1).toHaveBeenCalledTimes(2)

    // 只改 b.ts：应只解析 1 次（a.ts 复用）
    const parse2 = vi.fn(fakeParse)
    const second = buildCodeGraph({
      root: '/r',
      prev: first.index,
      files: [{ path: 'src/a.ts', content: 'export function a() {}\n' }, { path: 'src/b.ts', content: 'export function b2() {}\n' }],
      parse: parse2,
      now: 'T2',
    })
    expect(parse2).toHaveBeenCalledTimes(1)
    expect(parse2.mock.calls[0]?.[0]).toBe('src/b.ts')
    expect(second.stats).toEqual({ total: 2, parsed: 1, reused: 1 })
  })

  it('★ 语义版本变了 → **不复用**（全量重解析）：否则改了解析器语义、文件没变，旧条目会被静默复用', () => {
    const parse1 = vi.fn(fakeParse)
    const first = buildCodeGraph({ root: '/r', files, parse: parse1, now: 'T1' })
    // 伪造一个「旧版本」的 prev（内容指纹刻意保持一致）
    const stale = { ...first.index, version: 1 as unknown as 2 }
    const parse2 = vi.fn(fakeParse)
    const second = buildCodeGraph({ root: '/r', files, prev: stale, parse: parse2, now: 'T2' })
    expect(parse2).toHaveBeenCalledTimes(2) // 全部重解析，一个都没复用
    expect(second.stats.reused).toBe(0)
  })

  it('★ 增删文件：新增被解析、移除的从索引消失（索引是快照，不是累积）', () => {
    const first = buildCodeGraph({ root: '/r', files, parse: fakeParse, now: 'T1' })
    const parse2 = vi.fn(fakeParse)
    const second = buildCodeGraph({
      root: '/r', prev: first.index, now: 'T2', parse: parse2,
      files: [{ path: 'src/b.ts', content: 'export function b() {}\n' }, { path: 'src/c.ts', content: 'export function c() {}\n' }],
    })
    expect(Object.keys(second.index.files).sort()).toEqual(['src/b.ts', 'src/c.ts'])
    expect(second.stats).toEqual({ total: 2, parsed: 1, reused: 1 }) // a 移除、c 新增、b 复用
  })

  it('★ 自洽性：import.resolved 指向不存在的文件 → 清掉并降为 ambiguous（不假装解析成功）', () => {
    const parse = (path: string): ParsedFile => ({
      symbols: [],
      imports: path === 'src/a.ts'
        ? [{ spec: './b', resolved: 'src/b.ts', kind: 'static', confidence: 'resolved' as const },
           { spec: './ghost', resolved: 'src/ghost.ts', kind: 'static', confidence: 'resolved' as const }]
        : [],
    })
    const { index } = buildCodeGraph({ root: '/r', files, parse, now: 'T1' })
    const imports = index.files['src/a.ts']!.imports
    expect(imports[0]).toMatchObject({ resolved: 'src/b.ts', confidence: 'resolved' })
    expect(imports[1]!.resolved).toBeUndefined()
    expect(imports[1]!.confidence).toBe('ambiguous')
  })

  it('★ 增量复用不污染 prev：自洽性降级只改新索引，prev 深比较不变（复用共享引用会被原地 mutate）', () => {
    const parse = (path: string): ParsedFile => path === 'src/a.ts'
      ? { symbols: [], imports: [{ spec: './b.ts', resolved: 'src/b.ts', kind: 'static', confidence: 'resolved' as const }] }
      : { symbols: [], imports: [] }
    const first = buildCodeGraph({
      root: '/r',
      files: [
        { path: 'src/a.ts', content: 'export const a = 1\n' },
        { path: 'src/b.ts', content: 'export const b = 1\n' },
      ],
      parse, now: 'T1',
    })
    const prevSnapshot = structuredClone(first.index)
    // 第二遍：b.ts 消失 → a.ts 复用条目的 resolved 指向索引外 → 自洽性降级（原地 mutate）
    const second = buildCodeGraph({
      root: '/r', prev: first.index, parse, now: 'T2',
      files: [{ path: 'src/a.ts', content: 'export const a = 1\n' }],
    })
    expect(second.index.files['src/a.ts']!.imports[0]!.confidence).toBe('ambiguous') // 降级确实发生了
    expect(first.index).toEqual(prevSnapshot) // 但 prev 本身必须原封不动
  })
})

describe('四查询（只读）', () => {
  const index: CodeGraphIndex = {
    version: 2, root: '/r', parser: 'tsc', generatedAt: 'T',
    files: {
      'packages/core/src/session/fold.ts': { hash: 'h1', lines: 300, symbols: [{ name: 'foldSession', kind: 'function', line: 42 }], imports: [{ spec: './event/schema.ts', resolved: 'packages/core/src/session/event/schema.ts', kind: 'static', confidence: 'resolved' }] },
      'packages/core/src/session/event-log.ts': { hash: 'h2', lines: 120, symbols: [{ name: 'EventLog', kind: 'class', line: 20 }], imports: [{ spec: './fold.ts', resolved: 'packages/core/src/session/fold.ts', kind: 'static', confidence: 'resolved' }] },
      'packages/core/src/agent/runner.ts': { hash: 'h3', lines: 800, symbols: [{ name: 'AgentRunner', kind: 'class', line: 301 }], imports: [{ spec: '../session/event-log.ts', resolved: 'packages/core/src/session/event-log.ts', kind: 'static', confidence: 'resolved' }] },
    },
  }

  it('stats：文件/符号/边 + 按包分布（供「按模块分片」规划）', () => {
    expect(queryStats(index)).toEqual({
      files: 3, symbols: 3, edges: 3,
      unresolved: 0,
      byPackage: { 'packages/core': 3 },
    })
  })

  it('module：导出符号（文件:行）+ 内部依赖 + 行数', () => {
    const m = queryModule(index, 'packages/core/src/session/fold.ts')
    expect(m?.lines).toBe(300)
    expect(m?.symbols).toEqual([{ name: 'foldSession', kind: 'function', line: 42 }])
    expect(m?.deps).toEqual(['packages/core/src/session/event/schema.ts'])
    expect(m?.unresolved, '没有盲区就不报盲区').toEqual([])
    expect(queryModule(index, 'nope.ts')).toBeUndefined()
  })

  /**
   * `G1-44`：`confidence` 这个字段**记了但零消费方**（此前只有 `stats` 自己 filter `resolved !== undefined`，
   * 而「解析不到」这件事从没被报出来过）。判据钉两件事：计数**按 confidence 算**（不是按 resolved 存在性
   * 另算一遍），以及「盲区」能按**说明符原文**点出来 —— 「不在 deps 里」不等于「没有这个依赖」。
   */
  it('★ stats 报「未解析」计数、module 点出未解析的说明符（索引有盲区就要说）', () => {
    const 有盲区: CodeGraphIndex = {
      version: 2, root: '/r', parser: 'tsc', generatedAt: 'T',
      files: {
        'src/a.ts': {
          hash: 'ha', lines: 5,
          symbols: [{ name: 'a', kind: 'function', line: 1 }],
          imports: [
            { spec: './b.ts', resolved: 'src/b.ts', kind: 'static', confidence: 'resolved' },
            { spec: 'node:fs', kind: 'static', confidence: 'ambiguous' },
            { spec: './missing.ts', kind: 'static', confidence: 'ambiguous' },
            { spec: 'node:fs', kind: 'static', confidence: 'ambiguous' }, // 重复说明符 ⇒ 明细去重
          ],
        },
        'src/b.ts': { hash: 'hb', lines: 2, symbols: [], imports: [] },
      },
    }
    expect(queryStats(有盲区)).toMatchObject({ files: 2, edges: 4, unresolved: 3 })
    const m = queryModule(有盲区, 'src/a.ts')!
    expect(m.deps, 'deps 仍然只有解析到仓内的那份').toEqual(['src/b.ts'])
    expect(m.unresolved, '按说明符原文点出盲区（去重保序）').toEqual(['node:fs', './missing.ts'])
  })

  it('who-imports：直接依赖它的仓内文件（影响面）', () => {
    const users = queryWhoImports(index, 'packages/core/src/session/fold.ts')
    expect(users.map((u) => u.path)).toEqual(['packages/core/src/session/event-log.ts'])
    expect(users[0]!.spec).toBe('./fold.ts')
  })

  it('★ flow：从符号出发沿 import 边双向追踪，且有界（不因环而失控）', () => {
    // fold.ts ↔ event-log.ts 互为 import（成环）——必须靠 maxNodes 兜住
    const down = queryFlow(index, 'foldSession', { maxNodes: 10 })
    expect(down.nodes[0]).toMatchObject({ path: 'packages/core/src/session/fold.ts', line: 42 })
    expect(down.nodes.some((n) => n.path === 'packages/core/src/session/event-log.ts')).toBe(true)
    expect(down.nodes.length).toBeLessThanOrEqual(10)
    expect(down.truncated).toBe(false)

    const tiny = queryFlow(index, 'foldSession', { maxNodes: 1 })
    expect(tiny.nodes.length).toBe(1)
    expect(tiny.truncated).toBe(true)
  })

  it('flow：符号不存在 → 空结果（不是抛错）', () => {
    expect(queryFlow(index, 'noSuchSymbol').nodes).toEqual([])
  })
})

describe('验收发现的两处缺陷（2026-09-15 真跑）', () => {
  it('★ who-imports 去重：同一文件多条语句指向它 → 只算一条（否则影响面虚报两倍）', () => {
    const idx: CodeGraphIndex = {
      version: 2, root: '/r', parser: 'tsc', generatedAt: 'T',
      files: {
        'a.ts': { hash: 'a', lines: 1, symbols: [], imports: [
          { spec: './b.ts', resolved: 'b.ts', kind: 'static', confidence: 'resolved' },
          { spec: './b.ts', resolved: 'b.ts', kind: 'static', confidence: 'resolved' }, // 同文件同说明符重复
          { spec: './b', resolved: 'b.ts', kind: 'static', confidence: 'resolved' },   // 同文件不同说明符 → 保留
        ] },
        'b.ts': { hash: 'b', lines: 1, symbols: [], imports: [] },
      },
    }
    const users = queryWhoImports(idx, 'b.ts')
    expect(users.map((u) => u.spec)).toEqual(['./b.ts', './b'])
  })

  it('★ flow 只从**真定义**出发：`export { x } from` 的再导出点不算 def', () => {
    const idx: CodeGraphIndex = {
      version: 2, root: '/r', parser: 'tsc', generatedAt: 'T',
      files: {
        'src/fold.ts': { hash: 'a', lines: 10, symbols: [{ name: 'foldSession', kind: 'function', line: 5 }], imports: [] },
        'src/index.ts': { hash: 'b', lines: 10, symbols: [{ name: 'foldSession', kind: 'reexport', line: 2 }], imports: [{ spec: './fold.ts', resolved: 'src/fold.ts', kind: 'static', confidence: 'resolved' }] },
      },
    }
    const { nodes } = queryFlow(idx, 'foldSession')
    const defs = nodes.filter((n) => n.direction === 'def')
    expect(defs.map((n) => n.path)).toEqual(['src/fold.ts']) // index.ts 的再导出点**不该**被当 def
    expect(defs[0]!.line).toBe(5)
  })
})
