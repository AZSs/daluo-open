/**
 * 轨迹页的**纯逻辑层**：`GET /trajectory` 回执 → 平铺的表行（无 DOM、无时钟、无 IO）。
 *
 * 真相链条（`spec/trajectory.md` 决策 2）：事件日志 →（服务端重算）`Trajectory` →（本文件）表行。
 * 本文件**不新增真相**：不复制事件正文，只把投影里已有的指针（seq / ref / label / ts / durationMs）
 * 摆到列上；认不出的形状**返回 null**（不猜），缺的字段**留空**（不编）。
 *
 * 拍平口径与旧页 `page.js:833-847` 的 `flatTrajRows` 等价（preamble → 每回合[回合 cells + 各 step cells]，
 * `turnStart` 只标回合第一行）——唯一的增量是**带上 step 序号**（旧页拍平时丢了这层，本页「位置」列要用；
 * 判据里拿旧纯函数对拍，顺序必须逐行一致）。
 *
 * 徽章映射不复制一份：直接复用 `core/traj.ts` 的 `trajKind`/`TRAJ_KIND`（旧页 `page.js:821-828` 同源抽出）。
 */
import { fmtDuration } from '../core/fold.ts'
import { trajKind } from '../core/traj.ts'
import { compactTokens } from '../core/usage.ts'

/** 一格（投影里的最小呈现单位；只带指针与摘录，正文不在其中）。 */
export interface TrajCell {
  kind: string
  fromSeq: number
  toSeq: number
  ref: string
  label: string
  ts: string
  durationMs: number | null
  /** 逐格 token：今天的 `/trajectory` 不带（`core/src/session/trajectory.ts:22-61` 无此字段）——
   *  有才画「token」列，没有就不摆假列（与导轨「没有时间戳就不摆时间投影」同一条纪律）。 */
  tokens: number | null
}

export interface TrajStep {
  fromSeq: number
  toSeq: number
  cells: TrajCell[]
}

export interface TrajTurn {
  fromSeq: number
  toSeq: number
  cells: TrajCell[]
  steps: TrajStep[]
}

export interface Trajectory {
  preamble: TrajCell[]
  turns: TrajTurn[]
}

/** 表的一行 = 一格（preamble 或某个 turn 的 cells / steps.cells）。 */
export interface TrajRow {
  kind: string
  badge: string
  cls: string
  label: string
  fromSeq: number
  toSeq: number
  ref: string
  /** 1 起的回合号；preamble 为 null。 */
  turn: number | null
  /** 1 起的步号；回合元数据格（不是某个 step 的）与 preamble 为 null。 */
  step: number | null
  /** 回合第一行（两处用：`data-turn-start` 的 2px 分隔线与左上角 Turn 标签）。 */
  turnStart: boolean
  ts: string
  durationMs: number | null
  tokens: number | null
}

export interface TrajColumn {
  id: 'kind' | 'seq' | 'pos' | 'ref' | 'label' | 'duration' | 'tokens'
  label: string
}

/** 基础列（token 列只在投影真带逐格 token 时才追加——见 `columnsFor`）。 */
export const TRAJ_COLUMNS: readonly TrajColumn[] = [
  { id: 'kind', label: '种类' },
  { id: 'seq', label: 'seq' },
  { id: 'pos', label: '位置' },
  { id: 'ref', label: '子调用' },
  { id: 'label', label: '摘要' },
  { id: 'duration', label: '耗时' },
]

export interface TrajTable {
  rows: TrajRow[]
  columns: readonly TrajColumn[]
  counts: { turns: number; rows: number; calls: number }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function seqOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

/** 投影里某格的可选标量：类型不对就当作「没给」（`null`），不编值。 */
function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseCell(raw: unknown): TrajCell | null {
  const record = asRecord(raw)
  if (record === null) return null
  const fromSeq = seqOf(record.fromSeq)
  const toSeq = seqOf(record.toSeq)
  const kind = textOf(record.kind)
  if (kind === '' || fromSeq === null || toSeq === null || toSeq < fromSeq) return null
  return {
    kind,
    fromSeq,
    toSeq,
    ref: textOf(record.ref),
    label: textOf(record.label),
    ts: textOf(record.ts),
    durationMs: optionalNumber(record.durationMs),
    tokens: optionalNumber(record.tokens),
  }
}

/** 一格坏 ⇒ 整份回执不认（不静默丢行：丢了行等于悄悄改写了轨迹）。 */
function parseCells(raw: unknown): TrajCell[] | null {
  if (!Array.isArray(raw)) return null
  const cells: TrajCell[] = []
  for (const item of raw) {
    const cell = parseCell(item)
    if (cell === null) return null
    cells.push(cell)
  }
  return cells
}

function parseStep(raw: unknown): TrajStep | null {
  const record = asRecord(raw)
  if (record === null) return null
  const fromSeq = seqOf(record.fromSeq)
  const toSeq = seqOf(record.toSeq)
  const cells = parseCells(record.cells)
  if (fromSeq === null || toSeq === null || cells === null) return null
  return { fromSeq, toSeq, cells }
}

function parseTurn(raw: unknown): TrajTurn | null {
  const record = asRecord(raw)
  if (record === null) return null
  const fromSeq = seqOf(record.fromSeq)
  const toSeq = seqOf(record.toSeq)
  const cells = parseCells(record.cells)
  const rawSteps = record.steps === undefined ? [] : record.steps
  if (fromSeq === null || toSeq === null || cells === null || !Array.isArray(rawSteps)) return null
  const steps: TrajStep[] = []
  for (const item of rawSteps) {
    const step = parseStep(item)
    if (step === null) return null
    steps.push(step)
  }
  return { fromSeq, toSeq, cells, steps }
}

/**
 * `GET /trajectory` 回执 → 投影。形状不认就 `null`（调用方如实报「回执形状不认」，不拿空表冒充空会话）。
 * 服务端回包 = `buildTrajectory(...)`（`packages/server/src/server.ts:1511-1548`），恒有 `preamble`/`turns`。
 */
export function parseTrajectory(raw: unknown): Trajectory | null {
  const record = asRecord(raw)
  if (record === null) return null
  const preamble = parseCells(record.preamble)
  if (preamble === null || !Array.isArray(record.turns)) return null
  const turns: TrajTurn[] = []
  for (const item of record.turns) {
    const turn = parseTurn(item)
    if (turn === null) return null
    turns.push(turn)
  }
  return { preamble, turns }
}

/** kind → [徽章文字, 样式档]。**唯一来源**：`core/traj.ts` 的 `trajKind`（认不出也给徽章，不静默丢行）。 */
export function kindBadge(kind: string): { badge: string; cls: string } {
  const pair = trajKind(kind) as [string, string]
  return { badge: pair[0], cls: pair[1] }
}

function rowOf(cell: TrajCell, turn: number | null, step: number | null, turnStart: boolean): TrajRow {
  const { badge, cls } = kindBadge(cell.kind)
  return {
    kind: cell.kind,
    badge,
    cls,
    label: cell.label,
    fromSeq: cell.fromSeq,
    toSeq: cell.toSeq,
    ref: cell.ref,
    turn,
    step,
    turnStart,
    ts: cell.ts,
    durationMs: cell.durationMs,
    tokens: cell.tokens,
  }
}

/** 投影 → 表行（顺序即发生序；`turnStart` 只标每回合第一行）。 */
export function flattenTrajectory(trajectory: Trajectory): TrajRow[] {
  const rows: TrajRow[] = []
  for (const cell of trajectory.preamble) rows.push(rowOf(cell, null, null, false))
  trajectory.turns.forEach((turn, turnIndex) => {
    const turnNo = turnIndex + 1
    let first = true
    for (const cell of turn.cells) {
      rows.push(rowOf(cell, turnNo, null, first))
      first = false
    }
    turn.steps.forEach((step, stepIndex) => {
      for (const cell of step.cells) {
        rows.push(rowOf(cell, turnNo, stepIndex + 1, first))
        first = false
      }
    })
  })
  return rows
}

/** 位置列：preamble 是「前置」，回合元数据格是「Turn N」，步内格带步号。 */
export function positionText(row: TrajRow): string {
  if (row.turn === null) return '前置'
  return row.step === null ? `Turn ${row.turn}` : `Turn ${row.turn} · Step ${row.step}`
}

/** 一行实际画出来的单元格文字（顺序 = `columns`，第一列是 kind 徽章的文字）。 */
export function rowValues(row: TrajRow, columns: readonly TrajColumn[]): string[] {
  return columns.map((column) => {
    switch (column.id) {
      case 'kind':
        return row.badge
      case 'seq':
        return row.toSeq === row.fromSeq ? String(row.fromSeq) : `${row.fromSeq}→${row.toSeq}`
      case 'pos':
        return positionText(row)
      case 'ref':
        return row.ref
      case 'label':
        return row.label === '' ? `(seq ${row.fromSeq}${row.toSeq === row.fromSeq ? '' : `→${row.toSeq}`})` : row.label
      case 'duration':
        // 与对话流的时间投影同一份实现（`core/fold.ts` 的 fmtDuration）：不足 1 秒不报，不把噪声当真话。
        return row.durationMs === null ? '' : fmtDuration(row.durationMs)
      case 'tokens':
        return row.tokens === null ? '' : compactTokens(row.tokens)
    }
  })
}

/** 有逐格 token 才追加「token」列（今天没有 ⇒ 6 列；不摆假列）。 */
export function columnsFor(rows: readonly TrajRow[]): readonly TrajColumn[] {
  return rows.some((row) => row.tokens !== null) ? [...TRAJ_COLUMNS, { id: 'tokens', label: 'token' }] : TRAJ_COLUMNS
}

/** 行数 / 回合数 / 工具调用数（旧 `trajCounts` 同口径，工具栏那行字用）。 */
export function countsOf(rows: readonly TrajRow[]): { turns: number; rows: number; calls: number } {
  let turns = 0
  let calls = 0
  for (const row of rows) {
    if (row.turnStart) turns += 1
    if (row.kind === 'tool-call') calls += 1
  }
  return { turns, rows: rows.length, calls }
}

/** 投影 + 行 → 可渲染的表（`TrajectoryView` 与判据共用这一个入口）。 */
export function buildTable(trajectory: Trajectory): TrajTable {
  const rows = flattenTrajectory(trajectory)
  return { rows, columns: columnsFor(rows), counts: countsOf(rows) }
}

/** 工具栏那行计数（旧 `trajCounts` 的呈现串）。 */
export function countsText(counts: { turns: number; rows: number; calls: number }): string {
  return `${counts.turns} 回合 · ${counts.rows} 行 · ${counts.calls} 次工具调用`
}
