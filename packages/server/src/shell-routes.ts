/**
 * 网页输入卡的 `!` 本机命令（`spec/web-shell.md`）：`POST /shell`。
 *
 * **为什么需要**：网页输入卡的 `!` 按钮/前缀早就在（按钮标题写着「跑本机命令」），但发送路径把它当
 * 普通正文发给模型——用户敲 `!git status` 没有任何本机执行（2026-11-20 用户走查）。TUI 那一支
 * 早就有（`spec/tui.md` 刀21）；这里补网页这一面的**执行 + 回执**。
 *
 * **信任面如实记**：这不是新开一条越权近路——网页的终端面板（`/terminal*`）本来就能跑任意 shell，
 * 同一枚 cookie/同一条 loopback 门。区别只在「一次性执行 + 拿回输出」而不是持久 PTY。
 *
 * **口径**（与 TUI 刀21 对齐）：
 * ① **不进会话日志**：命令没有 assistant 发起，不伪造 `tool-call` 溯源；因此**模型看不到**输出；
 * ② 有界：命令长度、整体超时、输出字节都有上限，超了如实标 `truncated`；
 * ③ 失败不吞：非零退出码 / stderr / 超时都原样带回，页面照实显示。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { NOSNIFF, json, readJsonObject } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'

const execFileAsync = promisify(execFile)

/** 命令长度上限（再长也不是一行命令，是误粘贴）。 */
export const SHELL_COMMAND_MAX = 8_000
/** 整条命令的超时（长命令要能杀；与 agent bash 工具的默认口径同一量级）。 */
export const SHELL_TIMEOUT_MS = 120_000
/** 返回给页面的输出上限（stdout/stderr 合起来；超了截断并标 truncated）。 */
export const SHELL_OUTPUT_MAX = 64 * 1024
/** execFile 的缓冲上限（比返回上限大，留出截断空间；再大说明用户该用重定向）。 */
const SHELL_BUFFER_MAX = 4 * SHELL_OUTPUT_MAX

export interface ShellRoutesDeps {
  /** 当前活动工作区根（执行基点）。 */
  readonly root: () => string
}

export interface ShellResult {
  ok: boolean
  command: string
  cwd: string
  exitCode: number | null
  stdout: string
  stderr: string
  /** 输出超过 `SHELL_OUTPUT_MAX`（页面应显示"已截断"）。 */
  truncated: boolean
  durationMs: number
  /** 超时/起不来这类"不是命令自己失败"的原因。 */
  error?: string
}

function 截断(text: string, 预算: number): { text: string; truncated: boolean } {
  if (text.length <= 预算) return { text, truncated: false }
  return { text: text.slice(0, 预算), truncated: true }
}

export function shellRoutes(deps: ShellRoutesDeps): RouteDef[] {
  return [
    {
      method: 'POST',
      path: '/shell',
      // R6：cookie 或 Bearer 任一有效（与其它页面端点同一道身份门）。
      auth: 'any',
      run: async (request) => {
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const raw = typeof body.command === 'string' ? body.command : ''
        const command = raw.trim()
        if (command === '') return json(400, { error: '缺 command（要跑的本机命令）', code: 'bad-request' })
        if (command.length > SHELL_COMMAND_MAX) return json(400, { error: `command 过长（上限 ${String(SHELL_COMMAND_MAX)} 字符）`, code: 'bad-request' })
        if (command.includes('\0')) return json(400, { error: 'command 不能含 NUL', code: 'bad-request' })
        const cwd = deps.root()
        const 起 = Date.now()
        try {
          const { stdout, stderr } = await execFileAsync('bash', ['-lc', command], {
            cwd,
            timeout: SHELL_TIMEOUT_MS,
            maxBuffer: SHELL_BUFFER_MAX,
            env: process.env,
          })
          const 出 = 截断(String(stdout), SHELL_OUTPUT_MAX)
          const 错 = 截断(String(stderr), Math.max(0, SHELL_OUTPUT_MAX - 出.text.length))
          const 结果: ShellResult = {
            ok: true,
            command,
            cwd,
            exitCode: 0,
            stdout: 出.text,
            stderr: 错.text,
            truncated: 出.truncated || 错.truncated,
            durationMs: Date.now() - 起,
          }
          return json(200, 结果, NOSNIFF)
        } catch (error) {
          const err = error as { code?: number | string; killed?: boolean; stdout?: string; stderr?: string; message?: string }
          // 超时：execFile 以 killed 标出（不是命令自己的退出码）。
          if (err.killed === true) {
            return json(200, {
              ok: false,
              command,
              cwd,
              exitCode: null,
              stdout: String(err.stdout ?? ''),
              stderr: String(err.stderr ?? ''),
              truncated: false,
              durationMs: Date.now() - 起,
              error: `命令超时（${String(SHELL_TIMEOUT_MS)}ms）被终止`,
            } satisfies ShellResult, NOSNIFF)
          }
          // 正常退出码非零：git/grep 之类"失败但结果有用"的命令走这条，输出照带。
          if (typeof err.code === 'number') {
            const 出 = 截断(String(err.stdout ?? ''), SHELL_OUTPUT_MAX)
            const 错 = 截断(String(err.stderr ?? ''), Math.max(0, SHELL_OUTPUT_MAX - 出.text.length))
            return json(200, {
              ok: false,
              command,
              cwd,
              exitCode: err.code,
              stdout: 出.text,
              stderr: 错.text,
              truncated: 出.truncated || 错.truncated,
              durationMs: Date.now() - 起,
            } satisfies ShellResult, NOSNIFF)
          }
          // 起不来（bash 缺失/权限）：500 + 原话（不是"命令失败"，是载体问题）。
          return json(500, { error: err.message ?? '本机命令起不来', code: 'shell-failed' })
        }
      },
    },
  ]
}
