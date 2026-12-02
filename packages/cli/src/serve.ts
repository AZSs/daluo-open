/**
 * `daluo web`（旧名 `daluo serve`）：起本机 HTTP 载体（spec/web-transport.md）。
 *
 * 与 chat/tui 的差别：这里跑的是**长驻服务**，请求由外部（浏览器/桌面端）发起——
 * 所以它必须自己解决「谁能连、怎么授权」（围栏 + launch token 换 cookie），
 * 这两件都在 `@daluo/server` 的 seam 里（本文件只做：解析端口/host → 装配 llm → 起 → 打印启动行）。
 *
 * **不外传的部分**：host 钉死在 loopback（`resolveServeHost` 只接受 loopback，其它 fail loud）——
 * daluo 的 agent 能执行命令与写文件，对外开端口等于把 RCE 交给网络。
 */
import type { Server } from 'node:http'

import { LlmClient, loadLlmConfig, parsePlanModeEnv, sessionCompactBudget, skillRootsFromEnv, 项目级忽略提示, type SkillRoot } from '@daluo/core'
import {
  createDaluoFetch,
  createDaluoServer,
  LOCAL_PRINCIPAL,
  resolvePublicTrust,
  resolveServeHost,
  type DaluoServerOptions,
  type PublicTrustPolicy,
  type Verified,
  type WorkspaceRootSource,
} from '@daluo/server'
import { 收孤儿 } from '@daluo/core/internal'
import { 压缩设置读数, type 压缩设置来源 } from './compact-settings.ts'
import { parseProfileEnv } from './cli-shared.ts'
import { 读项目env } from './project-env.ts'
import { 未识别旋钮出声 } from './knob-notice.ts'
import { resolveLlmEnv } from './user-config.ts'
import { cliVersion } from './version.ts'

/** 缺省端口（与 b3-server 的 `DALUO_PORT` 约定一致）。 */
export const DEFAULT_SERVE_PORT = 3000

/**
 * 对外模式下 `DALUO_SERVE_TOKEN` 的最短长度（spec/web-transport.md §8）。
 *
 * 为什么要有下限：它就是那个唯一的口令——弱口令等于没有闸，而"没有闸"在这一层等于 RCE 外流。
 * 32 与 launch token 自身的尺寸（32 字节）无关，只是"人编得出来、又没法猜"的线：
 * 别写 `daluo` 或 `123456`。
 */
export const MIN_SERVE_TOKEN_LENGTH = 32

/**
 * 解析对外模式的固定 token（`policy` = 对外模式的声明，没给 = 本机）。
 *
 * - **本机形态逐字不变**：未声明 → `undefined`（缺省＝进程内随机生成，启动行给本机用户看）。
 * - **对外模式下未声明 ⇒ fail loud**（2026-12-02 下游审查 issue #1，`postmortem/0017-repro-issue1-before.txt`）：
 *   此前只防住了「过短」，没防住「压根没设」——服务改用进程内随机生成的那枚，而它只打印在本机启动行：
 *   云端**没有那个终端**（服务起得来、但没人进得去：`/health` 200、业务调用一律 401，可用凭据只在 stdout
 *   一行、重启即换，启动行还自称「token 来自 DALUO_SERVE_TOKEN」）。与 `resolveServeHost(raw, trust)` 那条
 *   「非 loopback 必须先声明公开源」同级：**两个旋钮是一对，半套声明在启动时抛**，不留悬案。
 *
 * 校验留在命令层（`runServeCommand`）、不进 seam：嵌入方起了对外模式的服务却不给 `launchToken`
 * 是正当用法（它自己从句柄的 `server.launchToken` 取，再按产品的方式交给用户，见 `StartServeInput.launchToken`）。
 */
export function resolveServeToken(raw: string | undefined, policy?: PublicTrustPolicy | undefined): string | undefined {
  const value = raw?.trim() ?? ''
  if (value === '') {
    if (policy !== undefined) {
      throw new Error(
        'DALUO_SERVE_TOKEN 未声明：已声明 DALUO_SERVE_PUBLIC_ORIGIN（对外模式）就必须同时给 DALUO_SERVE_TOKEN'
        + `（≥ ${MIN_SERVE_TOKEN_LENGTH} 字符）——缺省那枚 token 是进程内随机的、只打印在本机启动行，云端没有那个终端`
        + '（服务起得来、但没人进得去；spec/web-transport.md §8）',
      )
    }
    return undefined
  }
  if (value.length < MIN_SERVE_TOKEN_LENGTH) {
    throw new Error(
      `DALUO_SERVE_TOKEN 过短：${value.length} < ${MIN_SERVE_TOKEN_LENGTH} —— 它是唯一的凭据，`
      + '弱口令等于没有闸（spec/web-transport.md §8）',
    )
  }
  return value
}

/**
 * 解析监听端口：`daluo web <port>` > `DALUO_PORT` > `PORT` > 3000。非法 fail loud。
 *
 * `PORT` 是**云平台约定**（spec/web-transport.md §8）：平台只注入 `PORT` 一个变量，
 * 不认它就起不来——而"起不来"在托管场景里表现为健康检查超时，不是一句能看懂的报错。
 * 优先级留在 `DALUO_PORT` 之后：本机既有约定不变，`PORT` 只在没人声明时兜底
 * （`PORT` 是很多工具都会设的通用名字，让它盖掉 daluo 自己的变量是反的）。
 */
export function parseServePort(input: { argPort?: string | undefined; env: Record<string, string | undefined> }): number {
  const raw = input.argPort ?? input.env.DALUO_PORT ?? input.env.PORT
  if (raw === undefined || raw.trim() === '') return DEFAULT_SERVE_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`端口非法：'${raw}' —— 须为 0-65535 的整数（0 = 随机端口）`)
  }
  return port
}

/**
 * 「工作区根」那一行的来源说明（issue #8）。**启动行不许说谎**：继承自设置那一档要把「不是进程 cwd」说出来
 * ——容器里配置目录一旦持久化/共享，根会跟着漂到上次那个工作区，操作员只有这一行可对照。
 */
const 工作根来源说明: Record<WorkspaceRootSource, string> = {
  cwd: '--cwd 显式指定',
  settings: '来自设置里上次打开的项目，不是进程 cwd——要钉死请传 --cwd',
  process: '进程 cwd',
  switched: '本次运行中经 /workspace 切换',
}

/**
 * 启动行：**唯一**把 launch token 交给用户的地方（它只在本进程内有效、不落盘）。
 * 第二行是可直接粘进浏览器的一次性链接（GET /auth?token=… 会种 cookie 并跳回首页）。
 *
 * `external: true`（spec/web-transport.md §8）时换掉最后一行：本机那句「只监听 loopback」
 * 在对外模式下是假的——**启动行不许说谎**（它是操作员唯一能照着做的依据）。
 *
 * `workspace`（issue #8，2026-12-02）：给了就**末尾多一行**「工作区根：<路径>（<来源>）」。放末尾、不动前面
 * 几行的位置；不给就不多这一行（嵌入方 / 桌面宿主自己决定怎么报，不替它们刷屏）。
 */
export function serveStartupLines(info: {
  url: string
  token: string
  external?: boolean
  localOpen?: boolean
  /** 用户敲的命令名（`web` / `serve`）：启动行要跟着它，别敲 web 却自称 serve。 */
  命令名?: 'web' | 'serve'
  /** 当前工作区根及它的来源（`server.workspaceRoot()` / `server.workspaceRootSource()`）。 */
  workspace?: { root: string; source: WorkspaceRootSource }
  /** 受信的浏览器源（`trust.apiOrigins`，`spec/web-transport-api-plane.md`）：对外模式下打一行 API 面说明。 */
  apiOrigins?: readonly string[]
  /** 全部公开源（`trust.origins`，`spec/web-transport-public-deploy.md`）：声明了多个时多一行列全。 */
  publicOrigins?: readonly string[]
}): string[] {
  const 命令名 = info.命令名 ?? 'web'
  const lines: string[] = []
  if (info.localOpen === true) {
    // 本机免 token（2026-11-03 用户口径）：loopback + 未声明 DALUO_SERVE_TOKEN = 直接打开就能用，
    // 不再让本机用户先复制一枚一次性链接。想在本机也上闸就设 DALUO_SERVE_TOKEN（回到 token 流程）。
    lines.push(
      `daluo ${命令名} 已启动：${info.url}`,
      `直接在浏览器打开：${info.url}（本机 loopback，免 token；设 DALUO_SERVE_TOKEN 可开启 token 校验）`,
    )
  } else {
    lines.push(
      `daluo ${命令名} 已启动：${info.url}`,
      `在浏览器打开（一次即可，之后用 cookie）：${info.url}/auth?token=${info.token}`,
    )
    lines.push(
      info.external === true
        ? '（对外模式：围栏只认声明的公开源；token 来自 DALUO_SERVE_TOKEN）'
        : '（只监听本机 loopback；launch token 仅本进程有效，重启即换）',
    )
  }
  // 多个公开源（spec/web-transport-public-deploy.md）：启动行不许说谎——操作员要知道这个进程以哪几个域名对外
  if (info.external === true && info.publicOrigins !== undefined && info.publicOrigins.length > 1) {
    lines.push(`对外公开源（全部）：${info.publicOrigins.join('、')}（启动行链接用主源）`)
  }
  // API 面（spec/web-transport-api-plane.md）：只有对外模式才有；本机形态没有公开源，传了受信源也不刷这一行
  if (info.external === true && info.apiOrigins !== undefined && info.apiOrigins.length > 0) {
    lines.push(`跨源 API 面（只认 Bearer、不认 cookie）：${info.apiOrigins.join('、')}`)
  }
  if (info.workspace !== undefined) {
    lines.push(`工作区根：${info.workspace.root}（${工作根来源说明[info.workspace.source]}）`)
  }
  return lines
}

export interface StartServeInput {
  llm: LlmClient
  /** 显式工作区根（`--cwd`）；没给 → `undefined`，由服务端按设置/默认决定。 */
  cwd?: string | undefined
  port: number
  host: string
  /** 长会话压缩预算（spec/compaction.md「窗口改由客户声明」）：缺省由 server 侧兜底 128k。 */
  compact?: { contextWindowTokens: number; keepMessages: number }
  /**
   * 宿主合成的环境（`.env < process.env < 用户配置 < 显式`，`runServeCommand` 算好传进来）。
   *
   * 两类用途：①档位（`DALUO_PROFILE` 权限档 / `DALUO_PLAN_MODE` 计划模式档）在这里就地解析；
   * ②**整份透传给 `createDaluoServer` 的 `env`** —— 工具/插件/CUA/LSP/检索索引（`DALUO_MCP_SERVERS` /
   * `DALUO_PLUGINS_FILE` / `DALUO_LSP_SERVERS` / `DALUO_SEARCH_INDEX`）、目标模式、不变量、自动召回
   * 都从那一份读。不传 = `process.env`（与改动前逐字相同；但那意味着只写在 `.env` / 用户配置里的
   * 值在 HTTP 面静默无效，见 `spec/web-transport.md` §8）。
   */
  env?: Record<string, string | undefined>
  /**
   * 信任围栏策略（spec/web-transport.md §8 对外模式）：不传 = 本机（缺省行为逐字不变）。
   * 与 `host` 是**一对**——`resolveServeHost(raw, trust)` 只在有策略时才放行非 loopback。
   */
  trust?: PublicTrustPolicy
  /** 固定 launch token（对外模式从 env 注入；不传 = 进程内随机生成）。 */
  launchToken?: string
  /**
   * 额外技能发现根（`R15`）。**不传 = HTTP 会话里一个技能都没有**——这是 server 的既定口径
   * （`server-options.ts`：缺省什么都不传 = 现状，不去偷偷扫用户的 home）。
   *
   * 由 `runServeCommand` 从 `DALUO_SKILL_ROOTS` 解析出来传下去，与 `run` / `chat` / `tui`
   * 同一条取值链。此前 serve **压根不传**（全文件没有 `skill` 这个词）⇒ 同一个 env 在
   * `daluo run` 生效、在 `daluo serve` 静默无效，同一类配置两个入口两套待遇 ——
   * 与 planMode 那次是同一个形状（见 `startServeServer` 里的注释）。
   * 技能根会自动并入 `readOnlyRoots`（`R16`），不必单独给。
   */
  skillRoots?: readonly SkillRoot[]
  /**
   * 本机免 token（本机 loopback 且未声明 `DALUO_SERVE_TOKEN` 时的缺省形态）：
   * 验证器直接给 `LOCAL_PRINCIPAL`（`via: 'local'`），不再要求 `/auth` 换 cookie。
   *
   * 只在本机 loopback 下允许——装配方给这个开关的同时是否给了 `trust` 由 `runServeCommand` 把关；
   * seam 层不猜，传了就是本机免 token。
   */
  localOpen?: boolean
  /**
   * 前端产物目录覆盖（`spec/web-desktop-shell.md` AC-7）：桌面端把 `ui-web` 摆在应用资源里。
   * 不给 = `resolveWebDir()` 的源码态/打包态分档（与 `daluo web` 逐字相同）。
   */
  webDir?: string
}

/**
 * serve 入口的压缩预算（spec/compaction.md「窗口改由客户声明」）：
 * 与 run/chat/mcp 同一条接线——经 `sessionCompactBudget` 随客户声明的窗口缩放，
 * **不得**直用 `SESSION_COMPACT_BUDGET` 兜底（客户声明 1M 窗口时按 128k 压缩，
 * 正是「上一轮读进来下一轮被压掉」的事故类别）。
 *
 * 返回类型用 `ReturnType<typeof sessionCompactBudget>` 而不是手抄字段表：手抄会**漂**
 * ——本函数上一版就漏了 `reserveOutputTokens` / `bufferTokens`（`P1-29`），而
 * 错误消息里的那句「声明窄了不等于运行时没有那几个字段，只会让下一个读它的壳**以为没有**」
 * 说的正是同一个坑：**壳读类型声明来推断能力**，声明窄了能力就相当于不存在。
 */
export function serveCompactBudget(
  env: Record<string, string | undefined>,
  来源?: 压缩设置来源,
): ReturnType<typeof sessionCompactBudget> {
  // **设置也要认**（`P1-29` 收官）：此前只吃 env ⇒ 用户在 `settings.json` 里设的 `compaction.*`
  // 在这个入口**静默无效**（TUI 早吃、serve 不吃 ⇒ 同一个旋钮两个入口表现不同，见 `compact-settings.ts`）。
  // 给了 `cwd` 才合并项目级（白名单里的那五个 `compaction.*`），没给 = 只认用户级。
  return sessionCompactBudget(loadLlmConfig(env).contextWindowTokens, env, 压缩设置读数(来源).values)
}


/**
 * serve 侧的装配选项（**不建 server、不 listen**）：`daluo web` 与桌面宿主共用这一份。
 *
 * 为什么抽出来：桌面端（`spec/web-desktop-shell.md` 决策 5）要的是同一个 `createDaluoFetch` 句柄，
 * 而不是再拼一遍 LLM/档位/技能根——复制必然 drift，本仓已有「同一旋钮两个入口两套待遇」的事故
 * （`spec/plan-mode.md` 演进节）。
 */
export function serveServerOptions(input: StartServeInput): DaluoServerOptions {
  return {
    llm: input.llm,
    // = 工作区根（`--cwd` 显式给了才有；没给就交给服务端按设置/缺省决定）
    cwd: input.cwd,
    // 页脚版本 = 用户装的 `daluo` 命令版本（不是 server 包自己的）
    version: cliVersion(),
    // 档位与 CLI 的 chat/run 同一来源：`DALUO_PROFILE`（权限档）+ `DALUO_PLAN_MODE`（计划模式档）。
    // 不给 planMode ⇒ server 落回 auto，网页里那枚计划模式芯片就永远选不到（spec/plan-mode.md 演进节）。
    profile: parseProfileEnv(input.env ?? {}),
    planMode: parsePlanModeEnv(input.env ?? {}),
    // 配置面 env：工具/插件/CUA/LSP/检索索引、目标模式、不变量、自动召回都从这份读。不传它的话，
    // 只写在 `.env` 里的 DALUO_MCP_SERVERS / DALUO_PLUGINS_FILE 在 HTTP 面会静默无效。
    ...(input.env !== undefined ? { env: input.env } : {}),
    ...(input.compact ? { compact: input.compact } : {}),
    // 技能根（R15）：不给 = 不装技能，与 server 的既定口径一致（它不会自己去扫用户 home）。
    ...(input.skillRoots && input.skillRoots.length > 0 ? { skillRoots: input.skillRoots } : {}),
    // 对外模式（spec/web-transport.md §8）——两条都是显式声明才生效的，不传即本机形态
    ...(input.trust ? { trust: input.trust } : {}),
    ...(input.launchToken ? { launchToken: input.launchToken } : {}),
    // 本机免 token：验证器不认凭证，直接给本机操作员身份（桌面载体用这条）
    ...(input.localOpen === true ? { verifier: (): Verified => ({ principal: LOCAL_PRINCIPAL, via: 'local' }) } : {}),
    ...(input.webDir !== undefined ? { webDir: input.webDir } : {}),
  }
}

/** serve 的运行态（凭证链 + env 合并 + 压缩预算 + 技能根），**不建 server**。 */
export interface ServeRuntime {
  merged: Record<string, string | undefined>
  llm: LlmClient
  compact: ReturnType<typeof serveCompactBudget>
  skillRoots: readonly SkillRoot[]
}

/**
 * 解析 serve 运行态：`daluo web` 与桌面宿主同源（档位/凭证/预算两端必须一致）。
 * 告警走 `报`（缺省 stderr）——桌面端会把它改到应用日志，不污染 stdout。
 */
export async function resolveServeRuntime(input: {
  cwd: string
  workspaceRoot?: string | undefined
  env: Record<string, string | undefined>
  命令名?: 'web' | 'serve'
  报?: (line: string) => void
}): Promise<ServeRuntime> {
  const 命令名 = input.命令名 ?? 'web'
  const 报 = input.报 ?? ((line: string): void => { process.stderr.write(`${line}\n`) })
  // 凭证链（spec：首次体验批次2）：项目 .env < process.env < 用户配置。与 cli-shared 同源取法。
  const llmEnv = await resolveLlmEnv({ cwd: input.cwd, processEnv: { ...process.env, ...input.env } })
  // 项目 .env 不许开危险模式（issue #54）——serve 是长驻进程入口，与 setupSession 同一条信任边界。
  const 项目env = 读项目env(`${input.cwd}/.env`, 报)
  const merged: Record<string, string | undefined> = {
    ...项目env.env,
    ...process.env,
    ...llmEnv,
    ...input.env,
  }
  const llm = new LlmClient(loadLlmConfig(merged))
  // 压缩预算随客户声明的窗口缩放（spec/compaction.md）：所有入口一律经 sessionCompactBudget 接线；
  // 设置（用户级 + 项目级 compaction.*）也在这里进来，与 TUI 同一份合并读。
  const 压缩设置 = 压缩设置读数({ cwd: input.workspaceRoot })
  const 压缩忽略 = 项目级忽略提示(压缩设置.被忽略)
  if (压缩忽略 !== undefined) 报(`daluo ${命令名}: ${压缩忽略}`)
  // 未识别的 DALUO_*（issue #45）：读 merged 而不是 process.env——.env 里写错的名字同样要报。
  未识别旋钮出声((line) => 报(`daluo ${命令名}: ${line}`), merged)
  const compact = serveCompactBudget(merged, { cwd: input.workspaceRoot })
  // 技能根（R15）：与 run/chat/tui 同一个 env、同一份解析（只认绝对路径）。
  const 技能根 = skillRootsFromEnv(merged)
  return { merged, llm, compact, skillRoots: 技能根 }
}

/** 起服务（测试直接用它注入 mock llm，不碰凭据链）。 */
export async function startServeServer(
  input: StartServeInput,
): Promise<{ server: ReturnType<typeof createDaluoServer>; url: string; token: string }> {
  /**
   * **serve 也收一次孤儿**（issue #64）：长驻入口此前从不调收尸 ⇒ 共享的子进程账本只积不清，
   * 重启后若只起 serve（不起 CLI）旧孤儿永远没人收。与 CLI 的「下次启动先收尸」是同一个动作、
   * 同一本账（`spec/orphan-reaper.md`）；幂等、失败不拦启动（账本是备忘，不是真相）。
   */
  if (input.cwd !== undefined && input.cwd !== '') {
    void 收孤儿(input.cwd, { on收: (行) => process.stderr.write(`${行}\n`) }).catch(() => undefined)
  }
  // 档位与 CLI 的 chat/run **同一来源**：`DALUO_PROFILE`（权限档）+ `DALUO_PLAN_MODE`（计划模式档）。
  // 低档（workspace/read-only）下副作用动作会走 ask ⇒ 审批通道才有触发源（guardian/审批 UI 都靠这条）。
  // 缺省 danger-full / auto = 全放行 + 不自动进计划模式（既有行为不变）。
  //
  // **计划模式档是 2026-09-18 补的**（此前只传了 profile）：不给 `planMode` ⇒ server 落回 `?? 'auto'`，
  // 于是「五入口同源接线」（spec/plan-mode.md 演进节）在 serve 这一口上等于没有——网页里没有开关、
  // env 也不认，用户**选不到**这个档（`DALUO_PROFILE` 认、它不认，同一类档位两套待遇）。
  // 触发条件是会话头那枚计划模式芯片：一枚显示「你选不到的状态」的芯片，要么永远不亮、要么是假的。
  const server = createDaluoServer(serveServerOptions(input))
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
export async function stopServeServer(server: Server & { dispose?: () => Promise<void> }): Promise<void> {
  // 先拆存量连接再 close：否则 SSE 永续连接让 close 回调永远不触发（Node ≥18.2，本仓 engines ≥22.18）
  server.closeAllConnections()
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
  })
  // close 事件里的资源收口是 fire-and-forget；**SIGINT 这条路上必须等它**，
  // 否则进程退出比「插件 spawn 的子进程收到 SIGTERM」更快（2026-11-02 真跑暴露的孤儿进程）。
  await server.dispose?.()
}

/**
 * **收尾兜底**（2026-11-26 真机观察）：`stopServeServer` 已经 await 过 close + dispose 之后，
 * 进程理论上该自己退（事件循环空了）。但那晚有一个实例**放了锁、关了端口、却活了 2.5 分钟**，
 * 第二次 SIGTERM 才退——四次复现（干净 / 带 POPO 长连接 / 挂 SSE / 挂插件）都 2s 内退出，
 * **根因没找到**。与其赌它不再发生，不如把它变成**自解释且一定退得掉**：
 *
 * - 收尾完成后看一眼还有哪些活动资源（`process.getActiveResourcesInfo()`）；
 * - 有 ⇒ 打一行诊断（点名种类与条数），挂一个**已 unref** 的宽限定时器强制退出；
 * - 没有 ⇒ 什么也不做（自然退出，零噪音）。
 *
 * 为什么用 `unref` 的定时器：它自己**不**让事件循环存活——所以「事件循环已经空了」时它永远不会
 * 触发（进程自然退出）；只有别的句柄还吊着时才醒来。等于「只在真卡住时兜底」。
 *
 * @returns 是否挂了兜底（判据靠它，不必真等 2 秒）
 */
export function 收尾兜底(input: {
  剩余资源: readonly string[]
  宽限ms: number
  报: (line: string) => void
  退出: (code: number) => void
  定时?: (fn: () => void, ms: number) => { unref?: () => void }
}): boolean {
  if (input.剩余资源.length === 0) return false
  const 计数 = new Map<string, number>()
  for (const name of input.剩余资源) 计数.set(name, (计数.get(name) ?? 0) + 1)
  const 摘要 = [...计数.entries()].map(([name, n]) => (n === 1 ? name : `${name}×${String(n)}`)).join(' · ')
  const 定时 = input.定时 ?? ((fn: () => void, ms: number): { unref?: () => void } => setTimeout(fn, ms))
  /**
   * **诊断只在真卡住时才打**（第一版打在收尾之后，结果每次 Ctrl+C 都刷一行——实测：正常退出时
   * 收尾后确实还挂着 `TCPServerWrap · TCPSocketWrap · Immediate`，但它们会在 1s 内自己释放）。
   * 挪进定时器回调 ⇒ 正常退出零噪音，真卡住时那行才出现（且点名是什么吊着）。
   */
  const 句柄 = 定时(() => {
    input.报(`[shutdown] 收尾已完成 ${String(input.宽限ms)}ms 仍未退出（剩余 ${String(input.剩余资源.length)} 个句柄：${摘要}）——强制退出`)
    input.退出(0)
  }, input.宽限ms)
  句柄.unref?.()
  return true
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
  /** 位置参数（`daluo web 8080`）。 */
  argPort?: string | undefined
  /**
   * **用户敲的那个命令名**（`web` / `serve`）：启动行与 stderr 前缀都用它。
   *
   * 为什么要传进来（第一轮审查 P1）：敲 `daluo web` 却看到产品自称「daluo serve 已启动」，
   * 与「web 是主名」自相矛盾。缺省 `web`（判据/嵌入方不必都传）。
   */
  命令名?: 'web' | 'serve'
}

/**
 * 命令入口：解析 → 装配 llm（与 run/chat 同一条凭证链）→ 起 → 打印 → 常驻到 SIGINT。
 *
 * 为什么不复用 `setupSession`：那是**会话**装配（会建会话日志、装 policy/escalation），
 * 而 serve 是服务进程——每次 /chat 自己装配会话。这里只要 llm（与 mcp-agent 同一取法：
 * 凭证在**真正需要时**才要）。
 */
export async function runServeCommand(input: ServeCommandInput): Promise<void> {
  const 命令名 = input.命令名 ?? 'web'
  const runtime = await resolveServeRuntime({
    cwd: input.cwd,
    ...(input.workspaceRoot !== undefined ? { workspaceRoot: input.workspaceRoot } : {}),
    env: input.env,
    命令名,
  })
  const { merged, llm, compact, skillRoots: 技能根 } = runtime

  // **载体配置与档位走同一条取值链**（2026-09-20 统一，spec/web-transport.md §8）：
  // 端口/host/公开源/token 一律从 `merged` 读，不再只认 `input.env`。
  // 为什么必须这样：托管平台没有 env 传参入口，`.env` 是**唯一**能声明这些值的地方——
  // 只认 `input.env` 的话，那个部署形态里这些旋钮**一个都拧不动**（而报错还只是"端口不对"）。
  const port = parseServePort({ argPort: input.argPort, env: merged })
  const trust = resolvePublicTrust({
    origin: merged.DALUO_SERVE_PUBLIC_ORIGIN,
    hostSuffix: merged.DALUO_SERVE_TRUST_HOST_SUFFIX,
    // 受信的浏览器源（API 面，spec/web-transport-api-plane.md）：与另两个旋钮同一条取值链、同一处 fail loud
    apiOrigins: merged.DALUO_SERVE_TRUSTED_ORIGINS,
  })
  const host = resolveServeHost(merged.DALUO_SERVE_HOST, trust)
  // token 与公开源是**一对**：声明了对外模式就必须同时给 token（否则启动时抛，见 `resolveServeToken`）
  const launchToken = resolveServeToken(merged.DALUO_SERVE_TOKEN, trust)
  // 本机免 token：只绑 loopback、没声明对外公开源、也没设 token ⇒ 直接打开就能用（2026-11-03 用户口径）。
  // 设了 DALUO_SERVE_TOKEN 仍回到 token 流程（想在本机也上闸的人有开关）。
  const localOpen = trust === undefined && launchToken === undefined

  // `env: merged` —— 档位（DALUO_PROFILE）与凭证同一条取值链（.env < process.env < 用户配置 < 显式），
  // 与 chat/run 一致；少传它就到不了 policy，审批通道没有触发源（见 server 的 profile 选项注释）
  const started = await startServeServer({
    llm,
    cwd: input.workspaceRoot,
    port,
    host,
    compact,
    env: merged,
    ...(技能根.length > 0 ? { skillRoots: 技能根 } : {}),
    ...(trust ? { trust } : {}),
    ...(launchToken ? { launchToken } : {}),
    ...(localOpen ? { localOpen } : {}),
  })
  const { server, url, token } = started
  // 对外模式下**显示公开源**：打印 `http://0.0.0.0:PORT` 对操作员没有任何用（他打不开那个地址），
  // 而启动行是他唯一能照着做的事（第二行那个链接就是入口）。
  for (const line of serveStartupLines({
    url: trust?.origin ?? url,
    token,
    命令名,
    external: trust !== undefined,
    localOpen,
    // 多个公开源（spec/web-transport-public-deploy.md）：列全
    ...(trust !== undefined && trust.origins !== undefined && trust.origins.length > 1 ? { publicOrigins: trust.origins } : {}),
    // API 面（受信浏览器源，只认 Bearer）：启动行不许说谎——声明了什么就印什么
    ...(trust?.apiOrigins !== undefined && trust.apiOrigins.length > 0 ? { apiOrigins: trust.apiOrigins } : {}),
    // **工作根及其来源**（2026-12-02 下游审查 issue #8，`postmortem/0017`）：不传 `--cwd` 时根可能是
    // 「设置里上次的项目」而不是进程 cwd——此前没有任何一行输出说明这点，容器里配置目录一持久化，
    // 重启后整个会话目录就跟着漂。句柄报什么就印什么，不在这里另算一份（两份必然漂）。
    workspace: { root: server.workspaceRoot(), source: server.workspaceRootSource() },
  })) {
    console.log(line)
  }

  await new Promise<void>((resolve) => {
    const stop = (): void => {
      resolve(stopServeServer(server))
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  // 收尾兜底（见 `收尾兜底` 的注释：一次没复现出来的「SIGTERM 后不退」）
  收尾兜底({
    剩余资源: process.getActiveResourcesInfo(),
    宽限ms: 2_000,
    报: (line) => process.stderr.write(`${line}\n`),
    退出: (code) => process.exit(code),
  })
}
