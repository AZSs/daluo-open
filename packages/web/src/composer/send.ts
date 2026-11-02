/**
 * 发送判定（旧 `page.js:3424-3437` 的 `send()` 前半）：**先看命令，再看运行态，最后才是发新消息**。
 *
 * 三条口径逐字对齐旧页：
 * ① 行首 `/` + 名字形态 = 宿主命令（`core/slash.ts` 的 `commandLineOf`）——**跑着也照旧执行**，
 *    因为命令是对当前会话做的事（服务端写进同一个 EventLog），不是对模型说的一句话；
 * ② 跑着的时候发送 = 进队列，档位由 `sendWhileBusy` 决定（`core/pref.ts` 的 `busyActions`：
 *    主键一档、副键另一档，两者必须互补）；
 * ③ 空闲时才是 `POST /chat`。
 *
 * 纯函数：不碰 store / DOM，判据直接喂三种输入。
 */
import { busyActions } from '../core/pref.ts'
import { queueLabel } from '../core/queue.ts'
import { commandLineOf } from '../core/slash.ts'

import type { Placement } from './types.ts'

/** 运行中两档的「主键 / 副键」分工（两键**必须互补**：同一件事不该有两个按钮）。 */
export interface BusyPlacements {
  main: Placement
  alt: Placement
}

/** `core/pref.ts` 的 `busyActions` 是 @ts-nocheck 的移植模块，这里把返回值收成 composer 的窄类型。 */
export function busyPlacements(mode: 'queued' | 'steering'): BusyPlacements {
  const actions = busyActions(mode) as { main?: unknown; alt?: unknown }
  const main: Placement = actions.main === 'steering' ? 'steering' : 'queued'
  return { main, alt: main === 'queued' ? 'steering' : 'queued' }
}

export type SendIntent =
  | { kind: 'empty' }
  | { kind: 'command'; name: string; line: string }
  | { kind: 'queue'; text: string; placement: Placement }
  | { kind: 'chat'; text: string }

/** 按下发送键的意图：命令 > 排队/插话 > 新消息；空输入什么都不做。 */
export function sendIntent(input: {
  text: string
  running: boolean
  sendWhileBusy: 'queued' | 'steering'
}): SendIntent {
  const text = input.text.trim()
  if (text === '') return { kind: 'empty' }
  // 命令形态先判（旧页同一顺序）：`/Users/zhangzhi` 这类路径不会被当成命令（名字规则要求小写字母开头）
  const command = commandLineOf(text) as { name: string; line: string } | null
  if (command !== null) return { kind: 'command', name: command.name, line: command.line }
  if (input.running) return { kind: 'queue', text, placement: busyPlacements(input.sendWhileBusy).main }
  return { kind: 'chat', text }
}

/** 主键文本：空闲时留空（CSS 的 `.plabel:empty` 会收起标签、露出箭头），运行中才写档位。 */
export function sendButtonLabel(running: boolean, main: Placement): string {
  return running ? (queueLabel(main) as string) : ''
}

/** 主键的 aria/title（旧页 `syncSend` 的同一组文案；aria 在旧页固定为「发送」，这里跟着档位走）。 */
export function sendButtonTitle(running: boolean, main: Placement): string {
  if (!running) return '发送（Enter）'
  return main === 'steering'
    ? '立刻改方向：下一次 request 前投进去（设置里改默认档）'
    : '这一回合跑完接着做，不打断它（设置里改默认档）'
}

export function sendButtonAria(running: boolean, main: Placement): string {
  return running ? (queueLabel(main) as string) : '发送'
}

/** 副键（插话/排队）的文案与 title：它给的永远是**另一档**。 */
export function interjectLabel(alt: Placement): string {
  return queueLabel(alt) as string
}

export function interjectTitle(alt: Placement): string {
  return alt === 'steering' ? '立刻改方向：下一次 request 前就投进去' : '排到这一回合之后'
}

/** 运行态提示（只在运行中显示）：说清 Enter 现在会做哪一档、队列里已经堆了几条。 */
export function runningHint(input: { main: Placement; queueCount: number }): string {
  const count = input.queueCount > 0 ? `（待发 ${input.queueCount} 条）` : ''
  return input.main === 'steering'
    ? `运行中：Enter 插话——下一次请求前就投进去${count}`
    : `运行中：Enter 投进待发队列，这一回合跑完接着做${count}`
}
