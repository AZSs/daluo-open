/**
 * 直播气泡（`/live` 的呈现侧）：**自包含**——自己开 EventSource、自己收帧、自己收尾；
 * 对外只有 `(session, running)` 与一个可选的交棒序号（最终消息的 `seq`）。
 *
 * 与旧页的对应关系（`packages/server/src/ui/page.js`）：
 *   · `openLive` / `closeLive` / `dropLive`（`:2109-2292`）→ `live/controller.ts`；
 *   · 气泡结构（`:2088-2107` 的 `ensureLiveBubble`）：`.msg.assistant.streaming` + `.statusline`
 *     （「正在生成」+ `.statusclock` 秒表）→ 思维链块（`.think.streaming-think`，摘要跟着尾部）→
 *     正文（`.md`，流式期间是**纯文本**）；
 *   · `frame.done` 的丢帧提示（旧页走全局 `note`）→ 气泡里一行 `.meta`（随气泡一起消失）；
 *   · 交棒：最终 `message/assistant` 到达（`handoffSeq` 变化）⇒ `controller.handoff()` 清正文，
 *     最终消息是权威那份，**不叠着画**（旧页 `dropLive()`，`:3141`）。
 *
 * 判据可注入 `createEventSource`/`schedule`/`after`（组件测试用 `initialState` 直接喂状态，
 * 因为 `renderToStaticMarkup` 不跑 effect）。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { shortTail } from '../core/think.ts'
import { LiveController, type LiveAfter, type LiveSchedule, type LiveSourceFactory } from './controller.ts'
import { publishLive, resetLive } from './registry.ts'
import { droppedNotice, emptyLiveState, type LiveState } from './state.ts'

export interface LiveStreamProps {
  /** 会话**文件名**（`/events` 与 `/live` 的同一个键）；null = 没有会话，不连。 */
  session: string | null
  /** 这一轮在不在跑：true 才连 `/live`，false 立刻收连接与气泡。 */
  running: boolean
  /** 最新一条 `message/assistant` 的 seq：变化即交棒（清掉直播正文，避免与最终消息重复）。 */
  handoffSeq?: number | null
  /** 判据注入：不跑 effect 时直接给一份状态画出来。 */
  initialState?: LiveState
  /** 判据注入：假 EventSource。 */
  createEventSource?: LiveSourceFactory
  /** 判据注入：帧合并调度器（缺省 requestAnimationFrame）。 */
  schedule?: LiveSchedule
  /** 判据注入：done 的 4 秒兜底定时器。 */
  after?: LiveAfter
}

/** 秒表文案（旧页 `:2096`：`0s` / `12s` / `1m05s`）。 */
export function formatLiveClock(sec: number): string {
  const value = Math.max(0, Math.floor(sec))
  return value < 60 ? `${value}s` : `${Math.floor(value / 60)}m${value % 60}s`
}

function useElapsedSeconds(active: boolean): number {
  const [sec, setSec] = useState(0)
  useEffect(() => {
    if (!active) {
      // 气泡收起/交棒后秒表归零：下一个气泡从 0s 起（旧页每个 liveBubble 各有一个时钟）
      setSec(0)
      return
    }
    const timer = setInterval(() => {
      setSec((value) => value + 1)
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [active])
  return sec
}

/** 直播里的思维链块：默认收起，摘要**跟着尾部**；正文一到就退掉扫光（旧页 `:2145-2157`）。 */
function LiveThink({ text, answered }: { text: string; answered: boolean }): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <div className={answered ? 'think' : 'think streaming-think'}>
      <button className="think-head" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="think-title">{answered ? '思考了一会儿' : '思考中…'}</span>
        <span className="think-summary">{String(shortTail(text, 60))}</span>
        <span className="chevron">{open ? '⌄' : '›'}</span>
      </button>
      <div className="think-body" hidden={!open}>
        {text}
      </div>
    </div>
  )
}

/** 气泡本体（纯呈现，判据直接渲染它）。 */
export function LiveBubble({ state, elapsed = 0 }: { state: LiveState; elapsed?: number }): ReactNode {
  if (!state.visible) return null
  const notice = droppedNotice(state)
  return (
    <div className="msg assistant streaming">
      <div className="statusline">
        正在生成
        <span className="statusclock">{formatLiveClock(elapsed)}</span>
      </div>
      {state.reasoning !== '' ? <LiveThink text={state.reasoning} answered={state.text !== ''} /> : null}
      {state.text !== '' ? <div className="md">{state.text}</div> : null}
      {notice === '' ? null : <div className="meta">{notice}</div>}
    </div>
  )
}

export function LiveStream({
  session,
  running,
  handoffSeq = null,
  initialState,
  createEventSource,
  schedule,
  after,
}: LiveStreamProps): ReactNode {
  const [state, setState] = useState<LiveState>(() => initialState ?? emptyLiveState(session))
  const controllerRef = useRef<LiveController | null>(null)
  const elapsed = useElapsedSeconds(running && state.visible)

  useEffect(() => {
    const controller = new LiveController({
      ...(createEventSource === undefined ? {} : { factory: createEventSource }),
      ...(schedule === undefined ? {} : { schedule }),
      ...(after === undefined ? {} : { after }),
      onChange: (next) => {
        publishLive(next)
        setState(next)
      },
    })
    controllerRef.current = controller
    controller.start(session, running)
    return () => {
      controllerRef.current = null
      controller.dispose()
      resetLive() // 换会话/收气泡时把命令实时区一起清掉（卡片已按结果收起）
    }
  }, [session, running, createEventSource, schedule, after])

  // 交棒：最终消息（`/events`）已到达 ⇒ 直播正文立刻收掉，别和正式消息叠着画
  useEffect(() => {
    if (handoffSeq === null) return
    controllerRef.current?.handoff()
  }, [handoffSeq])

  if (!running || session === null) return null
  return <LiveBubble state={state} elapsed={elapsed} />
}
