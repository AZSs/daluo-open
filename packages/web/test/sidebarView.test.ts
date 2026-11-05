import { describe, expect, it } from 'vitest'

import { 默认偏好, 存偏好, 读偏好, 整理会话, type 视图偏好 } from '../src/sidebarView.ts'
import type { SessionGroupInfo, SessionRow } from '../src/api.ts'

const row = (name: string, title: string, ms: number, archived = false): SessionRow => ({
  name, title, createdAtMs: ms, lastActiveMs: ms, archived,
})
const group = (root: string, name: string, sessions: SessionRow[], active = false): SessionGroupInfo => ({ root, name, active, exists: true, sessions })
const groups: readonly SessionGroupInfo[] = [
  group('/proj/a', 'a', [row('s1', '甲', 100), row('s2', '乙', 300), row('s9', '旧', 50, true)], true),
  group('/proj/b', 'b', [row('s3', '丙', 200)]),
]

const pref = (patch: Partial<视图偏好>): 视图偏好 => ({ ...默认偏好, ...patch })

describe('侧栏视图：分组方式', () => {
  it('按工作区：每个工作区一个分组；空分组不画', () => {
    const model = 整理会话(groups, pref({ grouping: 'workspace', sorting: 'recent' }))
    expect(model.sections.map((s) => [s.title, s.rows.length])).toEqual([['a', 2], ['b', 1]])
    expect(model.sections[0]?.rows.map((r) => r.row.name)).toEqual(['s2', 's1']) // recent
    expect(model.total).toBe(3)
  })

  it('★ 按工作区树：父目录节点（无行）+ 子工作区分组（depth 1）', () => {
    const model = 整理会话(groups, pref({ grouping: 'tree' }))
    expect(model.sections[0]).toMatchObject({ title: 'proj', depth: 0, rows: [] })
    expect(model.sections.slice(1).map((s) => [s.title, s.depth, s.rows.length])).toEqual([['a', 1, 2], ['b', 1, 1]])
  })

  it('单列表：一个「全部会话」分组，行按排序方式（recent 全局降序）', () => {
    const model = 整理会话(groups, pref({ grouping: 'flat', sorting: 'recent' }))
    expect(model.sections).toHaveLength(1)
    expect(model.sections[0]?.title).toBe('全部会话')
    expect(model.sections[0]?.rows.map((r) => r.row.name)).toEqual(['s2', 's3', 's1'])
  })

  it('manual：服务端给的顺序原样用（不重排）', () => {
    const model = 整理会话(groups, pref({ sorting: 'manual' }))
    expect(model.sections[0]?.rows.map((r) => r.row.name)).toEqual(['s1', 's2'])
  })
})

describe('侧栏视图：筛选与查询', () => {
  it('隐藏已归档：归档行不画；全部：归档行留在 archivedRows；仅已归档：只出归档行', () => {
    expect(整理会话(groups, pref({ filter: 'active' })).archivedRows).toHaveLength(0)
    expect(整理会话(groups, pref({ filter: 'all' })).archivedRows.map((r) => r.row.name)).toEqual(['s9'])
    const only = 整理会话(groups, pref({ filter: 'archived' }))
    expect(only.sections).toHaveLength(0)
    expect(only.archivedRows.map((r) => r.row.name)).toEqual(['s9'])
    expect(only.total).toBe(0)
  })

  it('查询只按标题过滤；空结果不画空分组', () => {
    const model = 整理会话(groups, pref({}), '乙')
    expect(model.sections.map((s) => s.rows.map((r) => r.row.name))).toEqual([['s2']])
    const empty = 整理会话(groups, pref({}), '不存在')
    expect(empty.sections).toHaveLength(0)
    expect(empty.total).toBe(0)
  })
})

describe('侧栏视图：偏好读写', () => {
  it('坏值/旧值回落缺省；合法值原样读', () => {
    const store = (raw: string | null) => ({ getItem: () => raw })
    expect(读偏好(store('not-json'))).toEqual(默认偏好)
    expect(读偏好(store(JSON.stringify({ grouping: 'flat', sorting: 'bogus', filter: 'archived' })))).toEqual({ ...默认偏好, grouping: 'flat', filter: 'archived' })
    const written: string[] = []
    存偏好({ grouping: 'tree', sorting: 'manual', filter: 'active' }, { setItem: (_k, value) => { written.push(value) } })
    expect(JSON.parse(written[0]!)).toEqual({ grouping: 'tree', sorting: 'manual', filter: 'active' })
  })
})
