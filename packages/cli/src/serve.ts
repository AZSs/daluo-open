/**
 * `daluo serve`：起本机 HTTP 载体（spec/web-transport.md）。
 *
 * 与 chat/tui 的差别：这里跑的是**长驻服务**，请求由外部（浏览器/桌面端）发起——
 * 所以它必须自己解决「谁能连、怎么授权」（围栏 + launch token 换 cookie），
 * 这两件都在 `@daluo/server` 的 seam 里（本文件只做：解析端口/host → 装配 llm → 起 → 打印启动行）。
 *
 * **不外传的部分**：host 钉死在 loopback（`resolveServeHost` 只接受 loopback，其它 fail loud）——
 * daluo 的 agent 能执行命令与写文件，对外开端口等于把 RCE 交给网络。
 */
import type { Server } from 'node:http'

import { LlmClient, loadLlmConfig } from '@daluo/core'
import { createDaluoServer, resolveServeHost } from '@daluo/server'
import { loadDotEnv } from './cli-shared.ts'
import { resolveLlmEnv } from './user-config.ts'

/** 缺省端口（与 b3-server 的 `DALUO_PORT` 约定一致）。 */
export const DEFAULT_SERVE_PORT = 3000

/** 解析监听端口：`daluo serve <port>` 优先，其次 `DALUO_PORT`，缺省 3000。非法 fail loud。 */
export function parseServePort(input: { argPort?: string | undefined; env: Record<string, string | undefined> }): number {
  const raw = input.argPort ?? input.env.DALUO_PORT
  if (raw === undefined || raw.trim() === '') return DEFAULT_SERVE_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`端口非法：'${raw}' —— 须为 0-65535 的整数（0 = 随机端口）`)
  }
  return port
}

/**
 * 启动行：**唯一**把 launch token 交给用户的地方（它只在本进程内有效、不落盘）。
 * 第二行是可直接粘进浏览器的一次性链接（GET /auth?token=… 会种 cookie 并跳回首页）。
 */
export function serveStartupLines(info: { url: string; token: string }): string[] {
  return [
    `daluo serve 已启动：${info.url}`,
    `在浏览器打开（一次即可，之后用 cookie）：${info.url}/auth?token=${info.token}`,
    `（只监听本机 loopback；launch token 仅本进程有效，重启即换）`,
  ]
}

export interface StartServeInput {
  llm: LlmClient
  cwd: string
  port: number
  host: string
}

/** 起服务（测试直接用它注入 mock llm，不碰凭据链）。 */
export async function startServeServer(
  input: StartServeInput,
): Promise<{ server: Server & { launchToken: string }; url: string; token: string }> {
  const server = createDaluoServer({ llm: input.llm, cwd: input.cwd })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(input.port, input.host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr !== null ? addr.port : input.port
  return {
    server,
    url: `http://${input.host}:${port}`,
    token: server.launchToken,
  }
}

export interface ServeCommandInput {
  cwd: string
  env: Record<string, string | undefined>
  /** 位置参数（`daluo serve 8080`）。 */
  argPort?: string | undefined
}

/**
 * 命令入口：解析 → 装配 llm（与 run/chat 同一条凭证链）→ 起 → 打印 → 常驻到 SIGINT。
 *
 * 为什么不复用 `setupSession`：那是**会话**装配（会建会话日志、装 policy/escalation），
 * 而 serve 是服务进程——每次 /chat 自己装配会话。这里只要 llm（与 mcp-agent 同一取法：
 * 凭证在**真正需要时**才要）。
 */
export async function runServeCommand(input: ServeCommandInput): Promise<void> {
  const port = parseServePort({ argPort: input.argPort, env: input.env })
  const host = resolveServeHost(input.env.DALUO_SERVE_HOST)
  // 凭证链（spec：首次体验批次2）：项目 .env < process.env < 用户配置。与 cli-shared 同源取法。
  const llmEnv = await resolveLlmEnv({ cwd: input.cwd, processEnv: { ...process.env, ...input.env } })
  const merged: Record<string, string | undefined> = {
    ...loadDotEnv(`${input.cwd}/.env`),
    ...process.env,
    ...llmEnv,
    ...input.env,
  }
  const llm = new LlmClient(loadLlmConfig(merged))

  const { server, url, token } = await startServeServer({ llm, cwd: input.cwd, port, host })
  for (const line of serveStartupLines({ url, token })) console.log(line)

  await new Promise<void>((resolve) => {
    const stop = (): void => {
      server.close(() => resolve())
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}
