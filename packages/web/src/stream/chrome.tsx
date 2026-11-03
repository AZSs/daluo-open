/**
 * 对话流外围的三块 chrome：**回合导航条** / **回到底部** / **任务清单 dock** / **会话统计行**。
 *
 * 旧页面里这些是独立 DOM 区域（`html.ts` 的 `#rail` / `#tobottom` / `#tododock` / `#stats`），
 * 由 `buildRail` / `renderTodoDock` / `renderStats` 在客户端命令式更新。React 版拆成独立组件：
 *   · 纯逻辑仍走 core：`activeTurnIndex` / `shouldShowToBottom`（rail）、`todoProgress`（todo）、
 *     `statPills`（stats）——本文件不重算口径；
 *   · 滚动/点击这类**必须有 DOM 才成立**的接缝在 `useEffect` 里（静态渲染不跑 effect，判据只看结构）。
 *
 * App 接线：把 `TurnRail` / `JumpToBottom` 放进 `.streamwrap`（与 `#stream` 同级，CSS 的绝对定位
 * 就是按这个包含块写的）；`TodoDock` 放 composer 之上；`SessionStats` 放 composer 之下。
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import '../dsh-ui/styles/stats-pills.css'
import { activeTurnIndex, shouldShowToBottom } from '../core/rail.ts'
import { statPills } from '../core/stats.ts'
import { todoProgress } from '../core/todo.ts'
import type { Ev } from '../lib/types.ts'
import { buildStreamModel, latestTodos, sessionStats, turnAnchors } from './stream-model.ts'

/**
 * 会话内**滚动容器**。
 *
 * 第十三批把「滚动器」与「845px 居中列」拆开（对齐 dsh 的 `.scrollBody` / `.column`）：
 * 滚动器现在是 `.scrollbody[data-conversation-scroll]`，`#stream` 只是列容器。读数必须取
 * 真滚动器（否则 `scrollTop` 恒 0、回合导航条永远点亮第一格）。旧 DOM（没有新属性的测试夹具）
 * 回退到 `#stream`，静态渲染不跑 effect，不影响判据。
 */
const STREAM_ID = 'stream'

function streamEl(): HTMLElement | null {
  const scroller = document.querySelector('[data-conversation-scroll]')
  if (scroller instanceof HTMLElement) return scroller
  const fallback = document.getElementById(STREAM_ID)
  return fallback instanceof HTMLElement ? fallback : null
}

/** 滚动容器里某条事件的节点（`data-seq` 由各消息/过程行带上）。 */
function seqNode(stream: HTMLElement, seq: number): HTMLElement | null {
  const node = stream.querySelector(`[data-seq="${seq}"]`)
  return node instanceof HTMLElement ? node : null
}

export interface TurnRailProps {
  events: readonly Ev[]
  /** 点到某一格时通知外层（外层可把 seq 传给 `Stream.focusSeq`，让"刚跳那一轮"不折）。 */
  onJumpSeq?: (seq: number) => void
}

/**
 * 回合导航条（`spec/web-ui.md` 决策 15）：一格一轮**真实用户消息**；滚到哪就点亮哪格。
 * 刻度数与文案从事件模型派生（不再从 DOM 反解——旧页 `previewOf` 读 `textContent` 会把时间戳卷进来）。
 */
export function TurnRail({ events, onJumpSeq }: TurnRailProps): ReactNode {
  const anchors = useMemo(() => turnAnchors(buildStreamModel(events)), [events])
  const [active, setActive] = useState(anchors.length > 0 ? 0 : -1)

  /**
   * 滚动读数 → 点亮哪一格。
   *
   * **必须走 rAF、且同值短路**（2026-11-02 真浏览器验收抓到的 React #185）：
   * `/events` 重放一条长会话时会连续 `store.set`，每次 set 都让本组件重渲；effect 里**同步**
   * `setActive` 会在同一个 flush 里再触发一次渲染，重放风暴下被 React 记成嵌套更新超限
   * （`Maximum update depth exceeded`，minified #185）。rAF 把读数推到下一帧，短路保证
   * 「读数没变就不 setState」。这是浏览器才暴露的缺陷：`renderToStaticMarkup` 不跑 effect，
   * 判据永远看不到它，所以修复证据只能来自验收脚本。
   */
  useEffect(() => {
    const stream = streamEl()
    if (stream === null) return
    let raf = 0
    const measure = (): void => {
      const rect = stream.getBoundingClientRect()
      const tops: number[] = []
      for (const anchor of anchors) {
        const node = seqNode(stream, anchor.seq)
        if (node === null) continue
        tops.push(node.getBoundingClientRect().top - rect.top + stream.scrollTop)
      }
      const next = activeTurnIndex(tops, stream.scrollTop) as number
      setActive((prev) => (prev === next ? prev : next))
    }
    const update = (): void => {
      if (raf !== 0) return
      raf = requestAnimationFrame(() => {
        raf = 0
        measure()
      })
    }
    update()
    stream.addEventListener('scroll', update, { passive: true })
    return () => {
      if (raf !== 0) cancelAnimationFrame(raf)
      stream.removeEventListener('scroll', update)
    }
  }, [anchors])

  const jump = (seq: number): void => {
    onJumpSeq?.(seq)
    const stream = streamEl()
    if (stream === null) return
    const node = seqNode(stream, seq)
    if (node === null) return
    // 用节点自身滚动而不是按 tops 差算：目标可能是折叠组里的一条，位置以浏览器为准。
    node.scrollIntoView({ block: 'center' })
    node.classList.add('flash')
  }

  return (
    <div className="rail" role="navigation" aria-label="回合导航" hidden={anchors.length === 0}>
      {anchors.map((anchor, index) => (
        <button
          className="railmark"
          type="button"
          key={anchor.seq}
          title={anchor.label}
          aria-label={`跳到第 ${index + 1} 轮：${anchor.label}`}
          aria-current={index === active ? 'true' : 'false'}
          onClick={() => jump(anchor.seq)}
        />
      ))}
    </div>
  )
}

/**
 * 「回到最新」浮标：**没得滚**或**已经在底部**都不出现（`shouldShowToBottom` 是 core 的口径）。
 *
 * 为什么 atBottom 的三行判断不 import `core/tool.ts` 的同名函数：那三个（`atBottom`/`scroll`/`add`）
 * 绑定的是旧页全局 `$`/`stream()`，在新页面调用会直接抛；rail 的**纯判定**仍走 core。
 */
export function JumpToBottom(): ReactNode {
  const [show, setShow] = useState(false)

  useEffect(() => {
    const stream = streamEl()
    if (stream === null) return
    // 同 TurnRail：滚动读数走 rAF + 同值短路（effect 里同步 setState 会被事件重放放大成嵌套更新）
    let raf = 0
    const measure = (): void => {
      const atBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 60
      const hasOverflow = stream.scrollHeight - stream.clientHeight > 4
      const next = shouldShowToBottom(atBottom, hasOverflow) === true
      setShow((prev) => (prev === next ? prev : next))
    }
    const update = (): void => {
      if (raf !== 0) return
      raf = requestAnimationFrame(() => {
        raf = 0
        measure()
      })
    }
    update()
    stream.addEventListener('scroll', update, { passive: true })
    return () => {
      if (raf !== 0) cancelAnimationFrame(raf)
      stream.removeEventListener('scroll', update)
    }
  }, [])

  const toBottom = (): void => {
    const stream = streamEl()
    if (stream !== null) stream.scrollTop = stream.scrollHeight
  }

  return (
    <button className="tobottom" type="button" hidden={!show} onClick={toBottom}>
      回到最新 ↓
    </button>
  )
}

const STATUS_GLYPH: Readonly<Record<string, string>> = {
  completed: '✓',
  in_progress: '◐',
  pending: '○',
}

function glyph(status: string): string {
  return STATUS_GLYPH[status] ?? '○'
}

/**
 * 任务清单 dock（dsh TodoPanel 形态）：最新整表 → composer 上方一张卡；**空清单不画**、
 * 列表缺省收起（"知道有几件事、正在做哪件"就够了）。进度计数走 `core/todo.ts`。
 */
export function TodoDock({
  events,
  defaultOpen = false,
}: {
  events: readonly Ev[]
  defaultOpen?: boolean
}): ReactNode {
  const todos = useMemo(() => latestTodos(events), [events])
  const [open, setOpen] = useState(defaultOpen)
  if (todos.length === 0) return null
  return (
    <div className="tododock" aria-label="任务">
      <div className="tdbody">
        <button className="tdhead" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="tdlead" aria-hidden="true">
            ☑
          </span>
          <span className="tdtitle">任务</span>
          <span className="tdprogress">{String(todoProgress(todos))}</span>
          <span className="tdchev" aria-hidden="true">
            {open ? '▴' : '▾'}
          </span>
        </button>
        {open ? (
          <ul className="tdlist">
            {todos.map((todo, index) => (
              <li className="tditem" data-status={todo.status} key={todo.id === '' ? index : todo.id}>
                <span className="tdglyph" aria-hidden="true">
                  {glyph(todo.status)}
                </span>
                <span className="tdcontent">{todo.content}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}

/**
 * 会话统计行（对齐 dsh StatsPills 的两枚）：轮/步 + token/缓存命中。
 * 口径唯一在 `core/stats.ts` 的 `statPills`；本组件只把事件折成它的入参（旧页 `stats` 累加同款）。
 */
/**
 * 输入区下方的统计 dock（dsh `ui-chat/src/client/chat/StatsPills.tsx` 的静态形态）：
 * 每个统计项一个 `data-composer-stat` 条目（`activity` / `usage`），条目内是
 * `anchor > pill > label` 三层；视觉全在 vendored `styles/stats-pills.css`（12px/20 行、
 * `padding:1px 8px`、8 圆角、label-tertiary）。dsh 的 pill 可点开明细弹窗（`stat-dialog`），
 * 大罗没有那份对话数据 ⇒ 只画静态读数，不做假弹窗（边界见 spec/web-ui.md）。
 */
export function SessionStats({ events }: { events: readonly Ev[] }): ReactNode {
  const pills = useMemo(() => statPills(sessionStats(events)) as string[], [events])
  return (
    <div className="dsh-stat-dock" hidden={pills.length === 0}>
      {pills.map((text, index) => (
        <span className="dsh-stat-anchor" data-composer-stat={index === 0 ? 'activity' : 'usage'} key={index}>
          <span className="dsh-stat-pill">
            <span className="dsh-stat-label">{text}</span>
          </span>
        </span>
      ))}
    </div>
  )
}
