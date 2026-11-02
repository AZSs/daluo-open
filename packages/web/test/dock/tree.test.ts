import { describe, expect, it } from 'vitest'

import {
  dirsCollapse,
  dirsExpand,
  dirsFailed,
  dirsLoaded,
  dirsLoadStart,
  expandedDirs,
  flattenTree,
  joinPath,
  normalizeListing,
  rootNote,
  rootTruncatedNote,
  sortEntries,
  treeIndent,
  type DirMap,
  type DirState,
  type TreeRow,
} from '../../src/dock/tree.ts'
import type { DockDirEntry, DockDirListing } from '../../src/dock/types.ts'

/**
 * 文件树的纯逻辑（task-8 要求覆盖「树扁平化/展开」）：
 * - 目录在前只是呈现排序（服务端只保证名字序）；
 * - 懒展开：只有展开且载入过的目录才下钻，说明行跟在它说明的那一格后面；
 * - 空 / 截断 / 读不到都作为行出现（不装成看全了）。
 */
const EMPTY: DirState = { entries: [], expanded: false, loaded: false, loading: false, error: null, truncated: false }

function dir(over: Partial<DirState> = {}): DirState {
  return { ...EMPTY, ...over }
}

function entry(name: string, type: DockDirEntry['type'], size?: number): DockDirEntry {
  return size === undefined ? { name, type } : { name, type, size }
}

function map(entries: Record<string, DirState>): DirMap {
  return entries
}

describe('文件树：路径、排序与懒载入状态', () => {
  it('★ 路径拼接：根为空、层级用 / 连', () => {
    expect(joinPath('', 'a')).toBe('a')
    expect(joinPath('a', 'b')).toBe('a/b')
    expect(joinPath('a/b', 'c')).toBe('a/b/c')
  })

  it('★ 条目排序：目录在前、其余按名字码点序（不引 locale 差异）', () => {
    const sorted = sortEntries([
      entry('z.ts', 'file'),
      entry('B.txt', 'file'),
      entry('src', 'directory'),
      entry('a.ts', 'file'),
      entry('.git', 'directory'),
      entry('pipe', 'other'),
    ])
    expect(sorted.map((item) => item.name)).toEqual(['.git', 'src', 'B.txt', 'a.ts', 'pipe', 'z.ts'])
    expect(sortEntries([])).toEqual([])
  })

  it('★ 响应归一：坏条目丢掉、坏 type 归 other、size 只留数字', () => {
    const raw = {
      entries: [
        { name: 'b.txt', type: 'file', size: 3 },
        { name: 'a', type: 'directory' },
        { name: 'bad', type: 'weird', size: 1 },
        { name: 123 },
      ],
      truncated: true,
    } as unknown as DockDirListing
    const listing = normalizeListing(raw)
    expect(listing.truncated).toBe(true)
    expect(listing.entries.map((item) => item.name), '目录 a 在前').toEqual(['a', 'b.txt', 'bad'])
    expect(listing.entries[1]).toEqual({ name: 'b.txt', type: 'file', size: 3 })
    expect(listing.entries[2]).toEqual({ name: 'bad', type: 'other', size: 1 })
    expect(normalizeListing(undefined)).toEqual({ entries: [], truncated: false })
  })

  it('★ 展开/收起/载入中/载入完成/失败的状态迁移', () => {
    const expanded = dirsExpand(map({}), 'src')
    expect(expanded.src).toEqual({ entries: [], expanded: true, loaded: false, loading: false, error: null, truncated: false })
    const loading = dirsLoadStart(expanded, 'src')
    expect(loading.src?.loading).toBe(true)
    expect(loading.src?.loaded).toBe(false)
    const loaded = dirsLoaded(loading, 'src', { entries: [entry('a.ts', 'file', 1)], truncated: true })
    expect(loaded.src).toEqual({ entries: [{ name: 'a.ts', type: 'file', size: 1 }], expanded: true, loaded: true, loading: false, error: null, truncated: true })
    const failed = dirsFailed(dirsLoadStart(loaded, 'src'), 'src', '读不到目录：boom')
    expect(failed.src).toEqual({ entries: [], expanded: true, loaded: false, loading: false, error: '读不到目录：boom', truncated: false })
    expect(dirsCollapse(loaded, 'src').src?.expanded).toBe(false)
    expect(dirsCollapse(map({}), 'nope')).toEqual({})
    expect(dirsExpand(map({}), 'a/b').a, '未出现过的目录也能先展开').toBeUndefined()
    expect(Object.keys(dirsExpand(map({}), 'a/b'))).toEqual(['a/b'])
  })

  it('★ 应答晚到不改展开态：点开又收起时载入完成仍保持收起（旧页 kid.hidden 是用户态）', () => {
    let dirs = dirsLoaded({}, '', normalizeListing({ entries: [entry('src', 'directory')] }))
    dirs = dirsLoadStart(dirsExpand(dirs, 'src'), 'src') // 点开：先展开、再发请求
    dirs = dirsCollapse(dirs, 'src') // 应答回来之前又收起了
    dirs = dirsLoaded(dirs, 'src', normalizeListing({ entries: [entry('a.ts', 'file')] }))
    expect(dirs.src?.expanded).toBe(false)
    expect(flattenTree(dirs).map((row) => (row.kind === 'entry' ? row.name : row.text))).toEqual(['src'])
  })
})

describe('文件树：扁平化与说明行', () => {
  it('★ 只下钻已展开的目录，行按 DFS 顺序带正确深度', () => {
    const dirs = map({
      '': dir({
        expanded: true,
        loaded: true,
        entries: sortEntries([
          entry('src', 'directory'),
          entry('a.txt', 'file', 12),
          entry('pipe', 'other'),
        ]),
      }),
      src: dir({ expanded: true, loaded: true, entries: [entry('b.ts', 'file')] }),
    })
    expect(flattenTree(dirs)).toEqual([
      { kind: 'entry', path: 'src', name: 'src', type: 'directory', depth: 0, expanded: true },
      { kind: 'entry', path: 'src/b.ts', name: 'b.ts', type: 'file', depth: 1, expanded: false },
      { kind: 'entry', path: 'a.txt', name: 'a.txt', type: 'file', depth: 0, size: 12, expanded: false },
      { kind: 'entry', path: 'pipe', name: 'pipe', type: 'other', depth: 0, expanded: false },
    ] satisfies TreeRow[])
  })

  it('★ 收起 / 还没载入：不出现子行，也没有说明行', () => {
    const dirs = map({
      '': dir({ expanded: true, loaded: true, entries: [entry('src', 'directory')] }),
      src: dir({ expanded: false }),
    })
    expect(flattenTree(dirs)).toEqual([
      { kind: 'entry', path: 'src', name: 'src', type: 'directory', depth: 0, expanded: false },
    ])
  })

  it('★ 展开中：读取中 / 空目录 / 读不到 / 截断各是一行，位置跟在目录行后', () => {
    const loading = map({
      '': dir({ expanded: true, loaded: true, entries: [entry('src', 'directory')] }),
      src: dir({ expanded: true, loading: true }),
    })
    expect(flattenTree(loading)).toEqual([
      { kind: 'entry', path: 'src', name: 'src', type: 'directory', depth: 0, expanded: true },
      { kind: 'note', tone: 'note', text: '读取中…', depth: 1 },
    ])

    const empty = map({
      '': dir({ expanded: true, loaded: true, entries: [entry('src', 'directory')] }),
      src: dir({ expanded: true, loaded: true }),
    })
    expect(flattenTree(empty)).toEqual([
      { kind: 'entry', path: 'src', name: 'src', type: 'directory', depth: 0, expanded: true },
      { kind: 'note', tone: 'note', text: '（空目录）', depth: 1 },
    ])

    const failed = map({
      '': dir({ expanded: true, loaded: true, entries: [entry('src', 'directory')] }),
      src: dir({ expanded: true, error: '读不到目录：boom' }),
    })
    expect(flattenTree(failed)).toEqual([
      { kind: 'entry', path: 'src', name: 'src', type: 'directory', depth: 0, expanded: true },
      { kind: 'note', tone: 'error', text: '读不到目录：boom', depth: 1 },
    ])

    const truncated = map({
      '': dir({ expanded: true, loaded: true, entries: [entry('src', 'directory')] }),
      src: dir({ expanded: true, loaded: true, truncated: true, entries: [entry('x.ts', 'file')] }),
    })
    expect(flattenTree(truncated)).toEqual([
      { kind: 'entry', path: 'src', name: 'src', type: 'directory', depth: 0, expanded: true },
      { kind: 'entry', path: 'src/x.ts', name: 'x.ts', type: 'file', depth: 1, expanded: false },
      { kind: 'note', tone: 'note', text: '（条目已截断：服务端只回了前 1 个）', depth: 1 },
    ])
  })

  it('★ 根目录的说明行：读取中 / 空 / 读不到；截断说明单独放在末尾', () => {
    expect(rootNote(map({}))).toEqual({ tone: 'note', text: '读取中…' })
    expect(rootNote(map({ '': dir({ loading: true }) }))).toEqual({ tone: 'note', text: '读取中…' })
    expect(rootNote(map({ '': dir({ loaded: true }) })), '根是空目录').toEqual({ tone: 'note', text: '（空目录）' })
    expect(rootNote(map({ '': dir({ loaded: true, error: '读不到目录：x' }) }))).toEqual({ tone: 'error', text: '读不到目录：x' })
    expect(rootNote(map({ '': dir({ loaded: true, entries: [entry('a', 'file')] }) }))).toBeNull()
    expect(rootTruncatedNote(map({ '': dir({ loaded: true, truncated: true, entries: [entry('a', 'file')] }) }))).toBe(
      '（条目已截断：服务端只回了前 1 个）',
    )
    expect(rootTruncatedNote(map({ '': dir({ loaded: true }) }))).toBeNull()
    expect(rootTruncatedNote(map({}))).toBeNull()
  })

  it('★ 可见的已展开目录（变更重取的输入）：只有沿展开链能走到的层', () => {
    const tree = map({
      '': dir({ expanded: true, loaded: true, entries: [entry('src', 'directory'), entry('docs', 'directory'), entry('a.md', 'file')] }),
      src: dir({ expanded: true, loaded: true, entries: [entry('agent', 'directory'), entry('x.ts', 'file')] }),
      'src/agent': dir({ expanded: true, loaded: true, entries: [entry('y.ts', 'file')] }),
      // docs 没展开：不进清单（它的子层 expanded 状态即使留着也不算「可见」）
      docs: dir({ expanded: false, loaded: true, entries: [entry('deep', 'directory')] }),
      'docs/deep': dir({ expanded: true, loaded: true, entries: [] }),
    })
    expect(expandedDirs(tree)).toEqual(['', 'src', 'src/agent'])
  })

  it('★ 父层收起 ⇒ 子层（即使 expanded 还留着）不算可见：不为一条变更付 /files', () => {
    const tree = map({
      '': dir({ expanded: true, loaded: true, entries: [entry('src', 'directory')] }),
      src: dir({ expanded: false, loaded: true, entries: [entry('agent', 'directory')] }),
      'src/agent': dir({ expanded: true, loaded: true, entries: [] }),
    })
    expect(expandedDirs(tree)).toEqual([''])
  })

  it('★ 空状态/没载入的树也安全：只有根', () => {
    expect(expandedDirs(map({}))).toEqual([''])
    expect(expandedDirs(map({ '': dir() }))).toEqual([''])
  })

  it('★ 缩进：旧页 10 + depth×18 px', () => {
    expect(treeIndent(0)).toBe('10px')
    expect(treeIndent(1)).toBe('28px')
    expect(treeIndent(2)).toBe('46px')
  })
})
