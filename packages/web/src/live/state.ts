/**
 * `/live` 的**状态机**（纯函数）：帧 → 直播快照（正文 / 思维链 / 命令实时区 / done / 交棒）。
 *
 * 口径与旧页逐一对应：
 *   · 正文与思维链都是**增量追加**（`page.js:2144-2155`）；两侧各自限长，用 `core/term.ts` 的
 *     `TERM_PAGE_MAX_CHARS` + `termTrimLength`（页面侧上限：超了从**前面**丢，保留"现在写到哪"），
 *     **不是**把工具结果那套 `short(text, 6000)` 拿来顶（那是卡片结果的展示上限，语义不同）；
 *   · 命令实时区：每条命令只留**尾部 4000 字**（`core/command.ts` 的 `命令尾部`，旧页
 *     `page.js:2194/2202` 同款）；收场那一行走 `命令收场文案`（用户停 ≠ 超时 ≠ 中断 ≠ maxBuffer）；
 *   · 交棒（`markHandoff`）：最终 `message/assistant` 从 `/events` 到达时，把直播正文/思维链**清空并收起**
 *     （旧页 `dropLive()`，`page.js:3141`）——最终消息才是权威那份，留着就是重复；
 *     但**不清命令实时区**：`tool/result` 到达前它仍是"这条命令跑到哪儿"的唯一线索，
 *     到达后由工具卡按 `result !== null` 收起（`page.js:3205`）；
 *   · done：`{ done: true }` 只标"这一轮结束了"，气泡的收掉交给 4 秒兜底（旧页 `page.js:2162`）。
 */
import { 命令收场文案, 命令尾部 } from '../core/command.ts'
import { TERM_PAGE_MAX_CHARS, termTrimLength } from '../core/term.ts'
import type { LiveCommandFrame, LiveFrame } from './frames.ts'

/** 命令实时区每条命令保留的尾部字符数（旧页 `命令尾部(..., 4000)`，`page.js:2194`）。 */
export const COMMAND_LIVE_MAX = 4000

/** 一张工具卡上的实时区视图（按 `toolCallId` 挂在卡上）。 */
export interface LiveCommandView {
  toolCallId: string
  /** `命令起.command`（供卡上显示"在跑什么"）。 */
  command: string
  cwd: string | null
  /** `.tcmdlive` 的正文：输出尾部 + 收场那行（`'· ' + 命令收场文案`）。 */
  tail: string
  running: boolean
  /** 收场原因（`备注` 优先，其次 `停止`）；还在跑就是 null。 */
  stopReason: string | null
  exitCode: number | null
}

export interface LiveState {
  /** 这一份直播属于哪个会话（文件名）；null = 没有连接。 */
  session: string | null
  text: string
  reasoning: string
  commands: ReadonlyMap<string, LiveCommandView>
  /** 直播气泡现在该不该出现（按下发送/收到第一帧→出现；交棒/兜底收尾→收起）。 */
  visible: boolean
  done: boolean
  dropped: number
  /** 交棒过（最终消息已接手），用于测试与调试；下一帧增量会把它重置。 */
  handedOff: boolean
  /** 收到过的有效帧数（判据用：确认批处理没吞帧）。 */
  frames: number
}

export function emptyLiveState(session: string | null = null): LiveState {
  return {
    session,
    text: '',
    reasoning: '',
    commands: new Map(),
    // 按下发送→第一帧之间总得有个"在跑"的线索（旧页 openLive 后 ensureLiveBubble 的状态行）
    visible: true,
    done: false,
    dropped: 0,
    handedOff: false,
    frames: 0,
  }
}

/** 页面侧上限：超了从前面丢（`termTrimLength` 给出该丢几个字符）。 */
function 限长(text: string): string {
  const drop = termTrimLength(text, TERM_PAGE_MAX_CHARS) as number
  return drop === 0 ? text : text.slice(drop)
}

function 收场文案(frame: LiveCommandFrame): string {
  return String(
    命令收场文案({
      停止: frame.stopped === null ? undefined : frame.stopped,
      退出码: frame.exitCode === null ? undefined : frame.exitCode,
      备注: frame.note === null ? undefined : frame.note,
    }),
  )
}

function 命令更新(commands: ReadonlyMap<string, LiveCommandView>, frame: LiveCommandFrame): ReadonlyMap<string, LiveCommandView> {
  const next = new Map(commands)
  const prev = commands.get(frame.toolCallId)
  if (frame.phase === 'start') {
    // 重连时服务端把「已有」补回来：**替换**而不是接上（接上会把同一段输出画两遍）
    next.set(frame.toolCallId, {
      toolCallId: frame.toolCallId,
      command: frame.command,
      cwd: frame.cwd ?? prev?.cwd ?? null,
      tail: 命令尾部('', frame.tail, COMMAND_LIVE_MAX) as string,
      running: true,
      stopReason: null,
      exitCode: null,
    })
    return next
  }
  const base: LiveCommandView =
    prev ?? {
      toolCallId: frame.toolCallId,
      command: '',
      cwd: null,
      tail: '',
      running: true,
      stopReason: null,
      exitCode: null,
    }
  if (frame.phase === 'output') {
    next.set(frame.toolCallId, {
      ...base,
      tail: 命令尾部(base.tail, frame.text, COMMAND_LIVE_MAX) as string,
      running: true,
    })
    return next
  }
  // 命令止：把收场那行接在尾部后面（旧页 `card.live.textContent = 命令尾部(…, '\n· ' + 收场文案, 4000)`）
  const endLine = `\n· ${收场文案(frame)}`
  next.set(frame.toolCallId, {
    ...base,
    tail: 命令尾部(base.tail, endLine, COMMAND_LIVE_MAX) as string,
    running: false,
    stopReason: frame.note ?? frame.stopped,
    exitCode: frame.exitCode,
  })
  return next
}

/**
 * 一帧 → 新状态。**无变化就返回同一个对象**（`useSyncExternalStore`/`setState` 靠它短路，
 * 高频帧才不会把页面推进 React #185 那种更新循环）。
 */
export function applyLiveFrame(state: LiveState, frame: LiveFrame): LiveState {
  switch (frame.kind) {
    case 'delta': {
      if (frame.text === '') return state
      return { ...state, text: 限长(state.text + frame.text), visible: true, handedOff: false, frames: state.frames + 1 }
    }
    case 'reasoning': {
      if (frame.text === '') return state
      return {
        ...state,
        reasoning: 限长(state.reasoning + frame.text),
        visible: true,
        handedOff: false,
        frames: state.frames + 1,
      }
    }
    case 'command':
      return { ...state, commands: 命令更新(state.commands, frame.frame), frames: state.frames + 1 }
    case 'done':
      return { ...state, done: true, dropped: frame.dropped, frames: state.frames + 1 }
  }
}

/**
 * 交棒：最终消息已由 `/events` 画好 ⇒ 直播正文/思维链立刻收掉（不留重复）。
 * 命令实时区不清（见文件头）；`visible: false` 让气泡整体消失，下一帧增量会重新打开。
 */
export function markHandoff(state: LiveState): LiveState {
  if (state.text === '' && state.reasoning === '' && state.visible === false) return state
  return { ...state, text: '', reasoning: '', visible: false, handedOff: true }
}

/** done 之后 4 秒兜底收尾（旧页 `page.js:2162` 的定时器）：清正文并收起气泡。 */
export function hideLive(state: LiveState): LiveState {
  if (state.visible === false && state.text === '' && state.reasoning === '') return state
  return { ...state, text: '', reasoning: '', visible: false }
}

/** 气泡上要不要画"流式有丢帧"的提示（旧页用 note；这里画在气泡里，随气泡一起消失）。 */
export function droppedNotice(state: LiveState): string {
  return state.dropped > 0 ? `流式有丢帧（${state.dropped}）——最终文本以消息为准` : ''
}
