/** 网页输入卡 `!` 本机命令（`spec/web-shell.md`）：`POST /shell`，一次性执行、不进会话日志。 */
import { JSON_POST, 请求 } from './apiHttp.ts'

export interface ShellResult {
  readonly ok: boolean
  readonly command: string
  readonly cwd: string
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly truncated: boolean
  readonly durationMs: number
  /** 超时/起不来这类原因（命令自己的非零退出码看 exitCode）。 */
  readonly error?: string
}

export function runShellCommand(command: string): Promise<ShellResult> {
  return 请求<ShellResult>('/shell', JSON_POST({ command }))
}

/** 起不来/超时这类"没有结果对象"的错误也包成同一形状，页面只画一张卡。 */
export function 本机命令错误结果(command: string, error: string): ShellResult {
  return { ok: false, command, cwd: '', exitCode: null, stdout: '', stderr: '', truncated: false, durationMs: 0, error }
}
