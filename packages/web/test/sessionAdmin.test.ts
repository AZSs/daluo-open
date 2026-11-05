import { describe, expect, it } from 'vitest'

import type { SessionGroupInfo } from '../src/api.ts'
import { assistantAnchor, canFork, labelsToRows, rowsToLabels, splitArchived } from '../src/sessionAdmin.ts'

const 组 = (name: string, active: boolean, sessions: SessionGroupInfo['sessions']): SessionGroupInfo => ({
  name,
  root: `/work/${name}`,
  active,
  exists: true,
  sessions,
})

const 行 = (name: string, archived = false): SessionGroupInfo['sessions'][number] => ({
  name,
  createdAtMs: 1,
  lastActiveMs: 2,
  archived,
})

describe('labelsToRows / rowsToLabels', () => {
  it('没有标签 → 零行；有标签保持键序', () => {
    expect(labelsToRows(undefined)).toEqual([])
    expect(labelsToRows({})).toEqual([])
    expect(labelsToRows({ ticket: 'DALUO-142', branch: 'feat/web-trajectory' })).toEqual([
      { key: 'ticket', value: 'DALUO-142' },
      { key: 'branch', value: 'feat/web-trajectory' },
    ])
  })

  it('保存时去空白、丢空键、重复键后者覆盖（整份字典覆盖的语义）', () => {
    expect(rowsToLabels([
      { key: ' ticket ', value: ' DALUO-142 ' },
      { key: '   ', value: '没填键' },
      { key: 'branch', value: 'feat/a' },
      { key: 'branch', value: 'feat/b' },
    ])).toEqual({ ticket: 'DALUO-142', branch: 'feat/b' })
  })

  it('全空行 = 清空（写 {}），值为空串保留（键是自由字符串，空值不等同于删键）', () => {
    expect(rowsToLabels([{ key: '', value: '' }])).toEqual({})
    expect(rowsToLabels([{ key: 'pr', value: '' }])).toEqual({ pr: '' })
  })
})

describe('splitArchived', () => {
  it('按 archived 位分两堆，组顺序 / active 标记 / 其余字段原样保留', () => {
    const { active, archived } = splitArchived([
      组('daluo', true, [行('a'), 行('b', true), 行('c')]),
      组('other', false, [行('d', true)]),
    ])
    expect(active.map((group) => [group.name, group.active, group.sessions.map((row) => row.name)])).toEqual([
      ['daluo', true, ['a', 'c']],
      ['other', false, []],
    ])
    expect(archived.map(({ group, row }) => [group.name, row.name, row.archived])).toEqual([
      ['daluo', 'b', true],
      ['other', 'd', true],
    ])
  })

  it('全活跃 → 归档堆为空；全归档 → 活跃组保留但会话为空（组头计数会是 0）', () => {
    expect(splitArchived([组('daluo', true, [行('a')])]).archived).toEqual([])
    const { active, archived } = splitArchived([组('daluo', true, [行('a', true)])])
    expect(active[0]?.sessions).toEqual([])
    expect(archived).toHaveLength(1)
  })
})

describe('消息级分叉锚点', () => {
  it('助手块取块内最后一条事件的 seq；空块没有锚点', () => {
    expect(assistantAnchor([{ seq: 36 }, { seq: 38 }])).toBe(38)
    expect(assistantAnchor([])).toBeNull()
  })

  it('anchors 未知（null）时不隐藏按钮；取到之后只认集合内的 seq', () => {
    expect(canFork(null, 38)).toBe(true)
    expect(canFork(new Set([36, 38]), 38)).toBe(true)
    expect(canFork(new Set([36, 38]), 363)).toBe(false)
    expect(canFork(null, null)).toBe(false)
  })
})
