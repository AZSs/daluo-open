/**
 * `/watch` 帧解析（纯函数）：把 SSE 的 `data:` 文本变成页面能判的结构。
 *
 * 为什么解析要**宽进严出**：服务端帧是唯一真相（`packages/server/src/server.ts:2424-2507`），
 * 但断线重连、旧服务端、代理注入都可能送来不整的东西。判据口径：
 * - 认不出 **kind** / 形状根本不对（不是对象、`change` 没有 `event`）⇒ `null`（丢弃，不猜）；
 * - 字段缺失按服务端的**默认语义**补：`path` 缺 ⇒ `''`（最保守的那档，`spec/file-watch.md` 决策 7 的
 *   「平台给不出名字」），`kind` 缺/怪 ⇒ `change`（旧页 `变更命中` 同一口径，
 *   `packages/server/src/ui/page.js:6956-6957`），`truncated` 只有**严格 `true`** 才算。
 *
 * `ready` / `gap` 的 `seq` 缺省补 0：`gap` 的 `seq: 0` 在服务端是「背压丢过帧」的合法值
 * （`server.ts:2484-2486`），不能当成坏帧丢掉——丢了就是「静默少一段」。
 */
import type {
  WatchChangeFrame,
  WatchEvent,
  WatchFrame,
  WatchGapFrame,
  WatchReadyFrame,
} from './types.ts'

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function readyOf(frame: Record<string, unknown>): WatchReadyFrame {
  return {
    kind: 'ready',
    seq: numberOf(frame.seq),
    taskId: stringOf(frame.taskId),
    mode: stringOf(frame.mode),
    dirs: numberOf(frame.dirs),
    truncated: frame.truncated === true,
    ignores: stringsOf(frame.ignores),
  }
}

function eventOf(value: unknown): WatchEvent | null {
  const event = recordOf(value)
  if (event === null) return null
  return {
    seq: numberOf(event.seq),
    taskId: stringOf(event.taskId),
    path: stringOf(event.path),
    kind: event.kind === 'unlink' ? 'unlink' : 'change',
    at: numberOf(event.at),
  }
}

function changeOf(frame: Record<string, unknown>): WatchChangeFrame | null {
  const event = eventOf(frame.event)
  if (event === null) return null
  return { kind: 'change', event }
}

function gapOf(frame: Record<string, unknown>): WatchGapFrame {
  return { kind: 'gap', seq: numberOf(frame.seq) }
}

/** 一帧已经 `JSON.parse` 过的东西 → 结构帧；认不出就 `null`。 */
export function parseWatchFrame(raw: unknown): WatchFrame | null {
  const frame = recordOf(raw)
  if (frame === null) return null
  if (frame.kind === 'ready') return readyOf(frame)
  if (frame.kind === 'change') return changeOf(frame)
  if (frame.kind === 'gap') return gapOf(frame)
  return null
}

/** SSE message 的 `data` 文本 → 结构帧（坏 JSON / 坏形状一律 `null`，调用方丢掉即可）。 */
export function parseWatchData(data: string): WatchFrame | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(data) as unknown
  } catch {
    return null
  }
  return parseWatchFrame(parsed)
}
