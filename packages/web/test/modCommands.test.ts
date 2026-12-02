import { describe, expect, it } from 'vitest'

import { 列命令, 格式化命令项, 筛选命令, 命令请求体, 执行命令请求, 跑命令动作, 取新open, 命令执行哨兵, 命令按钮态 } from '../src/modCommands.ts'

const 组s = [
  { id: 'pane.js', commands: { advance: { description: '推进' } } },
  {
    id: 'code-modernization',
    commands: {
      plan: { description: '做计划', argumentHint: '<阶段数>', prompt: true },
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
    expect(条目[0]).toEqual({ id: 'code-modernization', name: 'plan', description: '做计划', argumentHint: '<阶段数>', prompt: true })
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
  const 请求 = (id: string, seq: number, epoch = 'e1') => ({ id, focus: true, seq, epoch })

  it('[AC-37] ★ 同一 seq 不重放；多条新请求按 seq 升序全部派发（不只一条）', () => {
    expect(取新open([请求('a', 3)], 3, 'e1')).toEqual({ 请求s: [], 已见: 3, epoch: 'e1' })
    expect(取新open(undefined, 0)).toEqual({ 请求s: [], 已见: 0 })
    const 多 = 取新open([请求('a', 4), 请求('b', 6)], 0, 'e1')
    expect(多.请求s.map((r) => r.seq)).toEqual([4, 6])
    expect(多.已见).toBe(6)
    // 只追平到 4：6 留给下一次
    const 半 = 取新open([请求('a', 4), 请求('b', 6)], 4, 'e1')
    expect(半.请求s.map((r) => r.seq)).toEqual([6])
    expect(半.已见).toBe(6)
  })

  it('[AC-37] ★ store 代际变化（server 重启）⇒ 已见归零，新请求不被永久吞掉', () => {
    const 重启 = 取新open([请求('a', 1, 'e2')], 9, 'e1')
    expect(重启.请求s.map((r) => r.seq)).toEqual([1])
    expect(重启.已见).toBe(1)
    expect(重启.epoch).toBe('e2')
  })
})

describe('提示词命令的视图门（AC-44）', () => {
  it('[AC-44] ★ 提示词命令在非会话视图被拒；会话视图放行；普通命令不受限', () => {
    const 提示词 = { id: 'pkg', name: 'plan', description: '做计划', prompt: true }
    const 普通 = { id: 'pane.js', name: 'advance', description: '推进' }
    expect(命令执行哨兵(提示词, false)).toContain('会话视图')
    expect(命令执行哨兵(提示词, true)).toBeUndefined()
    expect(命令执行哨兵(普通, false)).toBeUndefined()
  })

  it('[AC-44] ★ 按钮态由哨兵派生：禁用/标签/提示一处出，执行中优先', () => {
    const 提示词 = { id: 'pkg', name: 'plan', description: '做计划', prompt: true }
    const 普通 = { id: 'pane.js', name: 'advance', description: '推进' }
    const 非会话 = 命令按钮态(提示词, false, false)
    expect(非会话.禁用).toBe(true)
    expect(非会话.标签).toBe('需会话视图')
    expect(非会话.提示).toContain('会话视图')
    expect(命令按钮态(提示词, true, false)).toEqual({ 禁用: false, 标签: '执行' })
    expect(命令按钮态(普通, false, false)).toEqual({ 禁用: false, 标签: '执行' })
    expect(命令按钮态(普通, false, true)).toEqual({ 禁用: true, 标签: '执行中…' })
  })

  it('[AC-44] ★ 列命令保留 prompt 标记（UI 据此显示与禁用）', () => {
    const 条目 = 列命令([{ id: 'pkg', commands: { plan: { description: '做计划', prompt: true } } }])
    expect(条目[0]?.prompt).toBe(true)
  })
})
