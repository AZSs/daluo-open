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

import { LlmClient, loadLlmConfig, parsePlanModeEnv, sessionCompactBudget } from '@daluo/core'
import { createDaluoServer, resolveServeHost } from '@daluo/server'
import { loadDotEnv, parseProfileEnv } from './cli-shared.ts'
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
  /** 显式工作区根（`--cwd`）；没给 → `undefined`，由服务端按设置/默认决定。 */
  cwd?: string | undefined
  port: number
  host: string
  /** 长会话压缩预算（spec/compaction.md「窗口改由客户声明」）：缺省由 server 侧兜底 128k。 */
  compact?: { contextWindowTokens: number; keepMessages: number }
  /** 环境（供 `DALUO_PROFILE` 权限档 / `DALUO_PLAN_MODE` 计划模式档解析：与 chat/run 同源；缺省 danger-full + auto）。 */
  env?: Record<string, string | undefined>
}

/**
 * serve 入口的压缩预算（spec/compaction.md「窗口改由客户声明」）：
 * 与 run/chat/mcp 同一条接线——经 `sessionCompactBudget` 随客户声明的窗口缩放，
 * **不得**直用 `SESSION_COMPACT_BUDGET` 兜底（客户声明 1M 窗口时按 128k 压缩，
 * 正是「上一轮读进来下一轮被压掉」的事故类别）。
 */
export function serveCompactBudget(
  env: Record<string, string | undefined>,
): { contextWindowTokens: number; keepMessages: number } {
  return sessionCompactBudget(loadLlmConfig(env).contextWindowTokens, env)
}

/** 起服务（测试直接用它注入 mock llm，不碰凭据链）。 */
export async function startServeServer(
  input: StartServeInput,
): Promise<{ server: Server & { launchToken: string }; url: string; token: string }> {
  // 档位与 CLI 的 chat/run **同一来源**：`DALUO_PROFILE`（权限档）+ `DALUO_PLAN_MODE`（计划模式档）。
  // 低档（workspace/read-only）下副作用动作会走 ask ⇒ 审批通道才有触发源（guardian/审批 UI 都靠这条）。
  // 缺省 danger-full / auto = 全放行 + 不自动进计划模式（既有行为不变）。
  //
  // **计划模式档是 2026-09-18 补的**（此前只传了 profile）：不给 `planMode` ⇒ server 落回 `?? 'auto'`，
  // 于是「五入口同源接线」（spec/plan-mode.md 演进节）在 serve 这一口上等于没有——网页里没有开关、
  // env 也不认，用户**选不到**这个档（`DALUO_PROFILE` 认、它不认，同一类档位两套待遇）。
  // 触发条件是会话头那枚计划模式芯片：一枚显示「你选不到的状态」的芯片，要么永远不亮、要么是假的。
  const server = createDaluoServer({
    llm: input.llm,
    cwd: input.cwd, // = 工作区根（`--cwd` 显式给了才有；没给就交给服务端按设置/缺省决定）
    profile: parseProfileEnv(input.env ?? {}),
    planMode: parsePlanModeEnv(input.env ?? {}),
    ...(input.compact ? { compact: input.compact } : {}),
  })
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

/**
 * 停服务（SIGINT/SIGTERM 到达时走这里；测试直接用它验证关闭语义）。
 *
 * 为什么不能只 `server.close(cb)`：`/events` 是**永续 SSE 长连接**，浏览器还开着时那条连接
 * 既不结束也不空闲——close 的回调要等**所有**连接结束才触发，第一次 Ctrl+C 后进程会挂住。
 */
export function stopServeServer(server: Server): Promise<void> {
  // 先拆存量连接再 close：否则 SSE 永续连接让 close 回调永远不触发（Node ≥18.2，本仓 engines ≥22.18）
  server.closeAllConnections()
  return new Promise<void>((resolve) => {
    server.close(() => resolve())
  })
}

export interface ServeCommandInput {
  /** shell 的 cwd：**只**用来找 `.env` / 凭证这类「就地取材」的东西。 */
  cwd: string
  /**
   * 用户显式指定的工作区根（`--cwd <目录>`）；没给就 `undefined`——
   * 由服务端按「设置里上次选的项目 → process.cwd()」决定（spec/settings.md 决策 3 的修订）。
   * 为什么把两者分开：从前 `serve` 无条件把 shell cwd 当「显式目录」传下去，
   * 于是那条「显式优先」的决策被 CLI 自己架空，用户在界面里选的项目重启就丢。
   */
  workspaceRoot?: string | undefined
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
  // 压缩预算随客户声明的窗口缩放（spec/compaction.md）：所有入口（run/chat/mcp/serve）一律经 sessionCompactBudget 接线
  const compact = serveCompactBudget(merged)

  // `env: merged` —— 档位（DALUO_PROFILE）与凭证同一条取值链（.env < process.env < 用户配置 < 显式），
  // 与 chat/run 一致；少传它就到不了 policy，审批通道没有触发源（见 server 的 profile 选项注释）
  const { server, url, token } = await startServeServer({ llm, cwd: input.workspaceRoot, port, host, compact, env: merged })
  for (const line of serveStartupLines({ url, token })) console.log(line)

  await new Promise<void>((resolve) => {
    const stop = (): void => {
      resolve(stopServeServer(server))
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}
