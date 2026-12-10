/**
 * **远程 host**（`D-19`）：远端跑完整 daluo server，本地只是客户端。
 *
 * ## 走 `ssh -L`，不直连端口（用户 2026-11-28 拍板）
 *
 * 远端只需要 `daluo serve` 监听 **127.0.0.1**（默认就不对外），隧道由 ssh 建：
 * `ssh -N -L 127.0.0.1:<本地端口>:127.0.0.1:<远端端口> <目标>`。
 * 好处：远端**不用**开防火墙、不用 TLS 证书、不用改服务端的监听地址；代价：依赖 ssh（远端要能登）。
 *
 * ## 认证复用 launch token（用户定）
 *
 * 远端的 `daluo serve` 启动时打印一个 launch token。客户端用它 `POST /auth {token}` 换一个会话 cookie，
 * 之后所有请求带这个 cookie。**token 不落盘**（只在内存里，随窗口生命周期）。
 * 隧道上来的是 loopback，但**服务端声明了 token** ⇒ 仍需 cookie（不是"本机免 token"那条路）。
 *
 * ## 为什么先等端口再换 cookie
 *
 * `ssh -L` 的本地监听要几十毫秒才起来；抢在它前面请求会 `ECONNREFUSED`。
 * 这里轮询到「能连上」为止，并且**有上限**（隧道起不来说明 ssh 挂了，要 fail loud）。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'

export interface 远程配置 {
  /** ssh 目标：`user@host` 或 `~/.ssh/config` 里的别名。 */
  readonly 目标: string
  /** 远端 `daluo serve` 监听的端口（远端 127.0.0.1 上的）。 */
  readonly 远端端口: number
  /** 远端打印的 launch token（换 cookie 用；只在内存里）。 */
  readonly 令牌: string
  /** 本地隧道端口（缺省由系统分配，见 `挑本地端口`）。 */
  readonly 本地端口?: number
  /** ssh 可执行文件（测试注入）。 */
  readonly ssh?: string
  /** 额外 ssh 参数（例如 `-i` / `-p`）。 */
  readonly 额外参数?: readonly string[]
}

/** 隧道参数（纯函数：判据直接看 argv，不需要真 ssh）。 */
export function 隧道参数(配置: 远程配置): string[] {
  return [
    // `-N` = 不执行远端命令，只做转发；`-o ExitOnForwardFailure=yes` = 端口占不到就**立刻失败**
    // （否则 ssh 会静静活着、隧道却没建，客户端等超时，而错误信息在远端那侧）
    '-N',
    '-o', 'ExitOnForwardFailure=yes',
    // **只绑回环**：默认 `-L` 会绑到 0.0.0.0 让局域网都能连（等于把远端的 agent 暴露给同网段）
    // `本地端口` 必须是**确定值**：`-L ...:0` 由 ssh 自己挑，而它不回报挑了什么
    '-L', `127.0.0.1:${String(配置.本地端口 ?? 0)}:127.0.0.1:${String(配置.远端端口)}`,
    ...(配置.额外参数 ?? []),
    配置.目标,
  ]
}

/** 从 `/auth` 的响应头里取会话 cookie（`name=value`；多个时取第一个 daluo 的）。 */
export function 取会话cookie(setCookie: string | null): string | null {
  if (setCookie === null || setCookie.trim() === '') return null
  const 第一段 = setCookie.split(';')[0]?.trim() ?? ''
  return 第一段 === '' ? null : 第一段
}

export interface 远程Host {
  fetch(request: Request): Promise<Response>
  dispose(): Promise<void>
  /** 本地隧道地址（`http://127.0.0.1:<端口>`）；诊断/测试用。 */
  readonly 本地源: string
}

export interface 造远程Host依赖 {
  readonly 配置: 远程配置
  /** 起 ssh（测试注入）。 */
  readonly 起进程?: (cmd: string, args: readonly string[]) => ChildProcess
  /** 等端口可用（测试注入：直接用真 host 起一个本地 server 当"隧道对面"）。 */
  readonly 等就绪?: (本地源: string) => Promise<void>
  /** 就绪总预算（缺省 10s；判据可缩短，避免等满 10 秒）。 */
  readonly 就绪超时ms?: number
  /** 取 cookie（测试注入）。 */
  readonly 换cookie?: (本地源: string, 令牌: string) => Promise<string | null>
  /** 转发请求用的 fetch（测试注入：判据要看真正转发出去的字节）。 */
  readonly 转发fetch?: typeof fetch
}

/**
 * **挑一个空闲的本地端口**（`U-19` 自查抓到的坑）：`-L 127.0.0.1:0:...` 会让 ssh 自己挑，
 * 但 **ssh 不告诉我们挑的是哪个** —— 客户端于是去连一个不存在的地址（必然失败）。
 * 所以先自己绑一个 `:0` 拿到系统给的端口，立刻关掉，再交给 ssh
 * （中间有极小的竞争窗口，但同一台机器的临时端口分配足够可靠；绑不上就抛，不猜）。
 */
export async function 挑本地端口(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port?: number } | null)?.port
      s.close(() => {
        if (typeof port === 'number' && port > 0) resolve(port)
        else reject(new Error('拿不到空闲端口'))
      })
    })
  })
}

/** 单次 /health 探测上限：端口接通但 HTTP 永不响应时，不能让一次 fetch 吃掉整个就绪预算。 */
export const HEALTH_PROBE_TIMEOUT_MS = 1_000
/** 就绪总预算（文档承诺 10s）。 */
export const READY_TIMEOUT_MS = 10_000

function 预算文本(ms: number): string {
  return ms >= 1000 ? `${String(ms / 1000)}s` : `${String(ms)}ms`
}

/**
 * 等隧道对面 `/health` 可用：每次探测都带 AbortSignal，超时取 `min(单次上限, 剩余总预算)`。
 * 半开隧道（TCP 能连、HTTP 不回）因此不会绕过总截止时间。
 */
export async function 等就绪(本地源: string, 总超时ms: number = READY_TIMEOUT_MS): Promise<void> {
  const 截止 = Date.now() + Math.max(1, 总超时ms)
  while (Date.now() < 截止) {
    const 剩余 = Math.max(1, 截止 - Date.now())
    const 控制器 = new AbortController()
    const 计时 = setTimeout(() => 控制器.abort(), Math.min(HEALTH_PROBE_TIMEOUT_MS, 剩余))
    try {
      const r = await fetch(`${本地源}/health`, { signal: 控制器.signal })
      // 无论成功失败都取消响应体：/health 只有状态有意义，不读 body；失败轮询更不能积累半开 socket。
      await r.body?.cancel().catch(() => undefined)
      if (r.ok) return
    } catch {
      // 超时/连接未就绪：继续等剩余预算
    } finally {
      clearTimeout(计时)
    }
    const 停顿 = Math.min(100, Math.max(0, 截止 - Date.now()))
    if (停顿 > 0) await new Promise((r) => setTimeout(r, 停顿))
  }
  throw new Error(`ssh 隧道 ${预算文本(总超时ms)} 内没起来（${本地源}/health 不可达）：检查 ssh 目标与远端端口`)
}

/**
 * 用 launch token 换 cookie。`/auth` 也必须有界：半开隧道可能熬过了 `/health` 却在认证阶段卡死。
 * 超时与等就绪共用剩余总预算（调用方传入），abort 后错误交给上层统一 SIGKILL 隧道。
 */
export async function 换cookie(本地源: string, 令牌: string, 超时ms: number = READY_TIMEOUT_MS): Promise<string | null> {
  const 控制器 = new AbortController()
  const 计时 = setTimeout(() => 控制器.abort(), Math.max(1, 超时ms))
  try {
    const r = await fetch(`${本地源}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 令牌 }),
      signal: 控制器.signal,
    })
    const cookie = r.ok ? 取会话cookie(r.headers.get('set-cookie')) : null
    // 只认状态与 set-cookie；body 不读，成功后也 cancel，避免留下未消费的响应流。
    await r.body?.cancel().catch(() => undefined)
    return cookie
  } catch (error) {
    if (控制器.signal.aborted) {
      throw new Error('ssh 隧道 /auth 未在剩余预算内响应：检查远端 daluo serve 是否卡住')
    }
    throw error
  } finally {
    clearTimeout(计时)
  }
}

/**
 * 造一个「连远端」的 host。返回的对象形状与本地 host 一致（`fetch` + `dispose`），
 * 所以窗口槽/协议处理器不用区分本地还是远端 —— 这是「本地只是客户端」的落点。
 */
export async function 造远程Host(依赖: 造远程Host依赖): Promise<远程Host> {
  const { 配置 } = 依赖
  // **必须是一个确定的端口**：ssh 不回报它给 `-L ...:0` 挑了什么（见 `挑本地端口` 的注释）
  const 本地端口 = 配置.本地端口 !== undefined && 配置.本地端口 > 0 ? 配置.本地端口 : await 挑本地端口()
  const 本地源 = `http://127.0.0.1:${String(本地端口)}`
  const 起进程 = 依赖.起进程 ?? ((cmd, args) => spawn(cmd, [...args], { stdio: 'ignore' }))
  // 必须把挑好的端口回填进配置再拼参数（第一版直接传原配置 ⇒ 参数里是 :0:）
  const 隧道 = 起进程(配置.ssh ?? 'ssh', 隧道参数({ ...配置, 本地端口 }))

  const 就绪总预算 = 依赖.就绪超时ms ?? READY_TIMEOUT_MS
  const 就绪起点 = Date.now()
  try {
    await (依赖.等就绪 ?? ((源: string) => 等就绪(源, 就绪总预算)))(本地源)
    const 剩余预算 = Math.max(1, 就绪总预算 - (Date.now() - 就绪起点))
    const cookie = await (依赖.换cookie ?? ((源: string, token: string) => 换cookie(源, token, 剩余预算)))(本地源, 配置.令牌)
    if (cookie === null) throw new Error('远端拒绝了 launch token（`/auth` 没给 cookie）：token 过期或抄错')

    let 已收: Promise<void> | undefined
    return {
      本地源,
      fetch: async (request: Request): Promise<Response> => {
        // 每个请求都带 cookie（远端按 cookie 认证；token 只用来换它一次）
        const 头 = new Headers(request.headers)
        头.set('cookie', cookie)
        const 有体 = request.method !== 'GET' && request.method !== 'HEAD'
        // **按字节转发**（`V-09` P2）：`request.text()` 会把图片/octet-stream 当文本解码（UTF-8 替换字符
        // ⇒ 字节损坏）。先读 `arrayBuffer` 再原样作为 body 发出去，content-type 随 headers 原样保留。
        const 体 = 有体 ? await request.arrayBuffer() : undefined
        return (依赖.转发fetch ?? fetch)(new Request(`${本地源}${new URL(request.url).pathname}${new URL(request.url).search}`, {
          method: request.method,
          headers: 头,
          ...(体 !== undefined ? { body: 体 } : {}),
        }))
      },
      dispose(): Promise<void> {
        if (已收 !== undefined) return 已收
        已收 = (async (): Promise<void> => {
          try {
            隧道.kill('SIGTERM')
          } catch {
            // 已经退了
          }
        })()
        return 已收
      },
    }
  } catch (error) {
    try {
      隧道.kill('SIGKILL')
    } catch {
      // 已经退了
    }
    throw error
  }
}
