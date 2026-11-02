import { describe, expect, it } from 'vitest'

import {
  filterTrajRows as filterTrajRowsRaw,
  flatTrajRows,
  trajCounts,
  trajHasTime,
  trajInFocus,
  trajKind,
  trajLane,
  trajRail as trajRailRaw,
  trajTone,
} from '../../src/core/traj.ts'

// 测试侧类型桥：抽出的模块保持原样（mode 无默认值）；旧判据的「泳道」一组只喂 rows（缺省 sequence）。
const filterTrajRows = filterTrajRowsRaw as (rows: unknown[], q: string) => unknown[]
const trajRail = trajRailRaw as (rows: unknown[], mode?: string) => any

/**
 * 轨迹区的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `traj-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 钉三片：①拍平与过滤（顺序即发生序、turnStart 只标首行、过滤大小写不敏感）；
 * ②三泳道导轨（工具=2 / 模型=1 / 其余=0，条位是百分比、留缝）；③序/时长/时间/实际四态投影
 * （dsh `timeline.ts` 的 2×2：`actualDuration` × `compressIdle`）。
 */
const sample = {
  preamble: [{ kind: 'event', fromSeq: 1, toSeq: 1, label: 'session/created' }],
  turns: [
    { fromSeq: 2, toSeq: 9, cells: [{ kind: 'user', fromSeq: 2, toSeq: 2, label: '改一下 README' }],
      steps: [{ fromSeq: 3, toSeq: 9, cells: [
        { kind: 'assistant-text', fromSeq: 3, toSeq: 3, label: '这就去改' },
        { kind: 'tool-call', fromSeq: 4, toSeq: 9, ref: 'c1', label: 'edit {"path":"README.md"}' },
      ] }] },
    { fromSeq: 10, toSeq: 12, cells: [{ kind: 'user', fromSeq: 10, toSeq: 10, label: '再来一次' }], steps: [] },
  ],
}

type 轨行 = {
  kind: string
  badge: string
  cls: string
  label: string
  seq: number
  toSeq: number
  ref: string
  turn: number | null
  turnStart: boolean
  ts?: string
  durationMs?: number | null
}

const row = (kind: string, seq: number, turnStart = false): 轨行 => ({ kind, badge: kind.toUpperCase(), cls: 'kt-sys', label: kind, seq, toSeq: seq, ref: '', turn: 1, turnStart })

describe('轨迹区：拍平与过滤（纯函数）', () => {
  it('★ 拍平与过滤是纯函数：顺序即发生序、turnStart 只标首行、过滤大小写不敏感', () => {
    const rows = flatTrajRows(sample)
    expect(rows.map((r: 轨行) => r.kind)).toEqual(['event', 'user', 'assistant-text', 'tool-call', 'user'])
    expect(rows.map((r: 轨行) => r.turnStart), '每个回合只有第一行标 turnStart').toEqual([false, true, false, false, true])
    expect(rows.map((r: 轨行) => r.seq)).toEqual([1, 2, 3, 4, 10])
    expect(rows[3]!.cls, 'tool-call 走 kt-tool 档').toBe('kt-tool')
    expect(trajCounts(rows)).toEqual({ turns: 2, calls: 1, rows: 5 })
    // 过滤：空词全给；大小写不敏感；kind/badge/ref/seq 都能命中
    expect(filterTrajRows(rows, '')).toHaveLength(5)
    expect(filterTrajRows(rows, 'TOOL')).toHaveLength(1)
    expect(filterTrajRows(rows, 'readme'), '扫的是整行 label：user 行与 tool 行都含 README').toHaveLength(2)
    expect(filterTrajRows(rows, 'c1'), 'ref 也能搜').toHaveLength(1)
    expect(filterTrajRows(rows, 'seq3'), 'seq 也能搜').toHaveLength(1)
    expect(filterTrajRows(rows, '不存在')).toHaveLength(0)
    // 未知 kind 也要有徽章（轨迹不许静默丢行）
    expect(trajKind('future-event')).toEqual(['FUTURE-EVENT', 'kt-sys'])
  })
})

describe('轨迹区续：导轨（三泳道缩略图）', () => {
  it('★ 泳道/色档/条位是纯函数（dsh laneFor：工具=2 / 模型=1 / 其余=0）', () => {
    expect(trajLane(row('tool-call', 1))).toBe(2)
    expect(trajLane(row('subagent', 1))).toBe(2)
    expect(trajLane(row('assistant-text', 1))).toBe(1)
    expect(trajLane(row('user', 1))).toBe(0)
    expect(trajTone(row('assistant-text', 1))).toBe('k3')
    expect(trajTone(row('user', 1))).toBe('k1')
    expect(trajTone(row('tool-call', 1))).toBe('k4')
    expect(trajTone(row('compaction', 1)), '压缩这类算上下文（绿）').toBe('k2')
    expect(trajTone(row('event', 1)), '兜底 event 走灰').toBe('k0')
    const rail = trajRail([row('user', 1, true), row('assistant-text', 3), row('tool-call', 4), row('user', 5, true)])
    expect(rail.lanes).toEqual(['输入', '模型', '工具'])
    expect(rail.bars.map((b: { index: number; lane: number; cls: string }) => [b.index, b.lane, b.cls])).toEqual([[0, 0, 'k1'], [1, 1, 'k3'], [2, 2, 'k4'], [3, 0, 'k1']])
    // 条位是百分比：n=4 ⇒ 步长 25、宽 24（留 1% 缝）
    expect(rail.bars.map((b: { left: number }) => b.left)).toEqual([0, 25, 50, 75])
    expect(rail.bars.every((b: { width: number }) => Math.abs(b.width - 24) < 1e-9)).toBe(true)
    expect(rail.boundaries, '回合边界（除第一行）').toEqual([75])
    expect(trajInFocus(2, null), '不聚焦时全在窗口内').toBe(true)
    expect(trajInFocus(2, 3)).toBe(false)
    expect(trajInFocus(3, 3)).toBe(true)
  })
})

/**
 * 导轨的四种投影（对齐清单第 8 项，spec/web-ui.md 决策 53）。
 *
 * 取源：dsh `ui-trajectory/src/client/timeline.ts` 的 `deriveTrajectoryTimeline` / `deriveTimedTimeline`
 * ——**2×2**：`actualDuration`（条宽按记录时长还是零宽标记）× `compressIdle`（空档压不压缩）：
 *   sequence = 等宽、无空档；time = 真实时间上的**标记**（空档留着）；duration = 时长占比（**空档压缩掉**）；
 *   actual = 真实时间上的**实际时长**（空档留着 + 有宽度）。
 */
describe('导轨投影：序 / 时长 / 时间 / 实际（dsh timeline.ts 的 2×2）', () => {
  it('★ 四态各自的形状（含空档：duration 压、actual/time 留）', () => {
    // 三行：t=0 起 1000ms、随后**空档 3000ms**、t=4000 起 1000ms。最后一行没有时间戳（该被时间轴排除）。
    const row = (i: number, startMs: number | null, durMs: number | null, kind: string): 轨行 => ({
      kind, badge: 'X', cls: 'k1', label: 'l' + i, seq: i + 1, toSeq: i + 1, ref: '', turn: 1, turnStart: i === 0,
      ts: startMs === null ? '' : new Date(Date.UTC(2026, 8, 18, 10, 0, 0) + startMs).toISOString(),
      durationMs: durMs,
    })
    const rows = [row(0, 0, 1000, 'user'), row(1, 4000, 1000, 'tool-call'), row(2, null, null, 'event')]

    // ① 序：等宽、每行一格、**含没有时间戳的那行**（不漏格）
    const seq = trajRail(rows, 'sequence')
    expect(seq.mode).toBe('sequence')
    expect(seq.bars).toHaveLength(3)
    expect(seq.bars.map((b: { width: number }) => Math.round(b.width))).toEqual([32, 32, 32])
    expect(seq.bars.map((b: { left: number }) => Math.round(b.left))).toEqual([0, 33, 67])

    // ② 时间：真实时间轴、**标记**（宽 = 最小宽）。
    // **域只由 span 自己决定**（上游 `end = Math.max(...spans.map(s => s.end))`，而 time 模式下 `end = start`）
    // ⇒ 最后一行落在 100%，**空档体现为"两根条之间的距离"**，尾部空档不进域（我第一版按 5000 算 80%，是错的）。
    const time = trajRail(rows, 'time')
    expect(time.mode).toBe('time')
    expect(time.bars, '没有时间戳的行不进时间轴').toHaveLength(2)
    expect(Math.round(time.bars[1]!.left), '域 = [0, 4000] ⇒ 第二根在末端').toBe(100)
    expect(time.bars[1]!.width, 'time 是标记 ⇒ 最小宽').toBeLessThan(1)

    // ③ 时长：**空档压缩** ⇒ 第二行紧接第一行（2000 总时长里占 1000/2000 = 50%）
    const dur = trajRail(rows, 'duration')
    expect(dur.mode).toBe('duration')
    expect(Math.round(dur.bars[0]!.left)).toBe(0)
    expect(Math.round(dur.bars[0]!.width), '第一行占 1000/2000').toBe(50)
    expect(Math.round(dur.bars[1]!.left), '空档被压缩掉：紧接第一行').toBe(50)
    expect(Math.round(dur.bars[1]!.width)).toBe(50)

    // ④ 实际：真实时间轴 + 按记录时长的宽度 ⇒ 起点同样在 80%，但条**有宽度**（1000/5000 = 20%）
    const act = trajRail(rows, 'actual')
    expect(act.mode).toBe('actual')
    expect(Math.round(act.bars[1]!.left)).toBe(80)
    expect(Math.round(act.bars[1]!.width), 'actual 有宽度').toBe(20)

    // ⑤ 一行时间都没有 ⇒ 时间轴不存在（空条），且 trajHasTime 为假（工具栏据此不摆开关）
    const noTime = [row(0, null, null, 'user')]
    expect(trajHasTime(noTime)).toBe(false)
    expect(trajRail(noTime, 'time').bars).toEqual([])
    expect(trajHasTime(rows)).toBe(true)
  })
})
