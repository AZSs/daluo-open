import { describe, expect, it } from 'vitest'

import { changeHit } from '../../src/watch/hit.ts'

/**
 * `changeHit` 是 `core/watch.ts` 的**类型化门面**（判断本体逐字移植自旧页 `watch-core`，
 * `packages/server/src/ui/page.js:6923-6967`；规则判据在 `packages/web/test/core/watch.test.ts`）。
 * 这里钉门面自己那两层：①英文视图键 → 中文键的翻译没翻错（预览路径/目录）；②输入不整不炸。
 *
 * 为什么值这一层也要测：dock 的订阅回调只通过这个门面判「要不要刷新」，翻译错了就是
 * 「文件变了但树/预览不动」——静默失效，最坏的一类。
 */
const event = (path: string, kind: 'change' | 'unlink' = 'change'): { seq: number; taskId: string; path: string; kind: 'change' | 'unlink'; at: number } => ({
  seq: 1,
  taskId: 's1',
  path,
  kind,
  at: 0,
})

describe('changeHit：预览那一路（门面翻译）', () => {
  it('★ 就是这份：内容变 ⇒ change；没了 ⇒ gone（这一条可以立刻判死）', () => {
    const view = { previewPath: 'src/a.ts', dirs: [] }
    expect(changeHit(event('src/a.ts'), view)).toEqual({ preview: 'change', dirs: [] })
    expect(changeHit(event('src/a.ts', 'unlink'), view).preview).toBe('gone')
  })

  it('★ 上层目录被删 ⇒ 只报 change（mv/原子替换先 unlink 再 add，判死会误报）', () => {
    const view = { previewPath: 'src/a.ts', dirs: [] }
    expect(changeHit(event('src', 'unlink'), view).preview).toBe('change')
  })

  it('★ 无关改动 ⇒ null；没开预览 ⇒ null（不假装有视图要刷）', () => {
    expect(changeHit(event('docs/x.md'), { previewPath: 'src/a.ts', dirs: [] }).preview).toBeNull()
    expect(changeHit(event('src/a.ts'), { previewPath: '', dirs: [] }).preview).toBeNull()
  })

  it('★ path 为空（平台给不出名字）⇒ 预览当「可能变了」处理（宁可多探一次）', () => {
    expect(changeHit(event(''), { previewPath: 'src/a.ts', dirs: [] }).preview).toBe('change')
  })
})

describe('changeHit：文件树那一路（只重取受影响的已展开层）', () => {
  const dirs = ['', 'src', 'src/agent', 'docs']
  const view = { previewPath: '', dirs }

  it('★ 变动落在某层里 ⇒ 只重取那一层（顺序保持输入顺序）', () => {
    expect(changeHit(event('src/a.ts'), view).dirs).toEqual(['src'])
    expect(changeHit(event('top.md'), view).dirs).toEqual([''])
    expect(changeHit(event('src/agent/x.ts'), view).dirs).toEqual(['src/agent'])
  })

  it('★ 变动是某层自己（目录增删/改名）⇒ 它自己 + 父层', () => {
    expect(changeHit(event('docs', 'unlink'), view).dirs).toEqual(['', 'docs'])
  })

  it('★ 变动是某层所在子树 ⇒ 它下面展开着的层也算受影响', () => {
    expect(changeHit(event('src'), view).dirs).toEqual(['', 'src', 'src/agent'])
  })

  it('★ 不重取没开着的深层，也不动无关层', () => {
    expect(changeHit(event('src/agent/tools/x.ts'), view).dirs).toEqual([])
    expect(changeHit(event('unopened/x.ts'), view).dirs).toEqual([])
    expect(changeHit(event('docs/x.md'), view).dirs).toEqual(['docs'])
  })

  it('★ path 为空 ⇒ 已展开的全重取（最保守的一档）', () => {
    expect(changeHit(event(''), view).dirs).toEqual(dirs)
  })
})

describe('changeHit：输入不整不炸', () => {
  it('★ 空变更/空视图按最保守档走，不抛', () => {
    expect(changeHit(null, { previewPath: 'a.ts', dirs: [] })).toEqual({ preview: 'change', dirs: [] })
    expect(changeHit(undefined, null)).toEqual({ preview: null, dirs: [] })
    expect(changeHit(event('a.ts', 'unlink'), null)).toEqual({ preview: null, dirs: [] })
    expect(changeHit(event('a.ts'), { previewPath: 'a.ts' } as unknown as { previewPath: string; dirs: string[] }).preview).toBe('change')
  })
})
