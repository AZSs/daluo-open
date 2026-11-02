/**
 * 终端页的**文案**（纯函数）：状态行、退出行、开不起来、两种档的输入框提示、标题。
 *
 * 逐字对齐旧页 `startTerminal` / `termMarkDead` 里那几串（别在组件里另拼一套）：
 * - 打开中：`连接中…`
 * - 失败：`开不起来（<服务端 error>）`
 * - 活：`会话 <id> · pid <pid>`；管道档再补 `（管道档：无行编辑）`
 * - 退出：`已退出（exit N）` / `已退出（信号 SIG）`；拿不到状态时只说 `已退出`
 */

import type { TerminalOpenInfo, TerminalSessionStatus } from './types.ts'

export const TERM_TITLE = '终端'
export const TERM_OPENING_TEXT = '连接中…'
export const TERM_PTY_PLACEHOLDER = '直接敲（方向键 / Tab / Ctrl-C 都通）'
export const TERM_PIPE_PLACEHOLDER = '敲命令，Enter 执行（↑ ↓ 翻历史）'
export const TERM_CLEAR_TITLE = '只清这一页的显示；服务端回滚还在，重开这页能读回来'
export const TERM_SIGNAL_TITLE = '给前台命令发 SIGINT'
/** 写不进去时的状态行（真 PTY 上按键转发失败 = 连接断了；如实说，不假装敲进去了）。 */
export const TERM_WRITE_FAILED_TEXT = '写入失败（服务端没回 ok）'

/** 终端是**工作区级**的（旧页同款：`POST /terminal {}` 用 activeRoot 作 cwd，与聊天会话无关）。 */
export function terminalTitle(session: string | null): string {
  const 基础 = '终端（工作区级：在这个工作区里跑命令，与聊天会话无关）'
  return session === null ? 基础 : `${基础}；当前会话 ${session}`
}

/** 打开失败时的状态行（服务端原话，不吞）。 */
export function openFailureText(error: string): string {
  const message = error === '' ? '未知错误' : error
  return `开不起来（${message}）`
}

/** 活着时的状态行：`会话 term-3 · pid 123（管道档：无行编辑）`。 */
export function sessionStatusText(info: Pick<TerminalOpenInfo, 'id' | 'pid' | 'pty'>): string {
  const pid = typeof info.pid === 'number' ? ` · pid ${info.pid}` : ''
  const mode = info.pty === true ? '' : '（管道档：无行编辑）'
  return `会话 ${info.id}${pid}${mode}`
}

/** 退出时的状态行（exit code 优先；只有信号就说信号；都没有就说「已退出」）。 */
export function exitedStatusText(status: TerminalSessionStatus | null): string {
  if (status === null || status.kind !== 'exited') return '已退出'
  if (typeof status.exitCode === 'number') return `已退出（exit ${status.exitCode}）`
  const signal = status.signal === null ? '未知' : status.signal
  return `已退出（信号 ${signal}）`
}
