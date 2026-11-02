/**
 * 终端页的 HTTP 层（唯一出口）：端点与字段都照 `packages/server/src/server.ts` 抄，不另造语义。
 *
 * 契约速查（行号见 `types.ts` 的文件头）：
 * - `POST /terminal` `{}` → 201 `{id, motd, status, pid, pty}`（cwd 缺省 = 工作区根）；
 * - `GET  /terminal/screen?id=` → 200 `ScreenView`；**管道档 501** `code:'no-screen'` ⇒ 这里回 null；
 * - `POST /terminal/send` `{id, text, raw?}` → 202（`raw:true` = 按键转发，一个字节都不改）；
 * - `POST /terminal/resize` `{id, cols, rows}` → 200 `{ok, pty}`；
 * - `POST /terminal/signal` `{id, signal}` → 200 `{delivered}`；
 * - `POST /terminal/close` `{id}` → 200 `{closed}`。
 *
 * 失败一律**如实回**（`false` / 抛 `ApiError`），不吞成「看起来成功」。
 */

import { getJson, postJson } from '../lib/api.ts'

import { parseScreenView, parseStatus } from './screen.ts'

import type { TerminalOpenInfo, TerminalScreenView } from './types.ts'

/** 屏幕档的轮询间隔（旧页 120ms：本地 GET 比推流省一整套协议）。 */
export const TERMINAL_SCREEN_POLL_MS = 120
/** 按键转发的合批间隔（旧页 12ms：一个键一个 POST 会字符交错）。 */
export const TERMINAL_KEY_FLUSH_MS = 12
/** 后端一次最多写多少字节（`server.ts` 的 `TERMINAL_WRITE_MAX_BYTES`）——超了服务端会 413，这里先劈开。 */
export const TERMINAL_WRITE_MAX_BYTES = 64 * 1024

/** `/terminal/events` 的 SSE 地址（EventSource 由组件建，重连归浏览器）。 */
export function terminalEventsUrl(id: string): string {
  return `/terminal/events?id=${encodeURIComponent(id)}`
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * 开一枚终端会话（`POST /terminal {}`）。
 * 拿不到 `id` 就抛——没有壳可用的「成功」不算成功。
 */
export async function openTerminal(options: { cwd?: string } = {}): Promise<TerminalOpenInfo> {
  const payload = await postJson<unknown>('/terminal', options.cwd === undefined ? {} : { cwd: options.cwd })
  if (!isObject(payload) || typeof payload.id !== 'string' || payload.id === '') {
    throw new Error('服务端没回终端 id')
  }
  return {
    id: payload.id,
    motd: typeof payload.motd === 'string' ? payload.motd : '',
    status: parseStatus(payload.status) ?? { kind: 'running' },
    pid: typeof payload.pid === 'number' ? payload.pid : null,
    pty: payload.pty === true,
  }
}

/**
 * 取一屏。**任何失败都回 null**（包括管道档的 501 与单帧丢包）——调用方保留上一帧，
 * 下一轮补上；屏幕快照是幂等的，丢一帧不会画出错的东西。
 */
export async function fetchTerminalScreen(id: string): Promise<TerminalScreenView | null> {
  try {
    const payload = await getJson<unknown>(`/terminal/screen?id=${encodeURIComponent(id)}`)
    return parseScreenView(payload)
  } catch {
    return null
  }
}

/**
 * 写一段文本进去。`raw:true` = 按键转发（不加/不改一个字节）；否则服务端会补一个换行（= 整行执行）。
 * 返回服务端是否收下（失败由调用方如实显示，不假装写进去了）。
 */
export async function sendTerminalText(id: string, text: string, raw: boolean): Promise<boolean> {
  if (text === '') return true
  try {
    await postJson<unknown>('/terminal/send', raw ? { id, text, raw: true } : { id, text })
    return true
  } catch {
    return false
  }
}

/** 把正文区的 cols/rows 报给 PTY（管道档服务端直接忽略；这里也只在 pty 档调）。 */
export async function resizeTerminal(id: string, cols: number, rows: number): Promise<boolean> {
  try {
    await postJson<unknown>('/terminal/resize', { id, cols, rows })
    return true
  } catch {
    return false
  }
}

/** 给前台命令发信号（面板只发 SIGINT）。 */
export async function signalTerminal(id: string, signal: 'SIGINT' | 'SIGTERM' = 'SIGINT'): Promise<boolean> {
  try {
    const payload = await postJson<{ delivered?: boolean }>('/terminal/signal', { id, signal })
    return payload.delivered === true
  } catch {
    return false
  }
}

/** 关掉服务端那枚 shell（不留在后台当孤儿；进程已经没了也照发，服务端回 closed:false 不报错）。 */
export async function closeTerminal(id: string): Promise<boolean> {
  try {
    const payload = await postJson<{ closed?: boolean }>('/terminal/close', { id })
    return payload.closed === true
  } catch {
    return false
  }
}
