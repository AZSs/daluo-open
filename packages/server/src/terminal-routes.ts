/**
 * 终端面板的**宿主端点**（spec/web-terminal.md）——`server.ts` 拆分第 2 刀（2026-11-11）。
 *
 * 十条路由搬到一个文件，因为它们共享同一套机制：一枚浏览器面板 = 一个持久 shell，
 * （第十条是 `!` 本机命令的一次性执行 `POST /shell`——同属「跑 shell」这一域，见 `spec/web-shell.md`）；
 * 一次性执行与持久 PTY 的区别只在「要不要留住会话」，信任面是同一个。
 * 存取都走 `TerminalRegistry`；尺寸/信号/写上限三个常量也只在这组端点里有意义。
 *
 * **为什么是工厂而不是把注册表塞进参数**：`terminals` 由载体（`createDaluoFetch`）持有并被
 * `close()` 一起收，路由模块不该知道它怎么建；`root` 必须是 **getter**——切工作区之后新开的终端
 * 要落在新根上（拿一份快照会在切根后仍开在旧目录）。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import type { RouteDef } from './routes.ts'
import { NOSNIFF, json, readJsonObject } from './http-primitives.ts'
import { fileErrorStatus, resolveWorkspacePath } from './files.ts'
import { HEARTBEAT_MS } from './events.ts'
import { type TerminalRegistry, type TerminalSignal } from '@daluo/terminal'

export interface TerminalRoutesDeps {
  /** 终端会话表（载体持有；服务关闭时与它一起收）。 */
  readonly terminals: TerminalRegistry
  /** 活动工作区根——**getter**，切根之后必须跟着变（见文件头注）。 */
  readonly root: () => string
  /**
   * 宿主合成的那份 env（与 `/provider` 读配置走同一份，`serve` 交的是 merged）。
   * `!` 本机命令用它执行——不是在库里去读 `process.env`（那条纪律有结构门盯着）。
   */
  readonly env: Record<string, string | undefined>
}

/** 一次往终端写多少字节的上限（面板粘贴的上限；超了 413——别把 shell 的输入缓冲灌爆）。 */
const TERMINAL_WRITE_MAX_BYTES = 64 * 1024
/** SSE 首帧给多少行回滚（够把「重开这页」画全，又不至于一次灌太多）。 */
const TERMINAL_SNAPSHOT_LINES = 2000
/** 允许发给终端的信号（与 core 的 `TerminalSignal` 同集合；不认的一律 400）。 */
const TERMINAL_SIGNALS: readonly TerminalSignal[] = ['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGTSTP', 'SIGHUP']

const execFileAsync = promisify(execFile)

/** `!` 本机命令的长度上限（再长也不是一行命令，是误粘贴）。 */
export const SHELL_COMMAND_MAX = 8_000
/** `!` 本机命令的整体超时（长命令要能杀）。 */
export const SHELL_TIMEOUT_MS = 120_000
/** 返回页面的输出上限（stdout/stderr 合起来；超了截断并标 truncated）。 */
export const SHELL_OUTPUT_MAX = 64 * 1024
const SHELL_BUFFER_MAX = 4 * SHELL_OUTPUT_MAX

function 截断输出(text: string, 预算: number): { text: string; truncated: boolean } {
  if (text.length <= 预算) return { text, truncated: false }
  return { text: text.slice(0, 预算), truncated: true }
}

export function terminalRoutes(deps: TerminalRoutesDeps): RouteDef[] {
  const { terminals, root, env } = deps
  return [
    {
      method: 'GET',
      path: '/terminals',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        return json(200, { terminals: terminals.list() })
      },
    },
    {
      method: 'POST',
      path: '/terminal',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: Record<string, unknown> = {}
        if (raw !== '') {
          try {
            body = JSON.parse(raw) as Record<string, unknown>
          } catch {
            return json(400, { error: 'body 非 JSON', code: 'bad-request' })
          }
        }
        let cwd = root()
        if (typeof body.cwd === 'string' && body.cwd !== '') {
          try {
            cwd = await resolveWorkspacePath(root(), body.cwd)
          } catch (error) {
            const { status, body: problem } = fileErrorStatus(error)
            return json(status, problem, NOSNIFF)
          }
        }
        const session = await terminals.open({ cwd })
        const pid = session.pid()
        // `pty` 如实报：页面据此决定「按键转发」（真 tty：行编辑/历史/Tab 由 shell 的 readline 做，
        // 回显也由 PTY 给）还是「整行写」（管道档：没有回显，页面自己画那一行）。
        return json(201, { id: session.id, motd: session.motd, status: session.status(), pid: pid ?? null, pty: session.usesPty })
      },
    },
    {
      method: 'GET',
      path: '/terminal/screen',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const session = terminals.get(url.searchParams.get('id') ?? '')
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const view = session.screenView()
        if (view === null) return json(501, { error: '这个会话没有屏幕（管道档）', code: 'no-screen' })
        return json(200, view, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/terminal/read',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const session = terminals.get(url.searchParams.get('id') ?? '')
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const num = (name: string): number | undefined => {
          const value = url.searchParams.get(name)
          return value === null ? undefined : Number(value)
        }
        return json(200, session.read({ offset: num('offset'), count: num('count') }), NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/terminal/events',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const session = terminals.get(url.searchParams.get('id') ?? '')
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const encoder = new TextEncoder()
        const queue: string[] = []
        const MAX_QUEUE = 1024
        let closed = false
        let target: ReadableStreamDefaultController<Uint8Array> | undefined
        const flush = (): void => {
          const c = target
          if (c === undefined || closed) return
          while (queue.length > 0 && (c.desiredSize ?? 1) > 0) {
            try {
              c.enqueue(encoder.encode(queue.shift()!))
            } catch {
              closed = true
              return
            }
          }
        }
        const push = (frame: string): void => {
          if (closed) return
          if (queue.length >= MAX_QUEUE) queue.shift() // 满则丢最旧：终端顺序不能乱，宁可丢头
          queue.push(frame)
          flush()
        }
        const frame = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
        // `raw=1`：给 **xterm.js 面板**用的字节流（清屏/光标寻址/备用屏原样给，由前端解释）；
        // 缺省：给行式渲染/重连回铺用的**净化后**文本（与回滚、模型那侧同一份口径）。
        const wantRaw = url.searchParams.get('raw') === '1'
        // 首帧是**整段回滚**（不是只有 motd）：页面据此把这块画成服务端那份真相——
        // 于是「重连/重开这页」也是幂等的（同一份文本覆盖，不会把启动输出画两遍；这个坑活体踩到过）。
        push(frame({
          kind: 'snapshot',
          text: wantRaw ? session.rawSnapshot() : session.read({ count: TERMINAL_SNAPSHOT_LINES }).text,
          status: session.status(),
        }))
        const off = wantRaw
          ? session.onRawOutput((text) => {
            push(frame({ kind: 'chunk', text }))
          })
          : session.onOutput((chunk) => {
            push(frame({ kind: 'chunk', text: chunk.text, prompt: chunk.prompt }))
          })
        // 退出**立刻**发一帧（不等心跳）：面板要在这一刻把「已退出 + 重启」画出来
        const offExit = session.onExit((status) => {
          push(frame({ kind: 'status', status }))
          stop()
        })
        const beat = setInterval(() => {
          const status = session.status()
          push(frame({ kind: 'status', status }))
          if (status.kind === 'exited') stop()
        }, HEARTBEAT_MS)
        const stop = (): void => {
          if (closed) return
          closed = true
          off()
          offExit()
          clearInterval(beat)
          try {
            target?.close()
          } catch {
            /* 已经关了 */
          }
        }
        request.signal.addEventListener('abort', stop, { once: true })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            target = controller
            flush()
          },
          pull() {
            flush()
          },
          cancel() {
            stop()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
            connection: 'keep-alive',
          },
        })
      },
    },
    {
      method: 'POST',
      path: '/terminal/send',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const session = typeof body.id === 'string' ? terminals.get(body.id) : undefined
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        if (typeof body.text !== 'string' || body.text === '') return json(400, { error: '缺 text', code: 'bad-request' })
        if (Buffer.byteLength(body.text) > TERMINAL_WRITE_MAX_BYTES) {
          return json(413, { error: `一次最多写 ${TERMINAL_WRITE_MAX_BYTES} 字节`, code: 'payload-too-large' })
        }
        // 面板那条路**不等就绪**：写进去就返回，输出走 /terminal/events（用户敲键不该被等）。
        // `raw: true` = **按键转发**（一个字节都不加/不改）：真 PTY 上方向键、Tab、Ctrl-C 都靠它。
        const raw = body.raw === true
        session.write(raw || body.submit === false ? body.text : `${body.text}\n`)
        return json(202, { ok: true })
      },
    },
    {
      method: 'POST',
      path: '/terminal/resize',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const session = typeof body.id === 'string' ? terminals.get(body.id) : undefined
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const cols = typeof body.cols === 'number' ? body.cols : 0
        const rows = typeof body.rows === 'number' ? body.rows : 0
        if (cols <= 0 || rows <= 0) return json(400, { error: '缺 cols/rows', code: 'bad-request' })
        session.resize(cols, rows)
        return json(200, { ok: true, pty: session.usesPty })
      },
    },
    {
      method: 'POST',
      path: '/terminal/signal',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const session = typeof body.id === 'string' ? terminals.get(body.id) : undefined
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const signal = body.signal
        if (typeof signal !== 'string' || !TERMINAL_SIGNALS.includes(signal as TerminalSignal)) {
          return json(400, { error: `不认的信号：${String(signal)}`, code: 'bad-request' })
        }
        return json(200, { delivered: session.signal(signal as TerminalSignal) })
      },
    },
    {
      method: 'POST',
      path: '/shell',
      // 一次性跑本机命令（`!`，spec/web-shell.md）：不进会话日志、模型看不到；与终端面板同一信任域。
      auth: 'any',
      run: async (request) => {
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const command = typeof body.command === 'string' ? body.command.trim() : ''
        if (command === '') return json(400, { error: '缺 command（要跑的本机命令）', code: 'bad-request' })
        if (command.length > SHELL_COMMAND_MAX) return json(400, { error: `command 过长（上限 ${String(SHELL_COMMAND_MAX)} 字符）`, code: 'bad-request' })
        if (command.includes('\0')) return json(400, { error: 'command 不能含 NUL', code: 'bad-request' })
        const cwd = root()
        const 起 = Date.now()
        try {
          const { stdout, stderr } = await execFileAsync('bash', ['-lc', command], {
            cwd,
            timeout: SHELL_TIMEOUT_MS,
            maxBuffer: SHELL_BUFFER_MAX,
            env,
          })
          const 出 = 截断输出(String(stdout), SHELL_OUTPUT_MAX)
          const 错 = 截断输出(String(stderr), Math.max(0, SHELL_OUTPUT_MAX - 出.text.length))
          return json(200, {
            ok: true, command, cwd, exitCode: 0,
            stdout: 出.text, stderr: 错.text,
            truncated: 出.truncated || 错.truncated,
            durationMs: Date.now() - 起,
          }, NOSNIFF)
        } catch (error) {
          const err = error as { code?: number | string; killed?: boolean; stdout?: string; stderr?: string; message?: string }
          if (err.killed === true) {
            return json(200, {
              ok: false, command, cwd, exitCode: null,
              stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? ''),
              truncated: false, durationMs: Date.now() - 起,
              error: `命令超时（${String(SHELL_TIMEOUT_MS)}ms）被终止`,
            }, NOSNIFF)
          }
          if (typeof err.code === 'number') {
            const 出 = 截断输出(String(err.stdout ?? ''), SHELL_OUTPUT_MAX)
            const 错 = 截断输出(String(err.stderr ?? ''), Math.max(0, SHELL_OUTPUT_MAX - 出.text.length))
            return json(200, {
              ok: false, command, cwd, exitCode: err.code,
              stdout: 出.text, stderr: 错.text,
              truncated: 出.truncated || 错.truncated,
              durationMs: Date.now() - 起,
            }, NOSNIFF)
          }
          return json(500, { error: err.message ?? '本机命令起不来', code: 'internal' })
        }
      },
    },
    {
      method: 'POST',
      path: '/terminal/close',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const id = typeof body.id === 'string' ? body.id : ''
        return json(200, { closed: await terminals.close(id) })
      },
    },
  ]
}
