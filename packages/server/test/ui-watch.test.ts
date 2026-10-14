import { describe, expect, it } from 'vitest'

import { UI_JS } from '../src/ui.ts'

/**
 * 变更订阅的**呈现侧判断**（spec/file-watch.md 呈现侧；`G2-40`）：判据跑的就是发出去的源码
 * ——从 `UI_JS` 按 `watch-core` 标记切出纯函数，喂真输入（与 `ui-refs` / `ui-markdown` 同法）。
 *
 * 钉三条：①预览只有「就是你正看的这份」才直接判 `gone`，**上层目录**被删不判死（`mv`/原子替换
 * 都会 unlink+add，判死会误报）；②目录重取只覆盖「受影响且**开着**」的那些层，不许整树重画；
 * ③`path === ''`（平台给不出名字）是最保守的一档：展开着的全重取。
 */
interface 命中 { 预览: string | null; 目录: string[] }
interface Core { 变更命中: (变更: unknown, 视图: unknown) => 命中 }

function loadCore(): Core {
  const mark = ['/* watch-core:start', '/* watch-core:end */'] as const
  for (const m of mark) {
    expect(UI_JS.indexOf(m), `${m} 必须存在且恰好一处`).toBe(UI_JS.lastIndexOf(m))
    expect(UI_JS.indexOf(m)).toBeGreaterThan(0)
  }
  const src = UI_JS.slice(UI_JS.indexOf(mark[0]), UI_JS.indexOf(mark[1]))
  expect(src.length).toBeGreaterThan(500)
  expect(src).toContain('function 变更命中')
  expect(src, '纯函数区段不许碰 DOM（Node 里装不起来就白测了）').not.toContain('document')
  return new Function(`${src}\nreturn { 变更命中: 变更命中 }`)() as Core
}

const core = loadCore()

describe('变更命中：预览那一路', () => {
  it('★ 就是这份 + 内容变了 ⇒ change；**不在了** ⇒ gone（这条可以立刻判死）', () => {
    const 视图 = { 预览路径: 'src/a.ts', 目录: [] }
    expect(core.变更命中({ path: 'src/a.ts', kind: 'change' }, 视图)).toEqual({ 预览: 'change', 目录: [] })
    expect(core.变更命中({ path: 'src/a.ts', kind: 'unlink' }, 视图).预览).toBe('gone')
  })

  it('★ 上层目录被删 ⇒ 只报 change，**不判死**（`mv`/原子替换先 unlink 再 add，判死会误报）', () => {
    const 视图 = { 预览路径: 'src/a.ts', 目录: [] }
    expect(core.变更命中({ path: 'src', kind: 'unlink' }, 视图).预览).toBe('change')
    expect(core.变更命中({ path: 'src', kind: 'change' }, 视图).预览).toBe('change')
  })

  it('★ 无关的改动 ⇒ 什么都不动；没开预览 / 路径为空 ⇒ null（不假装有视图要刷）', () => {
    const 视图 = { 预览路径: 'src/a.ts', 目录: [] }
    expect(core.变更命中({ path: 'docs/x.md', kind: 'change' }, 视图).预览).toBeNull()
    expect(core.变更命中({ path: 'src/other.ts', kind: 'change' }, 视图).预览).toBeNull()
    expect(core.变更命中({ path: 'src/a.ts', kind: 'change' }, { 预览路径: '', 目录: [] }).预览).toBeNull()
  })

  it('★ 平台给不出名字（`path: ""`）⇒ 当前预览当「可能变了」处理（宁可多探一次）', () => {
    expect(core.变更命中({ path: '', kind: 'change' }, { 预览路径: 'src/a.ts', 目录: [] }).预览).toBe('change')
  })
})

describe('变更命中：文件树那一路（只重取受影响的**已展开**层）', () => {
  const 展开 = ['', 'src', 'src/agent', 'docs']
  const 视图 = { 预览路径: '', 目录: 展开 }

  it('★ 变的是某一层里的东西 ⇒ 重取**它所在的那一层**（顶层变才动顶层）', () => {
    expect(core.变更命中({ path: 'src/a.ts', kind: 'change' }, 视图).目录).toEqual(['src'])
    expect(core.变更命中({ path: 'top.md', kind: 'change' }, 视图).目录).toEqual([''])
    expect(core.变更命中({ path: 'src/agent/x.ts', kind: 'change' }, 视图).目录).toEqual(['src/agent'])
  })

  it('★ 变的是某一层**本身**（目录增删/改名）⇒ 它自己 + 它的父层都要重取', () => {
    expect(core.变更命中({ path: 'docs', kind: 'unlink' }, 视图).目录).toEqual(['', 'docs'])
  })

  it('★ 变的是某层**所在子树**（目录被换掉）⇒ 它下面展开着的层也算受影响', () => {
    expect(core.变更命中({ path: 'src', kind: 'change' }, 视图).目录).toEqual(['', 'src', 'src/agent'])
  })

  it('★ 不重取没开着的层，也不重取无关的层（重取要付一次 /files + 重画）', () => {
    expect(core.变更命中({ path: 'src/a.ts', kind: 'change' }, 视图).目录).not.toContain('')
    expect(core.变更命中({ path: 'src/a.ts', kind: 'change' }, 视图).目录).not.toContain('src/agent')
    // 变动落在**没开着的更深一层**里（`src/agent/tools/`）：开着的那两层列表都没变 ⇒ 一条都不重取
    expect(core.变更命中({ path: 'src/agent/tools/x.ts', kind: 'change' }, 视图).目录).toEqual([])
    expect(core.变更命中({ path: 'unopened/x.ts', kind: 'change' }, 视图).目录).toEqual([])
    expect(core.变更命中({ path: 'docs/x.md', kind: 'change' }, 视图).目录).toEqual(['docs'])
  })

  it('★ `path: ""`（平台给不出名字）⇒ 展开着的**全**重取（保守的那一档）', () => {
    expect(core.变更命中({ path: '', kind: 'change' }, 视图).目录).toEqual(展开)
  })

  it('★ 输入不整（缺字段/怪 kind）不炸：怪 kind 一律当 change，空变更按**最保守**的那档走', () => {
    // `null` 变更读出来 path 是 `''` ⇒ 落到「平台给不出名字」那一档（预览当可能变了）
    expect(core.变更命中(null, { 预览路径: 'a.ts', 目录: [] })).toEqual({ 预览: 'change', 目录: [] })
    expect(core.变更命中({ path: 'a.ts', kind: 'whatever' }, { 预览路径: 'a.ts' }).预览).toBe('change')
    expect(core.变更命中({ path: 'a.ts', kind: 'unlink' }, null).预览).toBeNull()
  })
})
