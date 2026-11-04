import { useCallback, useEffect, useMemo, useState } from 'react'

import {
  fetchPage,
  fetchRunning,
  fetchTrajectory,
  type PageData,
  type TrajectoryCellData,
  type TrajectoryData,
  type TrajectoryStepData,
  type TrajectoryTurnData,
} from '../api.ts'
import {
  导轨,
  导轨模式表,
  类型图标,
  类型名,
  格式化用量,
  总览,
  筛选格,
  筛选前导,
  时长文本,
  合计用量,
  轨迹窗口,
  type 导轨格,
  type 导轨模式,
} from '../trajectory.ts'

/** 一次多露 8 轮（轨迹是读侧派生，分页只是呈现上的窗口；再往前点按钮继续）。 */
const 每页轮数 = 8

interface 表项 {
  readonly cell: TrajectoryCellData
  readonly step?: TrajectoryStepData
  /** 导轨数组里的下标（按可见顺序算）。 */
  readonly railIndex: number
}

type 行 =
  /** 首次用户消息之前的格（`preamble`）：单列一节，不造空轮、不并入第 1 轮（用户定稿④）。 */
  | { readonly type: 'preamble'; readonly cells: readonly TrajectoryCellData[]; readonly 时刻: string | undefined; readonly 收起: boolean }
  | { readonly type: 'turn'; readonly 轮号: number; readonly turn: TrajectoryTurnData; readonly 时刻: string | undefined; readonly 步数: number; readonly 格数: number }
  | { readonly type: 'step'; readonly 请求号: number; readonly step: TrajectoryStepData; readonly 格数: number }
  | { readonly type: 'cell'; readonly 项: 表项 }

const 取时刻 = (cells: readonly TrajectoryCellData[]): string | undefined => {
  for (const cell of cells) {
    if (cell.ts !== undefined) return cell.ts
  }
  return undefined
}

const 时刻文本 = (ts: string | undefined): string => {
  if (ts === undefined) return ''
  const date = new Date(ts)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

type 事件 = Record<string, unknown>

const 事件对象 = (value: unknown): 事件 | null =>
  typeof value === 'object' && value !== null ? (value as 事件) : null

/** 从原始事件里找某个工具调用的**入参**（`message/assistant` 的 tool-call 块）。 */
function 工具入参(events: readonly unknown[], ref: string | undefined): unknown {
  if (ref === undefined) return undefined
  for (const raw of events) {
    const event = 事件对象(raw)
    if (event?.type !== 'message/assistant' || !Array.isArray(event.content)) continue
    for (const rawPart of event.content as unknown[]) {
      const part = 事件对象(rawPart)
      if (part?.toolCallId === ref) return part.input
    }
  }
  return undefined
}

/** 从原始事件里找某个工具调用的**结果**（`tool/result`）。 */
function 工具结果(events: readonly unknown[], ref: string | undefined): unknown {
  if (ref === undefined) return undefined
  for (const raw of events) {
    const event = 事件对象(raw)
    if (event?.type === 'tool/result' && event.toolCallId === ref) return event.output
  }
  return undefined
}

const 美化 = (value: unknown): string => {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

const 有值 = (value: unknown): boolean => value !== undefined && !(typeof value === 'string' && value === '')

function 检查器({ session, 项, 累计用量 }: {
  readonly session: string
  readonly 项: 表项
  readonly 累计用量: string
}) {
  const [tab, setTab] = useState('概述')
  const [page, setPage] = useState<PageData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [复制了, set复制了] = useState(false)
  const { cell, step } = 项
  const 是工具 = cell.kind === 'tool-call'

  useEffect(() => {
    let alive = true
    setPage(null)
    setError(null)
    setTab('概述')
    const limit = Math.max(1, cell.toSeq - cell.fromSeq + 1)
    void fetchPage(session, cell.fromSeq, limit)
      .then((data) => { if (alive) setPage(data) })
      .catch((cause: unknown) => { if (alive) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { alive = false }
  }, [session, cell.fromSeq, cell.toSeq])

  const events = page?.events ?? []
  const 入参 = 是工具 ? 工具入参(events, cell.ref) : undefined
  const 结果 = 是工具 ? 工具结果(events, cell.ref) : undefined
  const tabs = ['概述', ...(是工具 ? ['参数', '结果'] : []), '计时', '用量', '原始 JSON']

  const 复制 = (text: string): void => {
    void navigator.clipboard.writeText(text).then(() => {
      set复制了(true)
      window.setTimeout(() => { set复制了(false) }, 1400)
    }).catch(() => { set复制了(false) })
  }

  return (
    <aside className="traj-inspector" aria-label="轨迹记录详情">
      <div className="traj-ins-head">
        <span className="ic" aria-hidden="true">{类型图标(cell.kind)}</span>
        <span className="t">{类型名(cell.kind)}</span>
        <span className="mut">#{cell.fromSeq}{cell.toSeq === cell.fromSeq ? '' : `–${String(cell.toSeq)}`}</span>
      </div>
      <div className="traj-tabs" role="tablist">
        {tabs.map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={tab === item}
            className={tab === item ? 'on' : ''}
            onClick={() => { setTab(item) }}
          >
            {item}
          </button>
        ))}
      </div>
      <div className="traj-ins-body">
        {error === null ? null : <div className="traj-ins-err">正文回查失败：{error}</div>}
        {tab === '概述' ? (
          <dl className="traj-facts">
            <dt>内容</dt><dd>{cell.label ?? '（无摘录）'}</dd>
            <dt>seq</dt><dd className="mono">#{cell.fromSeq}{cell.toSeq === cell.fromSeq ? '' : `–${String(cell.toSeq)}`}</dd>
            <dt>时长</dt><dd>{时长文本(cell.durationMs) ?? '不可用'}</dd>
            <dt>状态</dt><dd>{cell.durationMs === undefined && cell.kind === 'tool-call' ? '未记录结果时长' : '已落盘'}</dd>
            {step?.model === undefined ? null : <><dt>模型</dt><dd className="mono">{step.model}</dd></>}
            {step?.usage === undefined ? null : <><dt>用量</dt><dd>{格式化用量(step.usage)}</dd></>}
          </dl>
        ) : null}
        {tab === '参数' ? (
          有值(入参)
            ? <><div className="traj-sec">&lt;工具入参&gt;</div><pre className="traj-pre">{美化(入参)}</pre><button className="btn" type="button" onClick={() => { 复制(美化(入参)) }}>{复制了 ? '已复制' : '复制参数'}</button></>
            : <div className="traj-ins-empty">这次调用没记到入参</div>
        ) : null}
        {tab === '结果' ? (
          page === null
            ? <div className="traj-ins-empty">读取中…</div>
            : 有值(结果)
              ? <><pre className="traj-pre">{美化(结果)}</pre><button className="btn" type="button" onClick={() => { 复制(美化(结果)) }}>{复制了 ? '已复制' : '复制结果'}</button></>
              : <div className="traj-ins-empty">这次调用没记到结果</div>
        ) : null}
        {tab === '计时' ? (
          <dl className="traj-facts">
            <dt>本格时长</dt><dd>{时长文本(cell.durationMs) ?? '不可用'}</dd>
            <dt>请求耗时</dt><dd>{时长文本(step?.durationMs) ?? '不可用'}</dd>
            <dt>开始时刻</dt><dd className="mono">{时刻文本(cell.ts) || '不可用'}</dd>
            <dt>首 token</dt><dd>不可用（日志不落首 token 时刻，不编）</dd>
          </dl>
        ) : null}
        {tab === '用量' ? (
          <dl className="traj-facts">
            <dt>本次请求</dt><dd>{格式化用量(step?.usage)}</dd>
            <dt>会话累计</dt><dd>{累计用量}</dd>
          </dl>
        ) : null}
        {tab === '原始 JSON' ? (
          page === null
            ? <div className="traj-ins-empty">读取中…</div>
            : <><pre className="traj-pre">{JSON.stringify(events, null, 2)}</pre><button className="btn" type="button" onClick={() => { 复制(JSON.stringify(events, null, 2)) }}>{复制了 ? '已复制' : '复制 JSON'}</button></>
        ) : null}
      </div>
    </aside>
  )
}

/** 轨迹页：账本（轮 → 请求 → 格）+ 四态导轨 + 搜索/折叠 + 检查器。 */
export function TrajectoryPage({ session, title, onBack }: {
  readonly session: string | null
  readonly title: string
  readonly onBack: () => void
}) {
  const [data, setData] = useState<TrajectoryData | null>(null)
  const [loading, setLoading] = useState(session !== null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<导轨模式>('sequence')
  const [query, setQuery] = useState('')
  const [可见轮数, set可见轮数] = useState(每页轮数)
  const [折叠轮, set折叠轮] = useState<ReadonlySet<number>>(new Set())
  const [折叠步, set折叠步] = useState<ReadonlySet<number>>(new Set())
  const [选中, set选中] = useState<表项 | null>(null)
  const [running, setRunning] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    if (session === null) {
      setData(null)
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const next = await fetchTrajectory(session)
      setData(next)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [session])

  useEffect(() => { void load() }, [load])

  // 运行中：轨迹随事件追加，页跟尾部（2s 轮询服务端口径，跑完再补一次投影）。
  useEffect(() => {
    if (session === null) return
    let alive = true
    const 查 = async (): Promise<void> => {
      try {
        const state = await fetchRunning(session)
        if (!alive) return
        setRunning(state.running)
        if (state.running) void load()
      } catch {
        // 查询失败不改状态：下个 tick 再试
      }
    }
    void 查()
    const id = window.setInterval(() => { void 查() }, 2000)
    return () => { alive = false; window.clearInterval(id) }
  }, [session, load])

  const turns = data?.turns ?? []
  const 前导 = data?.preamble ?? []
  // 搜索非空 = 整会话（忽略窗口）：见 `trajectory.ts:轨迹窗口` 的「为什么」。
  const { 视图: 可见, 隐藏轮数 } = useMemo(() => 轨迹窗口(turns, 每页轮数, query), [turns, query])
  const 前导格 = useMemo(() => 筛选前导(前导, query), [前导, query])
  const 概览 = useMemo(() => 总览(turns), [turns])
  /** 轮次键：`0` = 启动前（preamble）那一节；其余 = 各轮的 `fromSeq`。 */
  const 轮键 = useMemo(() => [...(前导.length > 0 ? [0] : []), ...可见.map((turn) => turn.fromSeq)], [前导.length, 可见])

  const 全部收起轮 = 轮键.length > 0 && 轮键.every((key) => 折叠轮.has(key))
  const 全部收起步 = 可见.flatMap((turn) => turn.steps).length > 0 && 可见.flatMap((turn) => turn.steps).every((step) => 折叠步.has(step.fromSeq))

  const 行 = useMemo(() => {
    const 输出: 行[] = []
    let 请求号 = 0
    let railIndex = 0
    // 启动前：只在有格可显示时出现（搜索中没命中就不造空节）。
    if (前导格.length > 0) {
      const 收起 = 折叠轮.has(0)
      输出.push({ type: 'preamble', cells: 前导格, 时刻: 取时刻(前导格), 收起 })
      if (!收起) {
        for (const cell of 前导格) {
          输出.push({ type: 'cell', 项: { cell, railIndex } })
          railIndex += 1
        }
      }
    }
    for (let index = 0; index < 可见.length; index += 1) {
      const turn = 可见[index]
      if (turn === undefined) continue
      const 轮号 = turns.indexOf(turn) + 1
      const 匹配轮 = turn.cells.some((cell) => 筛选格(cell, query))
        || turn.steps.some((step) => step.cells.some((cell) => 筛选格(cell, query)))
      if (!匹配轮 && query.trim() !== '') continue
      输出.push({
        type: 'turn',
        轮号,
        turn,
        时刻: 取时刻([...turn.cells, ...turn.steps.flatMap((step) => step.cells)]),
        步数: turn.steps.length,
        格数: turn.cells.length + turn.steps.reduce((sum, step) => sum + step.cells.length, 0),
      })
      if (折叠轮.has(turn.fromSeq)) continue
      for (const cell of turn.cells) {
        if (!筛选格(cell, query)) continue
        输出.push({ type: 'cell', 项: { cell, railIndex } })
        railIndex += 1
      }
      for (const step of turn.steps) {
        请求号 += 1
        const 命中 = step.cells.filter((cell) => 筛选格(cell, query))
        if (命中.length === 0 && query.trim() !== '') continue
        输出.push({ type: 'step', 请求号, step, 格数: step.cells.length })
        if (折叠步.has(step.fromSeq)) continue
        for (const cell of step.cells) {
          if (!筛选格(cell, query)) continue
          输出.push({ type: 'cell', 项: { cell, step, railIndex } })
          railIndex += 1
        }
      }
    }
    return 输出
  }, [可见, 前导格, turns, query, 折叠轮, 折叠步])

  const 全部格: 导轨格[] = []
  for (const item of 行) if (item.type === 'cell') 全部格.push(item.项.cell)
  const 导轨值 = 导轨(全部格, mode)

  const 切换集合 = (setter: (value: ReadonlySet<number>) => void, current: ReadonlySet<number>, key: number, 全部: readonly number[]): void => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key); else next.add(key)
    setter(next)
    void 全部
  }

  const 轮全展开 = (): void => {
    set折叠轮(全部收起轮 ? new Set() : new Set(轮键))
  }

  const 步全展开 = (): void => {
    const keys = 可见.flatMap((turn) => turn.steps).map((step) => step.fromSeq)
    set折叠步(全部收起步 ? new Set() : new Set(keys))
  }

  const 会话累计 = 格式化用量(合计用量(turns.flatMap((turn) => turn.steps)))

  if (session === null) {
    return (
      <div className="traj-page">
        <div className="traj-top"><button className="back" type="button" onClick={onBack}><span aria-hidden="true">←</span> 返回</button><div className="traj-name">轨迹</div></div>
        <div className="traj-empty">
          <div className="eic">◇</div>
          <div className="et">先选一个会话</div>
          <div className="es">轨迹从会话的事件日志派生；没有会话就没有可看的格。</div>
        </div>
      </div>
    )
  }

  return (
    <div className="traj-page">
      <div className="traj-top">
        <button className="back" type="button" onClick={onBack}><span aria-hidden="true">←</span> 返回</button>
        <div className="traj-name">轨迹 <span className="mut">{title}</span></div>
        <div className="traj-meta">
          {概览.轮数} 轮 · {概览.步数} 步 · {概览.格数 + 前导.length} 格
          {概览.时长Ms === null ? '' : ` · ${时长文本(概览.时长Ms) ?? ''}`}
          {概览.用量 === undefined ? '' : ` · ${格式化用量(概览.用量)}`}
        </div>
        <div className="grow" />
        {running ? <span className="chip live"><span className="pulse" />运行中</span> : null}
        <div className="seg" role="group" aria-label="导轨投影">
          {导轨模式表.map((item) => (
            <button key={item.mode} type="button" className={mode === item.mode ? 'on' : ''} title={item.说明} aria-pressed={mode === item.mode} onClick={() => { setMode(item.mode) }}>
              {item.名}
            </button>
          ))}
        </div>
        <input className="traj-search" type="search" value={query} placeholder="搜索轨迹" aria-label="搜索轨迹" onChange={(event) => { setQuery(event.target.value) }} />
        <button type="button" className={全部收起轮 ? 'traj-fold on' : 'traj-fold'} aria-pressed={全部收起轮} title={全部收起轮 ? '展开所有轮次' : '收起所有轮次'} onClick={轮全展开}>
          {全部收起轮 ? '⊞' : '⊟'} 轮次
        </button>
        <button type="button" className={全部收起步 ? 'traj-fold on' : 'traj-fold'} aria-pressed={全部收起步} title={全部收起步 ? '展开所有请求' : '收起所有请求'} onClick={步全展开}>
          {全部收起步 ? '⊞' : '⊟'} 请求
        </button>
      </div>

      {error !== null ? (
        <div className="conn-banner">
          <span className="warn">⚠</span>
          <span>轨迹载入失败：{error}</span>
          <button className="btn" type="button" onClick={() => { void load() }}>重试</button>
        </div>
      ) : null}

      <div className="traj-body">
        <div className="traj-main">
          {loading && data === null ? (
            <div className="traj-skeleton" aria-label="载入轨迹">
              <div className="sk sk-head" />
              <div className="sk sk-line" />
              <div className="sk sk-line" />
              <div className="sk sk-line short" />
            </div>
          ) : 行.length === 0 ? (
            <div className="traj-empty">
              <div className="eic">◇</div>
              <div className="et">{turns.length === 0 && 前导.length === 0 ? '这个会话还没有轨迹' : '没有匹配的格'}</div>
              <div className="es">{turns.length === 0 && 前导.length === 0 ? '轨迹由事件日志派生：发一句话、跑一次工具之后就会出现。' : '换个关键词，或清空搜索框。'}</div>
            </div>
          ) : (
            <table className="traj-table" aria-label="轨迹账本">
              <colgroup>
                <col className="c-kind" /><col className="c-label" /><col className="c-seq" /><col className="c-dur" /><col className="c-rail" />
              </colgroup>
              <thead>
                <tr><th>类型</th><th>内容</th><th>seq</th><th>时长</th><th>导轨</th></tr>
              </thead>
              <tbody>
                {隐藏轮数 > 0 ? (
                  <tr className="traj-more"><td colSpan={5}>
                    <button type="button" className="btn" onClick={() => { set可见轮数((value) => value + 每页轮数) }}>载入更早的 {Math.min(隐藏轮数, 每页轮数)} 轮（还剩 {隐藏轮数} 轮）</button>
                  </td></tr>
                ) : null}
                {行.map((item, index) => {
                  if (item.type === 'preamble') {
                    return (
                      <tr key="preamble" className="traj-turn-row" onClick={() => { 切换集合(set折叠轮, 折叠轮, 0, []) }}>
                        <td colSpan={5}>
                          <span className="chev">{item.收起 ? '▸' : '▾'}</span>
                          <span className="th">启动前</span>
                          <span className="mut">{item.cells.length} 格 · 首次用户消息之前</span>
                          <span className="time">{时刻文本(item.时刻)}</span>
                        </td>
                      </tr>
                    )
                  }
                  if (item.type === 'turn') {
                    const 收起 = 折叠轮.has(item.turn.fromSeq)
                    return (
                      <tr key={`t-${String(item.turn.fromSeq)}`} className="traj-turn-row" onClick={() => { 切换集合(set折叠轮, 折叠轮, item.turn.fromSeq, []) }}>
                        <td colSpan={5}>
                          <span className="chev">{收起 ? '▸' : '▾'}</span>
                          <span className="th">第 {item.轮号} 轮</span>
                          <span className="mut">{item.步数} 步 · {item.格数} 格</span>
                          <span className="time">{时刻文本(item.时刻)}</span>
                        </td>
                      </tr>
                    )
                  }
                  if (item.type === 'step') {
                    const 收起 = 折叠步.has(item.step.fromSeq)
                    return (
                      <tr key={`s-${String(item.step.fromSeq)}`} className="traj-step-row" onClick={() => { 切换集合(set折叠步, 折叠步, item.step.fromSeq, []) }}>
                        <td colSpan={5}>
                          <span className="chev">{收起 ? '▸' : '▾'}</span>
                          <span className="req">请求 #{item.请求号}</span>
                          {item.step.model === undefined ? null : <span className="mut mono">{item.step.model}</span>}
                          {item.step.usage === undefined ? null : <span className="mut">{格式化用量(item.step.usage)}</span>}
                          {item.step.durationMs === undefined ? null : <span className="mut">{时长文本(item.step.durationMs)}</span>}
                          <span className="mut">{item.格数} 格</span>
                        </td>
                      </tr>
                    )
                  }
                  const { cell, step, railIndex } = item.项
                  const span = 导轨值[railIndex] ?? null
                  const 选中这格 = 选中 !== null && 选中.cell.fromSeq === cell.fromSeq && 选中.cell.kind === cell.kind
                  return (
                    <tr
                      key={`c-${String(cell.fromSeq)}-${cell.kind}-${String(index)}`}
                      className={选中这格 ? 'traj-cell-row sel' : 'traj-cell-row'}
                      tabIndex={0}
                      onClick={() => { set选中({ cell, step, railIndex }) }}
                      onKeyDown={(event) => { if (event.key === 'Enter') set选中({ cell, step, railIndex }) }}
                    >
                      <td className="k"><span className={`ic ${cell.kind === 'tool-call' ? 'tool' : cell.kind === 'assistant-text' ? 'as' : ''}`} aria-hidden="true">{类型图标(cell.kind)}</span>{类型名(cell.kind)}</td>
                      <td className="label" title={cell.label ?? ''}>{cell.label ?? '（无摘录）'}</td>
                      <td className="seq mono">#{cell.fromSeq}{cell.toSeq === cell.fromSeq ? '' : `–${String(cell.toSeq)}`}</td>
                      <td className="dur mono">{时长文本(cell.durationMs) ?? '—'}</td>
                      <td className="rail"><span className="track">{span === null ? null : <i className="bar" style={{ left: `${String(span.left)}%`, width: `${String(span.width)}%` }} />}</span></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        {选中 === null ? null : <检查器 session={session} 项={选中} 累计用量={会话累计} />}
      </div>
    </div>
  )
}
