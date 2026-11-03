/**
 * 回合用时 → 「已完成，用时 19分58秒」的片段序列。
 *
 * 逐字对齐 dsh `ui-chat/src/client/chat/message-chrome.ts` 的 `formatRunDuration`（MIT，tag
 * `dsh-v0.2.1-rc.5`）：**秒恒出现**；满 60 秒才出现「分」，满 60 分才出现「小时」；数字片段
 * 单独标记（dsh 用等宽 tabular 字体渲染数字，见 `TurnProcessNodeView.module.css` 的
 * `.durationNumber`）。单位文案取 dsh locale 的同值（秒/分/小时）。
 *
 * 纯函数：不读时钟——调用方把时长算好（`turn.startedMs/endedMs`）；判据才能喂固定值。
 */

export interface RunDurationPart {
  text: string
  /** 数字片段：渲染时套 `.dsh-tp-durationNumber`（等宽 + tabular-nums）。 */
  numeric: boolean
}

export function runDurationParts(ms: number): RunDurationPart[] {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  const parts: RunDurationPart[] = []
  if (hours > 0) parts.push({ text: String(hours), numeric: true }, { text: '小时', numeric: false })
  if (total >= 60) parts.push({ text: String(minutes), numeric: true }, { text: '分', numeric: false })
  parts.push({ text: String(seconds), numeric: true }, { text: '秒', numeric: false })
  return parts
}
