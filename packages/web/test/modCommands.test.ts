import { describe, expect, it } from 'vitest'

import { 列命令, 格式化命令项, 筛选命令, 命令请求体, 执行命令请求, 跑命令动作, 取新open } from '../src/modCommands.ts'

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

describe('命令执行链路（AC-36）', () => {
  it('[AC-36] ★ 请求体：kind=command、参数缺省时省略 value', () => {
    expect(命令请求体('pkg', 'plan')).toEqual({ id: 'pkg', kind: 'command', key: 'plan' })
    expect(命令请求体('pkg', 'plan', 'a b')).toEqual({ id: 'pkg', kind: 'command', key: 'plan', value: 'a b' })
  })

  it('[AC-36] ★ 执行：成功/服务端 ok:false/网络抛错都归一化为带原话的结果', async () => {
    const 收到: { path: string; body: unknown }[] = []
    const ok = await 执行命令请求(async (path, body) => { 收到.push({ path, body }); return { ok: true } }, 'pkg', 'plan', 'x')
    expect(ok).toEqual({ ok: true })
    expect(收到[0]?.path).toBe('/mods/event')
    expect(收到[0]?.body).toMatchObject({ kind: 'command', id: 'pkg', key: 'plan', value: 'x' })

    const 拒 = await 执行命令请求(async () => ({ ok: false, error: '没有这条命令：x' }), 'pkg', 'x')
    expect(拒).toEqual({ ok: false, error: '没有这条命令：x' })

    const 断 = await 执行命令请求(async () => { throw new Error('HTTP 413') }, 'pkg', 'plan')
    expect(断).toEqual({ ok: false, error: 'HTTP 413' })
  })

  it('[AC-36] ★ 成败都广播 changed（命令可能改了命令面/store）', async () => {
    let 次 = 0
    await 跑命令动作(async () => ({ ok: true }), () => { 次 += 1 }, 'pkg', 'plan')
    await 跑命令动作(async () => ({ ok: false, error: 'boom' }), () => { 次 += 1 }, 'pkg', 'plan')
    expect(次).toBe(2)
  })
})

describe('$.ui.open 去重（AC-37）', () => {
  it('[AC-37] ★ 同一 seq 只派发一次；新 seq 才派发；多条时取最早、已见取最大', () => {
    expect(取新open([{ id: 'a', focus: true, seq: 3 }], 3)).toEqual({ 已见: 3 })
    expect(取新open(undefined, 0)).toEqual({ 已见: 0 })
    const 一 = 取新open([{ id: 'a', focus: true, seq: 4 }], 3)
    expect(一.请求?.seq).toBe(4)
    expect(一.已见).toBe(4)
    const 多 = 取新open([
      { id: 'a', focus: true, seq: 4 },
      { id: 'b', focus: false, seq: 6 },
    ], 4)
    expect(多.请求?.id).toBe('b')
    expect(多.已见).toBe(6)
  })
})
