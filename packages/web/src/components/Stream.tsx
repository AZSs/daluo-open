/**
 * 会话流（`spec/web-frontend.md` 第 4 步 / `spec/web-ui.md` 决策 5/6/9/15）。
 *
 * 与旧页面的差别只有渲染层：**同一份事件形状**、同一组纯函数（`core/tool.ts` 的
 * `outputText`/`isErrOutput`、`core/present.ts` 的标题规则、`core/fold.ts` 的折/摘要、
 * `core/think.ts` 的思维链摘要、`core/stats.ts` / `core/usage.ts` 的用量读数、`core/md.ts` 的 Markdown）。
 *
 * 这一版的完整能力：
 *   · **事件映射表**（`src/stream/event-render.ts`）：每种 `/events` 事件显式表态（画 / 不画 + 理由），
 *     未知类型只给通用提示、**不露原始 type**；
 *   · **回合折叠**：工具卡 ≥2 且无失败才折；当前回合（正在跑的那条）永不折；摘要行 = 工具数/消息数/用时；
 *   · **思维链**：reasoning 分片先于正文，默认收起、摘要取尾部，折回合时跟着一起收；
 *   · **工具卡**：头部折叠、失败默认展开、exitSemantics 标签、diff/ANSI/终端输出走 core 的渲染口径；
 *   · **系统行 / 元数据行 / 斜杠命令**：`[system ` 用户消息、context/injected、session/* 等按映射表处理；
 *   · **回合导航条 / 回到底部 / 任务清单 / 统计行**：作为独立组件导出（DOM 区域在旧页是 `#rail`、
 *     `#tobottom`、`#tododock`、`#stats`，App 接线见下）。
 *
 * App 接线（组件签名）：
 *   `<Stream events pendingUser running session processDisplay? focusSeq? />`（本文件）
 *   `<TurnRail events onJumpSeq? />`、`<JumpToBottom />` 放 `.streamwrap` 内、`#stream` 之后
 *   `<TodoDock events />` 放 composer 之上；`<SessionStats events />` 放 composer 之下
 */
import { useMemo, type ReactNode } from 'react'

import { brandMarkSvg } from '../brand.ts'
import type { Ev } from '../lib/types.ts'
import { LiveStream } from '../live/LiveStream.tsx'
import { buildStreamModel, foldOfTurn } from '../stream/stream-model.ts'
import { TurnView } from '../stream/turn-view.tsx'

export { JumpToBottom, SessionStats, TodoDock, TurnRail } from '../stream/chrome.tsx'
export type { TurnRailProps } from '../stream/chrome.tsx'

export interface StreamProps {
  /** `/events` 的镜像（store 已按 seq 去重 + 有序；这里不再排序）。 */
  events: readonly Ev[]
  /** 乐观待发气泡（用户消息回声还没落成正式事件时的那一条）。 */
  pendingUser: string | null
  /** 当前会话在不在跑（当前回合因此不折叠——旧页只在下一轮开始时 seal 上一轮）。 */
  running: boolean
  /** 当前会话名（只用于空态文案：有没有选中会话）。 */
  session: string | null
  /** 界面偏好 `processDisplay`：`fold`（默认，过程折起来）/ `expand`（全摊开）。 */
  processDisplay?: 'fold' | 'expand'
  /** 最近一次跳转命中的 seq（旧页 `lastJumpSeq`）：那一回合不折，避免"刚跳过去就被折起来"。 */
  focusSeq?: number | null
  /** 空态 hero 的工作区 chip 标签（旧页 `showHero` 的 `wsChip`，`page.js:5108-5111`）；缺省不画。 */
  workspaceName?: string | null
  /** 点 hero 的工作区 chip：旧页 `toggleWorkspaceMenu()` 的等价入口（由 App 转给侧栏工作区行）。 */
  onOpenWorkspace?: () => void
}

/**
 * 事件流 → 回合。**不包一层 `.stream` div**：旧页 `#stream` 的直接孩子才是消息/工具组
 * （CSS 的 `#stream > :first-child{margin-top:auto}` 与 flex gap 都按这个层级写），App 已把本组件
 * 放在 `#stream` 里，包一层会把间距与首条贴底的规则全打掉。
 */
export function Stream({
  events,
  pendingUser,
  running,
  session,
  processDisplay = 'fold',
  focusSeq = null,
  workspaceName = null,
  onOpenWorkspace,
}: StreamProps): ReactNode {
  const model = useMemo(() => buildStreamModel(events), [events])
  const lastIndex = model.turns.length - 1
  const lastTurn = model.turns[lastIndex]
  // 交棒序号：最新一条 assistant 消息的 seq。它一变 ⇒ `/live` 的直播正文立刻收掉
  // （最终消息才是权威那份；旧页在 message/assistant 分支里调 dropLive()，page.js:3141）。
  const lastAssistant = lastTurn === undefined ? undefined : lastTurn.assistants[lastTurn.assistants.length - 1]
  const handoffSeq = lastAssistant === undefined ? null : lastAssistant.event.seq
  return (
    <>
      {model.turns.map((turn, index) => {
        const decision = foldOfTurn(turn, index === lastIndex, { processDisplay, focusSeq })
        // 默认展开口径（dsh：运行中的最后一回合展开，已结束的回合收起；展开档/刚跳过的那轮照旧展开）。
        // 只有「明确要展开」时才传 true；传 undefined 让 TurnView 退回 `!folded` 口径。
        const openByDefault =
          processDisplay === 'expand' ||
          (index === lastIndex && running) ||
          (focusSeq !== null && turn.seqs.includes(focusSeq))
            ? true
            : undefined
        return <TurnView key={turn.key} turn={turn} folded={decision.folded} openByDefault={openByDefault} />
      })}
      {pendingUser !== null ? (
        <div className="msg user pending" key="pending-user">
          <div className="ububble">{pendingUser}</div>
        </div>
      ) : null}
      {/* 直播气泡：自己开 /live（正文/思维链增量 + done 收尾）；最终消息一到就交棒收掉 */}
      <LiveStream session={session} running={running} handoffSeq={handoffSeq} />
      {model.turns.length === 0 && pendingUser === null ? (
        // 空态：旧页是 `.hero`（品牌 48 + 一句话 + 工作区 chip，`page.js:5100-5114`），且给 `#conv`
        // 打 `data-hero="1"` 让 composer 一起垂直居中（`page.js:5103`）。这里先补**品牌标记 + 原有文案**；
        // `data-hero` 与工作区 chip 要动 App.tsx / 工作区选择器（不在本次写域），差异见报告。
        <div className="hero">
          {/* 标题行照 dsh ComposerHero 的节奏：品牌鱼 + 26px/500 短标题**同一行**（dsh 实测
              headline 行高 32、鱼 34×25、标题 26/500），提示语降为下一行 14px 次要色。
              改前是一行 1.05rem 的整句提示（26px 下会拉成一整行），与 dsh 首屏一眼可辨。 */}
          <div className="hero-headline">
            <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: brandMarkSvg(48) }} />
            <h2>大罗</h2>
          </div>
          <p className="hero-hint">
            {session === null
              ? '左栏选一个会话，或在下面直接提问——事件流会实时显示（读、改、跑命令都会出现在这里）。'
              : '这个会话还没有消息；在下面说一句话就开始。'}
          </p>
          {onOpenWorkspace === undefined ? null : (
            <div className="hero-chips">
              {/* 旧页 showHero 的工作区 chip（page.js:5108-5111）：**入口**，点了就用侧栏那颗控件，
                  不在这里另存状态；标签 = 当前工作区目录名 + ▾。 */}
              <button className="chip" title="切换工作区" onClick={onOpenWorkspace}>
                {(workspaceName ?? '工作区') + ' ▾'}
              </button>
            </div>
          )}
        </div>
      ) : null}
    </>
  )
}
