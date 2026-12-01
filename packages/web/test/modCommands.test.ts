import { describe, expect, it } from 'vitest'

import { 列命令, 格式化命令项, 筛选命令 } from '../src/modCommands.ts'

const 组s = [
  { id: 'pane.js', commands: { advance: { description: '推进' } } },
  {
    id: 'code-modernization',
    commands: {
      plan: { description: '做计划', argumentHint: '<阶段数>' },
      scan: { description: '扫描' },
    },
  },
]

describe('Dock 命令页签（AC-30/35）', () => {
  it('[AC-36] ★ 摊平并按 (id, name) 稳定排序；argument-hint 保留', () => {
    const 条目 = 列命令(组s)
    expect(条目.map((c) => `${c.id}/${c.name}`)).toEqual([
      'code-modernization/plan',
      'code-modernization/scan',
      'pane.js/advance',
    ])
    expect(条目[0]).toEqual({ id: 'code-modernization', name: 'plan', description: '做计划', argumentHint: '<阶段数>' })
  })

  it('[AC-36] ★ 筛选大小写不敏感，命中 id / name / description', () => {
    const 条目 = 列命令(组s)
    expect(筛选命令(条目, 'PLAN').map((c) => c.name)).toEqual(['plan'])
    expect(筛选命令(条目, 'pane').map((c) => c.name)).toEqual(['advance'])
    expect(筛选命令(条目, '扫描').map((c) => c.name)).toEqual(['scan'])
    expect(筛选命令(条目, '')).toHaveLength(3)
    expect(筛选命令(条目, 'zzz')).toEqual([])
  })

  it('[AC-36] ★ 行文案与 TUI 同形状；没有命令面时是空表（UI 显示空态）', () => {
    expect(格式化命令项({ id: 'pkg', name: 'plan', description: '做计划', argumentHint: '<目标>' })).toBe('pkg · plan <目标> — 做计划')
    expect(格式化命令项({ id: 'pkg', name: 'run', description: '' })).toBe('pkg · run')
    expect(列命令(undefined)).toEqual([])
  })
})
