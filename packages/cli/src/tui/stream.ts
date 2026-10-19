/**
 * **流式增量的节流**（刀60 从 `app.ts` 搬出来）：`spec/tui.md` 刀6。
 *
 * LLM 的 delta 是逐 token 到的，一个回答几百上千个 delta；每个都 `setState` 就是每 delta 一次
 * 全屏重绘（ink 会把整棵树 diff 一遍）。这里按 ~30fps 合并成一拍，把同一窗口里的正文/思维链
 * 一起并进模型一次——借 `dsh-TUI` 的帧节流。
 *
 * 为什么值得单独成文件：它是一条**自带定时器与累积缓冲**的小状态机（`pendingRef` + `timerRef`），
 * 与「聊天界面」本身无关；`app.ts` 贴着 800 行预算，而这段搬走后**一行都不用改**调用方
 * （`flushStream` / `onDelta` 两个名字照旧）。
 *
 * 一条纪律：**发消息、工具事件、收尾之前都要显式 `flushStream()`**——节流窗口里那半句若不先落地，
 * 它会晚于工具条目进模型，在屏上粘到工具卡后面去（刀18 实帧量到过）。
 */
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { applyReasoningDelta, applyStreamDelta, type TuiModel } from './screen.ts'

/** 流式节流窗口（ms）：高频 delta 按 ~30fps 合并 flush。 */
export const STREAM_FLUSH_MS = 33

export interface StreamThrottle {
  /** 把累积的 delta 一次性并入模型（节流到点、以及发消息/工具事件/收尾前都要调）。 */
  flushStream: () => void
  /** 流式增量入口（正文与思维链**同一条通道**，kind 在载荷里——core 就是这么发的，壳别分两支）。 */
  onDelta: (d: { kind: 'reasoning' | 'text'; text: string }) => void
}

export function useStreamThrottle(setModel: Dispatch<SetStateAction<TuiModel>>): StreamThrottle {
  // 未 flush 的 delta 累积：正文与思维链分开（同一拍里两者一起并，但要保持「先想后答」的次序）
  const pendingRef = useRef({ text: '', reasoning: '' })
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flushStream = (): void => {
    if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null }
    const { text, reasoning } = pendingRef.current
    if (!text && !reasoning) return
    pendingRef.current = { text: '', reasoning: '' }
    setModel((m) => applyStreamDelta(applyReasoningDelta(m, reasoning), text))
  }

  const onDelta = (d: { kind: 'reasoning' | 'text'; text: string }): void => {
    if (d.kind === 'reasoning') pendingRef.current.reasoning += d.text
    else pendingRef.current.text += d.text
    if (timerRef.current === null) timerRef.current = setTimeout(flushStream, STREAM_FLUSH_MS)
  }

  // 卸载时把定时器收掉（否则卸载后还会 setState 一次）
  useEffect(() => () => { if (timerRef.current !== null) clearTimeout(timerRef.current) }, [])

  return { flushStream, onDelta }
}
