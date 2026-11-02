/**
 * 轨迹纯逻辑判据（`src/traj/model.ts`）：拍平顺序、行列对齐、kind 徽章、位置/耗时/token 列、计数。
 *
 * 拍平口径的判据是**对拍旧纯函数**：`core/traj.ts` 的 `flatTrajRows`（逐字从旧页 `page.js:833-847` 抽出）——
 * 我的行只多带 step 序号，顺序与 turnStart 必须与它逐行一致；改错顺序/把 preamble 混进回合即红。
 */
import { describe, expect, it } from 'vitest'

import { flatTrajRows, trajCounts } from '../../src/core/traj.ts'
import {
  TRAJ_COLUMNS,
  buildTable,
  columnsFor,
  countsOf,
  countsText,
  flattenTrajectory,
  kindBadge,
  parseTrajectory,
  positionText,
  rowValues,
  type TrajRow,
} from '../../src/traj/model.ts'
import { 示例轨迹, 空轨迹 } from './fixture.ts'

describe('parseTrajectory：形状不认就 null（不拿空表冒充空会话）', () => {
  it('正常回包：preamble / turns / steps / cells 逐层读出来', () => {
    const trajectory = parseTrajectory(示例轨迹())
    expect(trajectory).not.toBeNull()
    expect(trajectory?.preamble.map((cell) => cell.kind)).toEqual(['goal'])
    expect(trajectory?.turns).toHaveLength(1)
    expect(trajectory?.turns[0]?.steps.map((step) => step.cells.length)).toEqual([2, 2])
    expect(trajectory?.turns[0]?.steps[0]?.cells[1]?.ref).toBe('call-1')
  })

  it('顶层形状不认 → null', () => {
    expect(parseTrajectory(null)).toBeNull()
    expect(parseTrajectory('nope')).toBeNull()
    expect(parseTrajectory({})).toBeNull()
    expect(parseTrajectory({ preamble: [], turns: 'nope' })).toBeNull()
    expect(parseTrajectory({ preamble: 'nope', turns: [] })).toBeNull()
  })

  it('任意一格坏 → 整份不认（不静默丢行）', () => {
    const 缺seq = { preamble: [{ kind: 'user', label: '没有 seq' }], turns: [] }
    expect(parseTrajectory(缺seq)).toBeNull()
    const 坏step = { preamble: [], turns: [{ fromSeq: 1, toSeq: 1, cells: [], steps: [{ fromSeq: 1, toSeq: 1 }] }] }
    expect(parseTrajectory(坏step)).toBeNull()
    expect(parseTrajectory({ preamble: [], turns: [{ fromSeq: 1, toSeq: 1, cells: [], steps: 'x' }] })).toBeNull()
  })

  it('可选字段类型不对 = 没给（不编值）', () => {
    const trajectory = parseTrajectory({
      preamble: [{ kind: 'user', fromSeq: 1, toSeq: 1, label: 42, durationMs: 'x', tokens: 'y' }],
      turns: [],
    })
    expect(trajectory?.preamble[0]).toMatchObject({ label: '', durationMs: null, tokens: null, ref: '', ts: '' })
  })
})

describe('flattenTrajectory：拍平顺序与旧纯函数逐行一致', () => {
  it('preamble → 回合 cells → 各 step cells（发生序）', () => {
    const rows = flattenTrajectory(示例轨迹())
    expect(rows.map((row) => row.kind)).toEqual([
      'goal',
      'user',
      'compaction',
      'assistant-text',
      'tool-call',
      'subagent',
      'event',
    ])
    expect(rows.map((row) => row.fromSeq)).toEqual([1, 2, 3, 4, 5, 8, 9])
  })

  it('与 core 的 flatTrajRows 对拍：kind/seq/toSeq/turn/turnStart 五项逐行相等', () => {
    const rows = flattenTrajectory(示例轨迹())
    const core = flatTrajRows(示例轨迹()) as Array<{
      kind: string
      seq: number
      toSeq: number
      turn: number | null
      turnStart: boolean
    }>
    expect(rows.map((row) => [row.kind, row.fromSeq, row.toSeq, row.turn, row.turnStart])).toEqual(
      core.map((row) => [row.kind, row.seq, row.toSeq, row.turn, row.turnStart]),
    )
  })

  it('turnStart 只在每回合第一行（preamble 不标、回合内其余行不标）', () => {
    const rows = flattenTrajectory(示例轨迹())
    expect(rows.filter((row) => row.turnStart).map((row) => row.kind)).toEqual(['user'])
    expect(rows[0]?.turnStart).toBe(false)
  })

  it('step 序号：回合元数据格为 null，step 内格按步递增', () => {
    const rows = flattenTrajectory(示例轨迹())
    expect(rows.map((row) => row.step)).toEqual([null, null, null, 1, 1, 2, 2])
  })

  it('空投影 → 空行（不是「空回合」）', () => {
    expect(flattenTrajectory(空轨迹())).toEqual([])
  })
})

describe('positionText：前置 / Turn / Turn·Step', () => {
  it('三种位置如实写', () => {
    const rows = flattenTrajectory(示例轨迹())
    const byKind = (kind: string): TrajRow => {
      const row = rows.find((item) => item.kind === kind)
      if (row === undefined) throw new Error(`fixture 缺 ${kind}`)
      return row
    }
    expect(positionText(byKind('goal'))).toBe('前置')
    expect(positionText(byKind('user'))).toBe('Turn 1')
    expect(positionText(byKind('tool-call'))).toBe('Turn 1 · Step 1')
    expect(positionText(byKind('subagent'))).toBe('Turn 1 · Step 2')
  })
})

describe('kindBadge：映射取 core 的单一来源，认不出也给徽章', () => {
  it('已知 kind 映射 + 未知 kind 大写兜底（不静默丢行）', () => {
    expect(kindBadge('user')).toEqual({ badge: 'USER', cls: 'kt-user' })
    expect(kindBadge('assistant-text')).toEqual({ badge: 'ASSISTANT', cls: 'kt-assistant' })
    expect(kindBadge('tool-call')).toEqual({ badge: 'TOOL', cls: 'kt-tool' })
    expect(kindBadge('subagent')).toEqual({ badge: 'SUBAGENT', cls: 'kt-sub' })
    expect(kindBadge('workflow')).toEqual({ badge: 'WORKFLOW', cls: 'kt-sub' })
    expect(kindBadge('team')).toEqual({ badge: 'TEAM', cls: 'kt-sub' })
    expect(kindBadge('compaction')).toEqual({ badge: 'COMPACTION', cls: 'kt-sys' })
    expect(kindBadge('event')).toEqual({ badge: 'EVENT', cls: 'kt-sys' })
    expect(kindBadge('mystery-kind')).toEqual({ badge: 'MYSTERY-KIND', cls: 'kt-sys' })
  })
})

describe('行 × 列对齐：每行值的个数、顺序、内容', () => {
  it('基础 6 列（没有逐格 token 就不摆 token 列）', () => {
    const table = buildTable(示例轨迹())
    expect(table.columns).toEqual(TRAJ_COLUMNS)
    expect(table.columns).toHaveLength(6)
    for (const row of table.rows) expect(rowValues(row, table.columns)).toHaveLength(table.columns.length)
  })

  it('逐列内容：徽章 / seq 区间 / 位置 / 子调用 ref / 摘要 / 耗时', () => {
    const table = buildTable(示例轨迹())
    const tool = table.rows.find((row) => row.kind === 'tool-call')
    if (tool === undefined) throw new Error('fixture 缺 tool-call')
    expect(rowValues(tool, table.columns)).toEqual([
      'TOOL',
      '5→6',
      'Turn 1 · Step 1',
      'call-1',
      'bash: tail -n 50 server.log',
      '', // 900ms：core 的 fmtDuration「不足一秒不报」——不把噪声当真话
    ])
    const assistant = table.rows.find((row) => row.kind === 'assistant-text')
    if (assistant === undefined) throw new Error('fixture 缺 assistant-text')
    expect(rowValues(assistant, table.columns)[5]).toBe('1秒')
  })

  it('没有摘录的格不画空文本：按 seq 兜底（旧页同款），不是编内容', () => {
    const table = buildTable(示例轨迹())
    const event = table.rows.find((row) => row.kind === 'event')
    if (event === undefined) throw new Error('fixture 缺 event')
    expect(rowValues(event, table.columns)[4]).toBe('(seq 9)')
  })

  it('有逐格 token 才追加 token 列；`compactTokens` 同一口径', () => {
    const 带token = 示例轨迹()
    const 子代理格 = 带token.turns[0]?.steps[1]?.cells[0]
    if (子代理格 === undefined) throw new Error('fixture 缺子代理格')
    子代理格.tokens = 1180
    const table = buildTable(带token)
    expect(table.columns.map((column) => column.id)).toEqual(['kind', 'seq', 'pos', 'ref', 'label', 'duration', 'tokens'])
    const 子代理行 = table.rows.find((row) => row.kind === 'subagent')
    if (子代理行 === undefined) throw new Error('fixture 缺 subagent')
    expect(rowValues(子代理行, table.columns)[6]).toBe('1.2K')
    // 没有 token 的行留空（不拿量到的 0 冒充缺数据）
    const user = table.rows.find((row) => row.kind === 'user')
    if (user === undefined) throw new Error('fixture 缺 user')
    expect(rowValues(user, table.columns)[6]).toBe('')
    expect(columnsFor(flattenTrajectory(示例轨迹())).some((column) => column.id === 'tokens')).toBe(false)
  })
})

describe('计数：回合 / 行 / 工具调用（与旧 trajCounts 同口径）', () => {
  it('工具栏计数', () => {
    const table = buildTable(示例轨迹())
    expect(table.counts).toEqual({ turns: 1, rows: 7, calls: 1 })
    expect(countsText(table.counts)).toBe('1 回合 · 7 行 · 1 次工具调用')
  })

  it('与 core 的 trajCounts 对拍', () => {
    const rows = flattenTrajectory(示例轨迹())
    const core = trajCounts(rows) as { turns: number; calls: number; rows: number }
    expect(countsOf(rows)).toEqual({ turns: core.turns, rows: core.rows, calls: core.calls })
  })

  it('空轨迹计数全 0（不是「1 回合」）', () => {
    expect(buildTable(空轨迹()).counts).toEqual({ turns: 0, rows: 0, calls: 0 })
  })
})
