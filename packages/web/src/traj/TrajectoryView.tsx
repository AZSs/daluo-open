/**
 * 轨迹页签的 React 视图（`spec/trajectory.md` + `spec/web-ui.md` 决策 27/53 的呈现层迁移）。
 *
 * 数据只有一条路：`GET /trajectory`（服务端重算的可丢弃投影）→ `parseTrajectory` → 平表。
 * 本文件**不读事件日志、不做派生、不缓存**——页面只画，投影随时可重算（决策 2）。
 *
 * DOM/class 沿用旧页（`packages/web/src/styles/page.css:816-895` 的 `.traj*`/`.kt-*`）：
 *   `.trajpane > .trajtool(.trajstat)` + `.trajscroll > table.trajtable`；
 *   每行 `.trajrow`（回合首行带 `data-turn-start="true"`）、首格 `.trajlab`（`.turntag` + `.kindtag <kt-*>`）、
 *   其余格 `.trajtext`（工具行摘要用 `.mono`）。
 *
 * 三个导出，接线方式见报告：
 *   · `TrajectoryView({ session })` —— 取数 + 状态机 + 渲染，Lead 在会话视图区换上它；
 *   · `TrajectoryPane({ state })` —— 纯呈现（判据直接喂状态，不触网）；
 *   · `TrajectoryTabs({ mode, onMode })` —— 旧页 `#tab-chat/#tab-traj` 的切换条（Lead 放进会话头）。
 */
import { useEffect, useState, type ReactNode } from 'react'

import { rowValues, type TrajColumn, type TrajRow, type TrajTable } from './model.ts'
import { initialState, loadTrajectoryState, stateLabel, stateMessage, trajApi, type TrajectoryState } from './load.ts'

export type TrajViewMode = 'events' | 'trajectory'

export interface TrajectoryViewProps {
  /** 当前会话（与 `State.session` 同形）；null = 没选会话，视图如实说而**不求数**。 */
  session: { root: string; name: string } | null
}

/** 取数壳：会话变了就重新问服务端；关掉/切走时丢弃在途结果（不写回旧会话）。 */
export function TrajectoryView({ session }: TrajectoryViewProps): ReactNode {
  const name = session?.name ?? ''
  const root = session?.root ?? ''
  const [state, setState] = useState<TrajectoryState>(() => initialState(session))

  useEffect(() => {
    if (name === '') {
      setState({ kind: 'no-session' })
      return
    }
    let alive = true
    setState({ kind: 'loading', session: name })
    void loadTrajectoryState(trajApi, name).then((next) => {
      if (alive) setState(next)
    })
    return () => {
      alive = false
    }
  }, [root, name])

  return <TrajectoryPane state={state} />
}

/** 纯呈现：只读状态，不取数（`renderToStaticMarkup` 判据的入口）。 */
export function TrajectoryPane({ state }: { state: TrajectoryState }): ReactNode {
  return (
    <div className="trajpane" id="trajpane">
      <div className="trajtool">
        <span className="trajstat" id="traj-stat">
          {stateLabel(state)}
        </span>
      </div>
      {state.kind === 'ready' ? (
        <div className="trajscroll">
          <TrajTableElement table={state.table} />
        </div>
      ) : (
        <div className="trajscroll">
          <p className="fnote" id="traj-state" data-state={state.kind}>
            {stateMessage(state) ?? ''}
          </p>
        </div>
      )}
    </div>
  )
}

/** 列宽：首列与 `.trajtable .trajlab` 的 122px 一致；摘要自动占满；其余按内容给固定宽。 */
const COLUMN_WIDTH: Record<TrajColumn['id'], string> = {
  kind: '122px',
  seq: '72px',
  pos: '132px',
  ref: '130px',
  label: 'auto',
  duration: '76px',
  tokens: '72px',
}

function TrajTableElement({ table }: { table: TrajTable }): ReactNode {
  return (
    <table className="trajtable" id="traj-table">
      <colgroup>
        {table.columns.map((column) => (
          <col key={column.id} style={{ width: COLUMN_WIDTH[column.id] }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {table.columns.map((column) => (
            <th key={column.id} scope="col">
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, index) => (
          <TrajRowElement key={`${row.fromSeq}:${row.kind}:${index}`} row={row} columns={table.columns} />
        ))}
      </tbody>
    </table>
  )
}

function TrajRowElement({ row, columns }: { row: TrajRow; columns: readonly TrajColumn[] }): ReactNode {
  const values = rowValues(row, columns)
  const mono = row.kind === 'tool-call'
  return (
    <tr className="trajrow" data-turn-start={row.turnStart ? 'true' : undefined} data-kind={row.kind}>
      {columns.map((column, index) => {
        const value = values[index] ?? ''
        // 首列是旧页的 `.trajlab`（Turn 标签 + kind 徽章）；其余是单行截断的文字格。
        if (index === 0) {
          return (
            <td key={column.id} className="trajlab">
              {row.turnStart && row.turn !== null ? <span className="turntag">Turn {row.turn}</span> : null}
              <span className={`kindtag ${row.cls}`}>{row.badge}</span>
            </td>
          )
        }
        const className = column.id === 'label' && mono ? 'trajtext mono' : 'trajtext'
        return (
          <td key={column.id} className={className} title={value}>
            {value}
          </td>
        )
      })}
    </tr>
  )
}

/**
 * 视图切换条（旧页 `html.ts:80-83` 的 `#tab-chat/#tab-traj`；判据只钉 `aria-selected` 这一个语义）。
 * Lead 放进会话头（`SessionHead` 的 `.tabs` 位置或 App 头部）；本组件不改 App、不持有视图状态。
 */
export function TrajectoryTabs({ mode, onMode }: { mode: TrajViewMode; onMode: (mode: TrajViewMode) => void }): ReactNode {
  return (
    <div className="tabs" role="tablist" aria-label="会话视图">
      <button
        className="tab"
        id="tab-chat"
        type="button"
        role="tab"
        aria-selected={mode === 'events'}
        onClick={() => onMode('events')}
      >
        对话
      </button>
      <button
        className="tab"
        id="tab-traj"
        type="button"
        role="tab"
        aria-selected={mode === 'trajectory'}
        onClick={() => onMode('trajectory')}
      >
        轨迹
      </button>
    </div>
  )
}

