/**
 * @daluo/server：HTTP 壳（spec/b3-server.md）+ **传输载体**（spec/web-transport.md）。
 *
 * 两层：
 * - `createDaluoFetch(opts)` —— **载体无关的 seam**：`Request → Response`。所有路由写在这里，
 *   不认识 node:http。桌面端将来挂自定义协议/帧管道时复用全部上层（dsh 桌面端就是换载体）。
 * - `createDaluoServer(opts)` —— node:http 适配器，只是把 IncomingMessage 转成 Request、把 Response 写回。
 *
 * 每个请求先过两关（spec/web-transport.md §2/§3）：**信任围栏**（Host 必须 loopback、Origin 同源、
 * 拒 `Sec-Fetch-Site: cross-site`）→ **会话 cookie**（`/auth` 用 launch token 换，`/health` 与 `/auth` 除外）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join, basename, sep } from 'node:path'
import { tmpdir } from 'node:os'

import { applicationRoots, launchDetached, launchSpecFor, listApplications } from './open-external.ts'
import { randomBytes, timingSafeEqual } from 'node:crypto'

import {
  AgentRunner, assembleDecisionContext, createBuiltinCommandRegistry, mergeTools,
  assembleTools, toolResultsDirOf, DEFAULT_SESSION_BUDGET, SESSION_COMPACT_BUDGET,
  EventLog,
  clampFontSize,
  loadSettingsSync,
  normalizeGoalMode,
  normalizeProcessDisplay,
  normalizeSessionOrder,
  normalizeSendWhileBusy,
  normalizeTheme,
  searchSessions,
  sessionTitleOf,
  SETTING_UI_FONT_SIZE,
  SETTING_UI_GOAL_MODE,
  SETTING_UI_PROCESS_DISPLAY,
  SETTING_UI_SESSION_ORDER,
  SETTING_UI_SEND_WHILE_BUSY,
  SETTING_UI_THEME,
} from '@daluo/core'
// 内部实现面（诊断探针/守卫）——不是 SDK 契约（spec/sdk-surface.md）
import { daluoDirOf } from '@daluo/core'
import { LifecycleUserError, editInput, enqueueInput, forkSession, makeNewSessionLogFile, pendingInputs, removeInput, renameSession, requeueInput, selfContainedBoundaries, setArchived } from '@daluo/core/internal'
import { isWithinDir, liveWriterPid, writerBusyMessage } from '@daluo/core/internal'
import type { DiagnosticsProbeFn } from '@daluo/core/internal'
import { Context } from '@daluo/cordis'
import { buildTrajectory, createAskChannel, type AskChannel } from '@daluo/core/internal'
import { UI_JS, uiHtml } from './ui.ts'
import { themeStyleTag } from './theme.ts'
import { homedir } from 'node:os'
import { TerminalRegistry, readGitDiff, readGitFacts, type TerminalSignal } from '@daluo/core'
import type { PolicyProfile } from '@daluo/core'
import type { AskQuestion } from '@daluo/core/internal'
import { HEARTBEAT_FRAME, HEARTBEAT_MS, RESET_FRAME, followSession, resolveSessionFile } from './events.ts'
import { fileErrorStatus, listWorkspace, readWorkspaceText, resolveWorkspacePath, statWorkspaceVersion } from './files.ts'
import { backgroundRegistry } from '@daluo/core/internal'
import { feedbackEntries, recordFeedback, retractFeedback } from '@daluo/core/internal'
import { activeProvider, configFilePath, loadUserConfig, providerNameOf, saveUserConfig, userConfigDir } from '@daluo/core/internal'
import {
  listChildDirs,
  pickerRoots,
  projectNameOf,
  realpathOrUndefined,
  resolvePickableDir,
} from './project.ts'
import { REFERENCE_PROMPT, listCandidates } from './refs.ts'
import type { LlmClient, Tool, MemoryStores, ToolAssembly } from '@daluo/core'
import type { SessionIndex } from '@daluo/core'
import type { DecisionAssembly } from '@daluo/core'
import { PluginUiNotFoundError, PluginUiValueError } from '@daluo/core'
import {
  WorkspaceLog,
  findWorkspaceByRoot,
  globalSettingsFile,
  goalModeFromEnv,
  globalWorkspaceRegistryFile,
  loadSettings,
  saveSettings,
  setSetting,
  stringListSetting,
  stringSetting,
  SETTING_ACTIVE_WORKSPACE_ROOT,
  SETTING_PICKER_ROOTS,
  SETTING_MODEL_DEFAULT,
  SETTING_MODELS_KNOWN,
} from '@daluo/core/internal'

import {
  DEFAULT_SESSION_TTL_MS,
  SESSION_COOKIE,
  evaluateTrust,
  newLaunchToken,
  parseCookies,
  signSession,
  verifySession,
} from './trust.ts'

// 传输原语作为**包面**导出：CLI 的 `daluo serve` 要 `resolveServeHost`、嵌入方要自己挂载体时
// 要 `evaluateTrust`/cookie 原语——它们是 spec/web-transport.md 的公开判据，不是内部细节。
export * from './trust.ts'

/** 请求体上限（本机服务的硬化：防一个本机进程用超大 body 把内存吃满）。 */
const MAX_BODY_BYTES = 1024 * 1024

export interface ChatRequest {
  prompt: string
  /** 流式（spec/streaming.md 演进节）：页面发 true，增量经 `/live` 出；缺省 false（不改既有 API 行为）。 */
  stream?: boolean
  sessionId?: string
  logFile?: string
}

/** `/answer` 的请求体（spec/ask-channel.md 决策 3）：对一条 `ask/requested` 作答。 */
export interface AnswerRequest {
  /** 会话文件名（与 `/events` 的 `session` 同一条路径门）。 */
  session: string
  /** 待应答项 id（从 `/events` 的 `ask/requested` 里取）。 */
  id: string
  /** kind=permission：是否放行。 */
  allow?: boolean
  /** kind=question：自由文本答案与选中的 label。 */
  answer?: string
  selected?: string[]
}

export interface DaluoServerOptions {
  llm: LlmClient
  /** 会话落盘目录基准（缺省 process.cwd()——同 CLI 的 .daluo/sessions 约定）。 */
  cwd?: string
  /**
   * 用户级配置目录（`<configHome>/config.json` 放着凭证；缺省按 XDG 规则推）。
   * **测试必须注入这个**：不注入时会落到 `$HOME/.config/daluo` = **用户真实的凭证文件**
   * （判据会把它覆盖掉，而且全程全绿——同 `ResolveLlmEnvInput.configHome` 的先例）。
   */
  configHome?: string
  /** 工具集（缺省 daluoTools + 记忆 + session_search，对齐 CLI assembleTools）。 */
  tools?: readonly Tool[]
  /**
   * write/edit 后置诊断 probe（spec/c3-lsp.md 演进）：注入接缝——库不读 env，宿主用
   * createLspAssembly(configs).probe 生成后传入。生命周期归调用方（建议 server 'close' 时关）。
   */
  afterEditDiag?: (path: string) => Promise<string>
  /**
   * 宿主动作「打开工作区 / 用别的应用打开」的**执行口**（spec/web-ui.md 决策 50）。
   * 缺省 = `launchDetached`（真的 detached 起子进程）。**判据必须注入**这个——
   * 否则跑测试会真的弹出 Finder / 打开应用（同 `configHome` 那条先例）。
   */
  openExternal?: (spec: { command: string; args: string[] }) => Promise<void>
  /** 应用清单的根（macOS 三处；判据注入临时目录，避免依赖这台机器装了什么）。 */
  appRoots?: readonly string[]
  /**
   * 宿主平台（缺省 `process.platform`）。**上游也是可注入的事实**
   * （dsh `OpenInAppInternals.platform`：*Injectable platform facts for deterministic tests*）——
   * 判据要能在一个平台上验到另外两条分支（linux 的 xdg-open、不支持的平台 501）。
   */
  platform?: NodeJS.Platform
  /**
   * 权限确认通道（spec/c1-permission-ask.md）：ask 命中 → 问用户 allow/deny。
   * **缺省接管**（spec/ask-channel.md 决策 3）：内建通道把问题落成 `ask/requested` 事件
   * （UI 经 `/events` 即可见）并等 `/answer`；显式传入则覆盖。
   * **fail-safe 不破**：没有应答就是超时 → 按拒绝收尾（`reason:'timeout'`），绝不静默放行。
   */
  askUser?: (question: string) => Promise<boolean>
  /**
   * 结构化提问通道（`ask_user_question` 工具；spec/ask-user-question.md）。
   * **本里程碑补上**——此前服务端完全不接它 ⇒ 模型在 HTTP 会话里问不了问题（工具不注册）。
   * 缺省同 askUser（走内建通道）；显式传入覆盖。
   */
  askQuestion?: AskQuestion
  /** ask 规则（spec/c1-permission-ask.md）：命中 → 走 askUser 确认。 */
  policyAsk?: { paths?: string[]; commands?: string[] }
  /**
   * 权限档位（spec/policy.md）：**不传 = danger-full（全放行）**——那样连 ask 都不会发生，
   * 审批通道等于没有触发源。CLI 的 chat/run 读 `DALUO_PROFILE`；`daluo serve` 同源传进来
   * （补这道接线之前，serve 侧只有 danger-full，M2-12 的通路在产品入口上不可达）。
   *
   * **2026-09-18 起它是"缺省档"**：会话内可以切（`POST /session-profile` 落 `policy/profile` 事件，
   * 用户双向、agent 的 escalate 只升）——会话有那个事件时以事件为准，没有才落到这一档。
   */
  profile?: PolicyProfile
  /** 可变档位读取（会话级 escalation，spec/agent-complete.md G4）：与 CLI 同款。 */
  getProfile?: () => PolicyProfile
  /** 等应答的上限（spec/ask-channel.md 决策 2；缺省 5 分钟）。到点即按拒绝收尾——测试用它收紧。 */
  askTimeoutMs?: number
  /** Guardian LLM 审查：缺省**开启**（对齐 CLI）；传 false 关闭；也可传自定义审查 llm。 */
  guardian?: boolean | LlmClient
  /** 记忆存储根（缺省 cwd/.daluo；与 CLI 同约定，故 HTTP 与 CLI 共享同一份项目记忆）。 */
  memoryDir?: string
  /** 关闭记忆 + session_search 装配（缺省开启）。 */
  enableMemory?: boolean
  /** 关闭会话检索索引（缺省开启，spec/derived-index.md 第一实例）。 */
  enableSessionIndex?: boolean
  /** 长会话上下文预算（spec/compaction.md 演进）；缺省共享 `SESSION_COMPACT_BUDGET`。 */
  compact?: { contextWindowTokens: number; keepMessages: number }
  /** 每次 /chat 的 LLM 轮次上限（spec/budget.md）：缺省 200——**不设就会崩**（打转只能撞步数护栏→500）。 */
  maxTurns?: number
  /** 计划模式档（spec/plan-mode.md 演进节）：缺省 `'auto'`。 */
  planMode?: 'off' | 'auto' | 'always'
  /** launch token（缺省随机生成；bin 打印它、测试据此走 `/auth`——**不是**「关掉认证」的开关）。 */
  launchToken?: string
  /** 会话 cookie 有效期（缺省 12h）。 */
  sessionTtlMs?: number
}

/** 载体 seam 的句柄（spec/web-transport.md §4）。 */
export interface DaluoFetchHandle {
  fetch(request: Request): Promise<Response>
  /** 本进程 launch token：bin 打印给本机用户；测试据它走一次 `/auth`。 */
  launchToken: string
  /** 释放长连接资源（LSP/MCP/派生索引）——与 server.close 同源，可单独调。 */
  close(): Promise<void>
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

/**
 * 文件读面的响应头：`nosniff` 是**必须**的，不是顺手加的——这条端点回吐的是**工作区里的文件内容**，
 * 没有 nosniff 时一个内容像 HTML 的文件有被浏览器当文档解释的余地（存储型 XSS 的经典入口）。
 * 回吐的是 JSON 且页面一律 textContent 渲染，但两道都要在（同一节课：不靠单一防线）。
 */
const NOSNIFF: Record<string, string> = { 'x-content-type-options': 'nosniff' }
/** 一次往终端写多少字节的上限（面板粘贴的上限；超了 413——别把 shell 的输入缓冲灌爆）。 */
const TERMINAL_WRITE_MAX_BYTES = 64 * 1024
/** 后台任务输出给页面的尾巴长度（面板看进展，不是搬运 256KB）。 */
const TASK_OUTPUT_TAIL_CHARS = 4 * 1024
/** SSE 首帧给多少行回滚（够把「重开这页」画全，又不至于一次灌太多）。 */
const TERMINAL_SNAPSHOT_LINES = 2000
/** 允许发给终端的信号（与 core 的 `TerminalSignal` 同集合；不认的一律 400）。 */
const TERMINAL_SIGNALS: readonly TerminalSignal[] = ['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGTSTP', 'SIGHUP']

/**
 * 附件收件箱（spec/attachments.md 决策 1/2）：`<工作区>/.daluo/uploads`。
 * **上限不另开特例**——就是请求体上限：给上传开一个更大的口子等于在传输硬化上开洞，
 * 而这个功能要的是「小文件收件箱」（1MB ≈ 25 万 token 文本）。超限如实告诉用户另一条路（直接 cp 进工作区）。
 */
const UPLOADS_SUBDIR = 'uploads'
/** 重名后缀最多试这么多个（再冲突就明拒，不做无界循环）。 */
const MAX_UPLOAD_SUFFIX = 100

/** 上传文件名：**只取 basename** + 剥控制字符 + 长度上限；空/`.`/`..` → 用户错误。 */
function safeUploadName(raw: string): string {
  const flat = raw.replace(/\\/gu, '/')
  const name = basename(flat).replace(/[\u0000-\u001f\u007f]/gu, '').trim()
  if (name === '' || name === '.' || name === '..') {
    throw new Error(`文件名不可用：${JSON.stringify(raw)}`)
  }
  return name.length > 120 ? name.slice(0, 120) : name
}

/** 按读面同一条规则判「是不是文本」：含 NUL 或非法 UTF-8 ⇒ 非文本（**不**据此拒绝，只是如实标）。 */
function looksLikeText(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/** 会话检索：一页的缺省与上限（判据：超上限**拒绝**而不是静默截断——与文件读面同一条口径）。 */
const DEFAULT_SEARCH_LIMIT = 20
const MAX_SEARCH_LIMIT = 100

/**
 * 读 body 的**字节**：二进制安全。
 *
 * **为什么需要它（真 bug 的教训）**：适配器原先把请求体 `toString('utf8')` 再交给 seam，
 * 于是**非 UTF-8 的字节在路上就被改掉**（非法序列变成 U+FFFD）——附件上传的「逐字节原样存」这条判据
 * 当场把它抓了出来（判据 5）。文本走法不变（`readCappedBody` 是它的薄包装）。
 *
 * 上限语义：**按字节**计量（`Buffer.byteLength`，不是 JS 字符数——40 万汉字只有 40 万字符但有 ~1.2MB）。
 * 超限**不掐连接**：立刻定案（丢弃已收的），让调用方收到真正的 **413**——
 * 旧实现 `req.destroy()` 会让客户端只看到连接被拆（既非 413 也非 500，错误语义不诚实）。
 */
function readCappedBytes(req: IncomingMessage, limit: number): Promise<{ bytes: Buffer; tooLarge: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    let settled = false
    const finish = (result: { bytes: Buffer; tooLarge: boolean }): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > limit) {
        chunks.length = 0 // 丢弃已收的（不再持有大 body；内存上界 ≈ limit + 单 chunk）
        // **立刻定案**：不等 body drain 完（二次自审实测：等 drain 会让「声明 50MB 只发 2KB」的
        // 请求 2s 内拿不到任何响应，占住连接直到 Node 的 requestTimeout）。
        finish({ bytes: Buffer.alloc(0), tooLarge: true })
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => finish({ bytes: Buffer.concat(chunks), tooLarge: false }))
    req.on('error', reject)
  })
}

/** 文本读法（`/chat` `/answer` 这些 JSON 体用）：字节 → UTF-8 字符串。 */
async function readCappedBody(req: IncomingMessage, limit: number): Promise<{ text: string; tooLarge: boolean }> {
  const { bytes, tooLarge } = await readCappedBytes(req, limit)
  return { text: tooLarge ? '' : bytes.toString('utf8'), tooLarge }
}


/**
 * 新会话的文件名（`s-<毫秒>.jsonl`）。
 *
 * **同一毫秒的两次调用不许撞名**（2026-09-18 由 `assembly-race` 用例当场抓到）：
 * 两个并发 `/chat` 都只给了 `sessionId` ⇒ 派生名相同 ⇒ **两个会话共用一份日志文件**，
 * 后写的那个撞上 EventLog 的单写者校验（`已被外部改动`）→ 500。当时的报错正文是：
 * `EventLog: 日志文件 "…/s-1789693423942.jsonl" 已被外部改动（预期 … size=214，实际 …）`。
 * 修法：名字被占用就往下找一个空的（`-2`、`-3`…）——**派生名要唯一**，不能让两个会话共用一份真相。
 */
export function newLogFile(activeRoot: string, ts: number): string {
  const dir = join(activeRoot, '.daluo', 'sessions')
  mkdirSync(dir, { recursive: true })
  // **先占号再返回**：`existsSync` 拦不住同一进程内两个"在飞"的请求（都还没落盘，两边都看见"不存在"）。
  // 8 次真跑里仍有 1 次撞上（实测），所以内存里也要有一份"已经发出去的名字"。
  // 代价如实说：这个集合随**本进程新建的会话数**增长（每项一个短路径字符串）；进程重启即清空，
  // 而磁盘上的同名文件仍由 `existsSync` 挡住 ⇒ 不会重号。
  let name = `s-${ts}.jsonl`
  for (let i = 2; reservedLogNames.has(join(dir, name)) || existsSync(join(dir, name)); i += 1) {
    name = `s-${ts}-${i}.jsonl`
  }
  reservedLogNames.add(join(dir, name))
  return join(dir, name)
}

/** 本进程已经发出去的会话文件名（`newLogFile` 的去重依据，见它的注释）。 */
const reservedLogNames = new Set<string>()

/** 会话目录（与 CLI 同约定：`cwd/.daluo/sessions`）。 */
function sessionsDirOf(activeRoot: string): string {
  return join(activeRoot, '.daluo', 'sessions')
}

/** 分页单页上限（spec/web-transport.md §6）：有界——分页的意义就是传输窗口，不设限等于没分页。 */
const MAX_PAGE_LIMIT = 1000

/**
 * 会话摘要（spec/web-ui.md 的侧栏）：`title` 取 `session/renamed` 的**投影**（不是另存一份）、
 * `lastActiveMs` 取 mtime——D5 的侧栏要显示「标题 + 相对时间」，而 dsh 的侧栏正是这两样。
 * **一条坏日志不中断整表**（同 `daluo ls` 的容错）：restore 失败的仍列出，只是没有标题。
 */
/**
 * 自动登记只收**非系统临时目录**里的根。
 *
 * **这条规则是事故换来的**（2026-09-17）：本机真实 `~/.config/daluo/workspaces.jsonl` 里攒了
 * **143 个 `daluo-status-*` 死根**，全是测试拿 `mkdtemp()` 起的服务 + `GET /sessions?grouped=1`
 * 自动登记活动根攒出来的 —— 临时目录登进注册表**注定**变死根（目录随测试消失），
 * 而它会把侧栏铺成一屏「（目录不在了）」。所以：**注册表只在工作区里收持久目录**，
 * 临时根照旧能用（会话、切根都正常），只是**不留档**。
 *
 * 纯函数、显式入参（`tmpRoots` 由调用方 realpath 后传），判据直接喂两种输入。
 *
 * **2026-09-18 补**：入参从「一个 tmpRoot」改成**一组**，因为 `$TMPDIR` 与 `/tmp` 是**两个不同的目录**
 * （macOS 上 `tmpdir()` 给 `/var/folders/…/T`，而 `/tmp` 是 `/private/tmp`）。只认前者时，
 * `daluo serve --cwd /tmp/x` 这种自己起的临时工作区照样进注册表——**本机实测又攒了 4 条**
 * （`/private/tmp/daluo-{dock,git,planchip,nochip}-ws`，全是我活体验证的脚手架目录）。
 * 事故当年的样本恰好是 `mkdtemp()`（走 `$TMPDIR`），所以判据一直绿：**样本只覆盖了半个形状**。
 */
export function shouldAutoRegister(root: string, tmpRoots: readonly string[] | undefined): boolean {
  if (tmpRoots === undefined || tmpRoots.length === 0) return true
  return !tmpRoots.some((t) => {
    if (t === '') return false
    const withSep = t.endsWith(sep) ? t : t + sep
    return root === t || root.startsWith(withSep)
  })
}

/**
 * 系统临时目录（**复数**）：`$TMPDIR`（`tmpdir()` 的口径，测试的 `mkdtemp()` 落在这里）
 * **加上** `/tmp` —— 后者在 macOS 上是另一个目录（realpath 后 `/private/tmp`），
 * 自起的临时工作区（`--cwd /tmp/...`）都落在那里。
 *
 * `/var/tmp` **不收进来**：按 FHS 它跨重启保留，不属于「注定变死根」的那一类。
 */
export async function tempRoots(): Promise<string[]> {
  const out: string[] = []
  for (const p of [tmpdir(), '/tmp']) {
    const real = await realpathOrUndefined(p)
    if (real !== undefined && !out.includes(real)) out.push(real)
  }
  return out
}

/**
 * 把**当前活动根**补进工作区登记表（幂等：`WorkspaceLog.create` 对同 root 不重复写）。
 *
 * 为什么需要：启动时用的根（`--cwd`/设置/cwd 决定的那个）**不一定会被登记**，
 * 于是它只活在 `activeRoot` 里——用户一旦切到别的项目，菜单/侧栏里就再也找不到它了
 * （实测：切换到 proj2 之后 `/workspaces` 只剩 proj2，回不去）。自动登记让「打开过的工作区」
 * 与菜单一致，也让「切回去」永远可行。
 *
 * `configDir` 是**注入口**（同 `DaluoServerOptions.configHome`）：测试不注入的话，这一句写的
 * 就是用户真实的注册表——上面那条事故的机制正是它。
 */
async function ensureActiveRootRegistered(root: string, configDir: string): Promise<void> {
  try {
    const real = await realpathOrUndefined(root)
    if (real === undefined) return
    if (!shouldAutoRegister(real, await tempRoots())) return
    const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir))
    if (findWorkspaceByRoot(log.state, real) !== undefined) return
    await log.create({ root: real, title: projectNameOf(real) })
  } catch {
    // 登记失败不该拦住列工作区（它是便利，不是真相）：列表照旧
  }
}

/** 侧栏一行：文件名（--resume 用）、显示名（用户起的或派生的）、最近活动、归档位。 */
/**
 * 会话行摘要（`spec/web-ui.md` 决策 18）。
 *
 * 两个状态字段的来源**刻意不同**：
 * - `waiting`（在等你拍板）从**日志**判（`fold` 的 `asks.pending = requested − answered`）——
 *   所以它对**任何根**都算得准，不需要进程里的状态；
 * - `running`（正在跑）只有**本进程**知道（`runningAborts`）——只对活动根给，
 *   别把"别的根没在跑"写成事实（那是"不知道"）。
 * 两者都**缺项不写**（不是 false 占位——没这条信息就干脆没有这个键）。
 */
interface SessionSummary { name: string; title?: string; lastActiveMs: number; archived: boolean; waiting?: true; running?: true }

/** 取某个根的手工顺序（设置里 `ui.sessionOrder` 的 [root]；没有就是空表 ⇒ 全按 mtime）。 */
function orderOfRoot(settings: { values: Record<string, unknown> }, root: string): string[] {
  return normalizeSessionOrder(settings.values[SETTING_UI_SESSION_ORDER])[root] ?? []
}

/** 进程内运行态（只有活动根问得出答案）。 */
type SessionRunningOf = (file: string) => boolean
async function sessionSummaries(
  activeRoot: string,
  runningOf?: SessionRunningOf,
  /** 用户手工排过的顺序（会话文件名数组，spec/web-ui.md 决策 23）：排过的按它、没排过的按 mtime 兜底。 */
  order?: readonly string[],
): Promise<SessionSummary[]> {
  const dir = join(activeRoot, '.daluo', 'sessions')
  let files: string[]
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
  } catch {
    return []
  }
  const rows: (SessionSummary | undefined)[] = await Promise.all(files.map(async (name): Promise<SessionSummary | undefined> => {
    const file = join(dir, name)
    let lastActiveMs = 0
    try {
      lastActiveMs = (await stat(file)).mtimeMs
    } catch {
      return undefined // stat 竞态（文件消失）→ 跳过
    }
    try {
      const log = await EventLog.restore(file, { onTruncated: () => undefined })
      // 用户起的名字优先；没起过名就从**原始事件**里首条用户消息派生（读时派生、不落日志——
      // spec/session-lifecycle.md 演进「显示层兜底」）。派生不出来才回落成文件名（前端用 name）。
      const title = sessionTitleOf(log.state, log.snapshot())
      return {
        name,
        ...(title === undefined ? {} : { title }),
        lastActiveMs,
        archived: log.state.archived === true,
        // 在等你拍板：**从日志判**（requested − answered），任何根都准
        ...(log.state.asks.pending.length > 0 ? { waiting: true as const } : {}),
        ...(runningOf !== undefined && runningOf(file) ? { running: true as const } : {}),
      }
    } catch {
      return { name, lastActiveMs, archived: false } // 损坏会话仍列出（无标题），不让一条坏日志吞掉整表
    }
  }))
  const ranked = rows.filter((r): r is SessionSummary => r !== undefined)
  const 手工 = new Map<string, number>()
  for (let i = 0; i < (order ?? []).length; i += 1) 手工.set((order ?? [])[i]!, i)
  return ranked.sort((a, b) => {
    // 手工排过的排在前面并按用户给的次序；表里没有的（新会话、别处建的）按 mtime 跟在后面
    const ia = 手工.get(a.name)
    const ib = 手工.get(b.name)
    if (ia !== undefined && ib !== undefined) return ia - ib
    if (ia !== undefined) return -1
    if (ib !== undefined) return 1
    return b.lastActiveMs - a.lastActiveMs // 最近活动在前（UI 不再自己 reverse）
  })
}


/** 常量时间比较两个 token（长度不同直接 false——长度不是秘密）。 */
function sameToken(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

export function createDaluoFetch(opts: DaluoServerOptions): DaluoFetchHandle {
  /**
   * 每会话的运行中通道（spec/ask-channel.md 决策 3）：`/answer` 必须拿到**跑那个会话的通道**——
   * 应答要写进同一个 `EventLog` 实例（单写者），而实例是 run 内部建的，故按 logFile 索引。
   */
  const channels = new Map<string, AskChannel>()
  /** 当前这次 run 的通道（每次 /chat 一个；由 onSessionLog 在日志就绪时赋值）。 */
  let runningChannel: AskChannel | undefined
  /**
   * **活动工作区根**：可被 `POST /workspace` 切换（spec/settings.md 决策 3）。
   *
   * 启动值优先级（2026-09-16 修订）：**显式给的目录 > 设置里「上次选的项目」（目录真的在）> `process.cwd()`**。
   * 原话是「显式给的目录优先，设置里的『上次项目』不做隐式接管」——那条理由依然成立，
   * 但**当时被 CLI 架空了**：`daluo serve 3000` 无条件把 shell 的 cwd 当「显式目录」传进来，
   * 于是用户在界面里选的项目**重启就丢**（设置记着 A、实际服务 B，这才是真惊吓）。
   * 现在 `serve` 只在用户给了 `--cwd` 时才传目录；没给时按设置走。
   */
  /**
   * 用户级目录的**唯一入口**（凭证 / 设置 / 工作区注册表都从它派生）。
   * 注入口就是 `opts.configHome`——测试必须注入，否则这些写操作落的是**用户真实配置**
   * （沿用凭证那条先例；2026-09-17 的事故见 `shouldAutoRegister` 的注释）。
   */
  const configDir = (): string => opts.configHome ?? userConfigDir(process.env)
  /**
   * **当前生效的会话权限档**（`undefined` = 用 `opts.profile` 那一档）。
   * 每次 `/chat` 开头按**这个请求的会话日志**刷新（fold 的 `profile`）——
   * 于是"谁在跑"决定用哪一档，而不是进程里某个全局状态（与 `llmRef` 同款的用时才读）。
   * **边界如实说**：并发跑两个不同档的会话时它是"最后开跑的那个"（web 面一次跑一条，CLI 各自进程）。
   */
  let effectiveProfile: PolicyProfile | undefined

  /** 宿主平台（可注入：判据要能验到别的平台分支，同上游 `OpenInAppInternals.platform`）。 */
  const hostPlatform = (): NodeJS.Platform => opts.platform ?? process.platform
  const 记住的工作区 = ((): string | undefined => {
    try {
      const saved = stringSetting(loadSettingsSync(globalSettingsFile(configDir())), SETTING_ACTIVE_WORKSPACE_ROOT)
      return saved !== undefined && existsSync(saved) ? saved : undefined
    } catch {
      return undefined // 设置坏了就当没记过（起点值不值得让服务起不来）
    }
  })()
  let activeRoot = opts.cwd ?? 记住的工作区 ?? process.cwd()
  const runner = new AgentRunner()
  const enableMemory = opts.enableMemory ?? true
  const enableIndex = opts.enableSessionIndex ?? true
  const guardian = opts.guardian ?? true
  /**
   * **可变**的 llm 持有者（spec/web-ui.md 决策 43：设置页改完立刻生效）。
   * 读它必须在**要用的时候**读（每次请求/每轮 run 开头），不能在建服务时抓一份存起来——
   * 抓一份就等于"改动要重启"，那正是这条要修的。在跑的那一轮继续用旧客户端（会话是长事务）。
   */
  let llmRef = opts.llm

  /**
   * 把「当前提供方」热替换进持有者（决策 43/44）：只换连接参数，传输层原样复用；
   * **在跑的那一轮继续用旧客户端**（会话是长事务）。没有可用条目 ⇒ 保持现状不动。
   */
  const applyActive = (id: string | undefined, list: readonly { id: string; baseUrl: string; apiKey?: string }[]): void => {
    const p = list.find((x) => x.id === id) ?? list[0]
    if (p === undefined) return
    llmRef = llmRef.withConfig({ baseUrl: p.baseUrl, ...(p.apiKey !== undefined ? { apiKey: p.apiKey } : {}) })
  }
  const guardianLlm = guardian === false ? undefined : guardian === true ? opts.llm : guardian
  const compact = opts.compact ?? { ...SESSION_COMPACT_BUDGET } // 共享常量（spec/compaction.md 演进节）
  const launchToken = opts.launchToken ?? newLaunchToken()
  const sessionTtlMs = opts.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS

  /**
   * 工具装配（**懒建一次、进程级复用**）：走 core 的 `assembleTools`——与 CLI/MCP server
   * **同一份装配面**（此前这里手写一份，真实漂移过：缺 LSP/MCP 工具、记忆漏 global）。
   *
   * 缓存 **promise** 而不是结果：`??= await assembleTools(...)` 跨 await 非原子——
   * 进程最初的两个并发请求各建一份 assembly，先建的那份资源（sqlite 句柄/MCP 连接）泄漏
   * （只有后写进变量的那个会被 close 释放）。赋 promise 是同步完成的，并发下天然只装配一次。
   */
  let toolsAssembly: Promise<ToolAssembly> | undefined
  /**
   * 决策点装配（含页面侧插件行注册表）**按活动根缓存**，而不是每条 `/chat` 建一份：
   * ①`GET/POST /plugin-ui` 必须与 `/chat` 用的是**同一份**注册表——两份的话，页面改的开关
   *   与 agent 实际吃的策略就是两个东西（白改）；②插件模块导入与审计汇报也只该发生一次。
   */
  let decisionAssembly: Promise<DecisionAssembly> | undefined
  let decisionRoot: string | undefined
  async function buildTools(): Promise<{ tools: readonly Tool[]; memory?: MemoryStores; probe?: DiagnosticsProbeFn; sessionIndex?: SessionIndex }> {
    if (opts.tools) return { tools: opts.tools } // 宿主显式注入 → 不覆盖
    toolsAssembly ??= assembleTools({
      cwd: activeRoot,
      env: process.env, // DALUO_LSP_SERVERS / DALUO_MCP_SERVERS / DALUO_SEARCH_INDEX 与 CLI 同约定
      enableMemory,
      enableSessionIndex: enableIndex,
    })
    const assembly = await toolsAssembly
    return {
      tools: assembly.tools,
      ...(assembly.memory ? { memory: assembly.memory } : {}),
      ...(assembly.probe ? { probe: assembly.probe } : {}),
      ...(assembly.sessionIndex ? { sessionIndex: assembly.sessionIndex } : {}),
    }
  }

  /**
   * 切换活动工作区根（spec/settings.md 决策 3）：**作废并关闭缓存的工具装配**——
   * 装配里捕获了旧根（policy 白名单、会话检索索引、结构图都按旧根建过），不换就等于
   * 「界面说切了、底下没切」。旧装配关掉；下一次请求按新根懒重建。
   */
  /**
   * 流式增量订阅（spec/streaming.md 演进节决策 1）：**进程内广播、可丢、不落日志**。
   * 订阅者用「返回 false = 我丢了这一帧」告诉广播方（队列满时丢），丢帧计数随 done 帧回报。
   */
  /**
   * **运行中的活日志**（按会话文件）：队列操作必须写进**这条**实例——
   * runner 的缺省 `messageInbox` 读的是它在内存里的 fold 态（`nextPendingInput(log,'steering')`），
   * 往磁盘上另开一份 EventLog 写，跑着的那轮**根本看不见**（本片判据 3 当场抓到这个缺口）。
   * 先例：ask 通道也是用运行中的这条日志 append（`createAskChannel(sessionLog)`）。
   */
  const runningLogs = new Map<string, EventLog>()
  /**
   * 正在跑的 run 的中断控制器（键同 `runningLogs`/`channels`：会话文件）。
   * **signal 每 run 换新**（同 CLI `InterruptController` 的契约）：AbortSignal 一旦 aborted 永不复位，
   * 跨 run 复用会让下一次 run 一开始就是 aborted、直接空跑（那是"点了停止之后再也跑不动"）。
   */
  const runningAborts = new Map<string, AbortController>()
  /** 给会话摘要用：这个文件此刻在本进程里跑着吗（**只对活动根有意义**，见 SessionSummary 的注释）。 */
  const runningOf: SessionRunningOf = (file) => runningAborts.has(file)
  const liveSubscribers = new Map<string, Set<(frame: string) => boolean>>()
  /** 终端会话表（spec/web-terminal.md）：一个浏览器面板一枚持久 shell；服务关闭时全部收掉。 */
  const terminals = new TerminalRegistry()
  const liveDropped = new Map<string, number>()

  /** 按会话广播一帧；无订阅者时**直接返回**（广播是旁路，绝不影响主流程）。 */
  function broadcastLive(sessionFile: string, payload: Record<string, unknown>): void {
    const subs = liveSubscribers.get(sessionFile)
    if (subs === undefined || subs.size === 0) return
    const frame = `data: ${JSON.stringify(payload)}\n\n`
    for (const send of [...subs]) {
      if (!send(frame)) liveDropped.set(sessionFile, (liveDropped.get(sessionFile) ?? 0) + 1)
    }
  }

  /**
   * 会话生效模型（spec/session-model.md 决策 4）：
   * **会话日志里的 model-changed 最新值 ?? 设置 models.default ?? 客户端自带**。
   * 会话日志是真相（切换落事件），设置只是「新会话的起点」。
   */
  async function modelFor(sessionFile: string | undefined): Promise<{ model: string; source: 'session' | 'settings' | 'client' }> {
    if (sessionFile !== undefined && existsSync(sessionFile)) {
      try {
        // 容忍末行撕裂（会话可能正在写）——与 /trajectory 同口径
        const log = await EventLog.restore(sessionFile, { onTruncated: () => undefined })
        const model = log.state.model
        if (model !== undefined && model.trim() !== '') return { model, source: 'session' }
      } catch {
        /* 读不回来就当没有：退回设置/客户端，不因为一条坏日志开不了会话 */
      }
    }
    const settings = await loadSettings(globalSettingsFile(configDir()))
    const configured = stringSetting(settings, SETTING_MODEL_DEFAULT)
    if (configured !== undefined) return { model: configured, source: 'settings' }
    return { model: llmRef.model, source: 'client' }
  }

  /**
   * 取（或建）当前活动根的决策点装配。`probe` 是后置诊断的接缝——只有第一次建的时候才用得上；
   * 根不变时后续请求拿到的是同一份（含同一个插件行注册表）。
   */
  async function decisionFor(probe: DiagnosticsProbeFn | undefined): Promise<DecisionAssembly> {
    if (decisionAssembly !== undefined && decisionRoot === activeRoot) return decisionAssembly
    decisionRoot = activeRoot
    decisionAssembly = assembleDecisionContext({
      cwd: activeRoot,
      env: process.env, // 与工具面同约定（DALUO_PLUGINS / DALUO_PLUGINS_FILE 走进程环境）
      policy: {
        ...(opts.policyAsk ? { ask: opts.policyAsk } : {}),
        // 档位：低档（workspace/read-only）下副作用动作会走 ask ⇒ 审批通道真的有触发源
        ...(opts.profile ? { profile: opts.profile } : {}),
        // **用时才读**（`getProfile` 是闭包，policy 每次判权限都调它）：会话内切的档立刻在这一轮之后生效
        //（在跑的那一轮不打断——它的档在 /chat 开头已经定下）。没有会话档就落到启动环境那一档。
        getProfile: () => effectiveProfile ?? opts.profile ?? 'danger-full',
        ...(opts.getProfile ? { getProfile: opts.getProfile } : {}),
      },
      ...(guardianLlm ? { guardianLlm } : {}),
      ...((opts.afterEditDiag ?? probe) ? { afterEditDiag: opts.afterEditDiag ?? probe } : {}),
    })
    return decisionAssembly
  }

  /** 会话内模型切换：**落日志**（真相）+ 存默认（新会话的起点）。 */
  async function switchRoot(next: string): Promise<void> {
    if (next === activeRoot) return
    activeRoot = next
    const stale = toolsAssembly
    toolsAssembly = undefined
    if (stale !== undefined) {
      try {
        await (await stale).close()
      } catch {
        /* 关不掉不该拦住切换：新装配照样能建 */
      }
    }
    // 决策点装配与根绑定（policy 的 cwd 白名单、插件行注册表都随根变），一起弃掉旧的
    const staleDecision = decisionAssembly
    decisionAssembly = undefined
    decisionRoot = undefined
    if (staleDecision !== undefined) {
      try {
        await (await staleDecision).dispose()
      } catch {
        /* 同上：关不掉不该拦住切换 */
      }
    }
  }

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const method = request.method
    /** 读一个 JSON 对象体（空体 = `{}`；非对象/坏 JSON = null ⇒ 400）。多个 POST 端点共用。 */
    const readJsonObject = async (req: Request): Promise<Record<string, unknown> | null> => {
      const raw = await req.text()
      if (raw.trim() === '') return {}
      try {
        const parsed: unknown = JSON.parse(raw)
        return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null
      } catch {
        return null
      }
    }
    try {
      // 关一：信任围栏（每个请求都过；spec/web-transport.md §2）
      const trust = evaluateTrust({
        // 只用 header，**不从 URL 兜底**（2026-09-15 独立自审证伪的旧实现：兜底会把「缺 Host」
        // 变成 loopback 而永远放行——spec §2「缺 Host 直接拒」曾因此不可达）。
        // 载体约定：调用方必须给出 authority（HTTP 适配器传 Host header；自定义载体自行决定）。
        host: request.headers.get('host') ?? undefined,
        origin: request.headers.get('origin') ?? undefined,
        secFetchSite: request.headers.get('sec-fetch-site') ?? undefined,
      })
      if (!trust.ok) return json(trust.status, { error: trust.reason })

      // 存活探针（免认证，但仍过围栏；只回答 {ok:true}）
      if (method === 'GET' && url.pathname === '/health') return json(200, { ok: true })

      // 关二：用 launch token 换会话 cookie（唯一免认证的端点）
      // 两种入口：POST { token }（程序调）与 GET /auth?token=…（**浏览器启动链接**，种 cookie 后跳回首页）
      if (url.pathname === '/auth' && (method === 'POST' || method === 'GET')) {
        let token: unknown
        if (method === 'GET') {
          token = url.searchParams.get('token') ?? undefined
        } else {
          const raw = await request.text()
          try {
            const body: unknown = JSON.parse(raw)
            token = (typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined)
          } catch {
            return json(400, { error: 'body 非 JSON' })
          }
        }
        if (typeof token !== 'string' || !sameToken(token, launchToken)) {
          return json(401, { error: 'token 不对（用启动行打印的那个）' })
        }
        const cookie = signSession(launchToken, randomBytes(8).toString('hex'), Date.now(), sessionTtlMs)
        // 故意不加 Secure：loopback 是 HTTP，加了浏览器不会回送（spec/web-transport.md §3）
        const setCookie = { 'set-cookie': `${SESSION_COOKIE}=${cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(sessionTtlMs / 1000)}` }
        if (method === 'GET') {
          return new Response(null, { status: 302, headers: { location: '/', ...setCookie } })
        }
        return json(200, { ok: true }, setCookie)
      }

      // 其余端点一律要求有效会话 cookie
      const cookies = parseCookies(request.headers.get('cookie') ?? undefined)
      if (!verifySession(launchToken, cookies[SESSION_COOKIE], Date.now())) {
        return json(401, { error: '未授权：先 POST /auth { token }（token 见启动行）换 cookie' })
      }

      // 跑一次 agent 会话
      if (method === 'POST' && url.pathname === '/chat') {
        let chatLogFile: string | undefined // finally 里要按它删通道（声明在 try 外）
        let streamed = false // finally 里要按它决定发不发 done 帧（同 chatLogFile：声明在 try 外）
        // 决策点 ctx 与页面侧注册表都是**装配级**的（按根缓存，见 decisionAssembly 的注释）：
        // 不再"每请求建一份、finally 收一份"——收了会把插件与服务一起收掉。
        try {
          const raw = await request.text()
          // **按字节**（`raw.length` 是字符数：40 万汉字只有 40 万字符却约 1.2MB——二次自审实测
          // seam 路径曾因此放行 ~3–4MB）。适配器侧同口径，两处 413 文案一致。
          if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
            return json(413, { error: `请求体超过 ${MAX_BODY_BYTES} 字节上限` })
          }
          let body: unknown
          try {
            body = JSON.parse(raw)
          } catch {
            return json(400, { error: 'body 非 JSON' })
          }
          const chat = (typeof body === 'object' && body !== null ? body : {}) as Partial<ChatRequest>
          if (typeof chat.prompt !== 'string' || chat.prompt.trim() === '') {
            return json(400, { error: '缺 prompt（非空字符串）' })
          }
          streamed = chat.stream === true
          const ts = Date.now()
          const sessionId = chat.sessionId ?? `s-${ts}`
          // logFile 门与 /events 的 session 同构（spec/b3-server.md）：用户可控的文件名必须走
          // resolveSessionFile 三道门（basename / isWithinDir / realpath 后判包含），越界/含路径
          // 分隔符/非 .jsonl → 400——此前未校验直接落盘 = 任意路径创建/追加。
          let logFile: string
          try {
            logFile = chat.logFile !== undefined
              ? resolveSessionFile(sessionsDirOf(activeRoot), chat.logFile)
              : newLogFile(activeRoot, ts)
          } catch (error) {
            return json(400, { error: error instanceof Error ? error.message : String(error) })
          }
          // 会话内权限档（spec/policy.md 决策 9）：**按这个请求的日志**取（fold 的 profile），
          // 没有就落回启动环境那一档。放在这里是因为"谁在跑决定用哪档"，
          // 而不是进程里某个全局状态（与 llmRef 同款的用时才读）。
          try {
            effectiveProfile = (await EventLog.restore(logFile, { onTruncated: () => undefined })).state.profile
          } catch {
            effectiveProfile = undefined // 日志读不出来 → 用缺省档（不在权限面上"猜一个更低档"）
          }
          const { tools, memory, probe } = await buildTools()
          // 决策点装配（spec/plugin-system.md 决策 6）：与 CLI/MCP **同一份**入口——页面侧注册表
          // → 用户插件 → 内置 policy/guardian/after-edit-diag（顺序即语义）。按根缓存，见决策点装配声明。
          const plugins = await decisionFor(probe)
          const decision = plugins.ctx
          // 工具面 = 内置 + 插件（spec/plugin-tools.md 决策 4）：撞名抛错，不静默覆盖
          const allTools = mergeTools(tools, plugins.tools)
          const { model: chosenModel } = await modelFor(logFile)
          // 中断控制器（spec/web-ui.md 决策 13）：`POST /interrupt` 按会话文件找它；每 run 新对象
          const abort = new AbortController()
          chatLogFile = logFile // 先占位：下面的注册与 finally 的清理都按它
          runningAborts.set(logFile, abort)
          const result = await runner.run({
            prompt: chat.prompt,
            sessionId,
            logFile: (chatLogFile = logFile),
            // 会话内模型（spec/session-model.md 决策 4）：**下一个请求**生效——开跑时按
            // 「会话日志里的模型 ?? 设置默认 ?? 客户端自带」选客户端（withModel 复用同一 endpoint/fetch/重试）
            llm: chosenModel === llmRef.model ? llmRef : llmRef.withModel(chosenModel),
            signal: abort.signal, // 可中断（G1）：网页上的「停止」走这条
            decision,
            tools: allTools,
            budget: { maxTurns: opts.maxTurns ?? DEFAULT_SESSION_BUDGET.maxTurns },
            planMode: opts.planMode ?? 'auto',
            // 目标模式（spec/a2-plan-goal.md 演进）：**用户显式开启**——设置面板那行为准，
            // env（DALUO_GOAL=1）作为进程级兜底。缺省关：普通问答/只读探查不再被套目标语义。
            requireGoalCompletion: goalModeFromEnv(process.env) || normalizeGoalMode((await loadSettings(globalSettingsFile(configDir()))).values[SETTING_UI_GOAL_MODE]) === 'on',
            enableSubagent: true,
            enableWorkflow: true,
            enableTeam: true,
            toolResultsDir: toolResultsDirOf(activeRoot),
            compact,
            // `@` 引用指引（spec/file-reference.md 决策 4）：**常驻**一段固定文本——
            // 与上游同款（它按 agent 注册一次常驻），且**每次请求完全相同** ⇒ 对提示词缓存友好。
            // 为什么不按「检测到 @ 才加」：那要在服务端再写一份提及语法，与客户端那套（光标语法）
            // 必然漂移——两条不同的活（服务端只需知道「有没有像提及的东西」）不值得合成一份四不像。
            extraSystem: REFERENCE_PROMPT,
            // 审批/提问通道（spec/ask-channel.md 决策 3）：**缺省接管**——问题落成事件（UI 经 /events 可见）
            // + 进程内等待者，`/answer` 应答即放行。`opts.askUser/askQuestion` 显式传入则覆盖（显式优先）。
            // 用「当前通道」间接引用：通道要挂在 run 内部建的 EventLog 上（单写者），而它在 run 开始后才存在。
            askUser: opts.askUser ?? ((question: string) => runningChannel?.askUser(question) ?? Promise.resolve(false)),
            askQuestion: opts.askQuestion ?? ((question) => runningChannel?.askQuestion(question) ?? Promise.resolve({ answer: '' })),
            // 流式（spec/streaming.md 演进节）：**由入口选择**（`stream: true`），增量经临时通道 /live 出、
            // **不落日志**（用户拍板过的既决：增量是渲染过程态）。
            // **为什么不把缺省改成流式**（我第一版那么做了，被 5 条既有装配判据当场拦下）：缺省一变，
            // 所有 API 调用方的行为跟着变（非 SSE 的 provider/桩会得到空回答）——那是替调用方做决定。
            // 页面显式发 stream:true；CLI 有自己的缺省（`--no-stream` 可关）。
            ...(streamed ? { stream: true } : {}),
            ...(chat.stream === true
              ? {
                  // 正文与思维链同一条通道进来，**按 kind 分帧**：页面据此把「它在想什么」单独画一块。
                  // 思维链仍**不落日志**（spec/llm-transport.md 决策 Q1）——它只活在这条可丢的临时通道上。
                  onModelDelta: (d: { kind: 'text' | 'reasoning'; text: string }) =>
                    broadcastLive(chatLogFile ?? '', d.kind === 'reasoning' ? { reasoning: d.text } : { delta: d.text }),
                }
              : {}),
            onSessionLog: (sessionLog) => {
              runningChannel = createAskChannel(sessionLog, opts.askTimeoutMs !== undefined ? { timeoutMs: opts.askTimeoutMs } : {})
              runningLogs.set(chatLogFile!, sessionLog)
              channels.set(chatLogFile!, runningChannel)
            },
            ...(memory
              ? { autoRecall: { store: memory.projects, limit: 5 }, autoExtract: { store: memory.projects } }
              : {}),
          })
          // wire 形态：logFile 字段返回**会话文件名**（basename）而非绝对路径——续跑原样传回即可，
          // 顺带让响应不再泄漏服务端目录布局（绝对路径本来也过不了上面的门）。
          // 被中断时**如实说**（探针可证：abort 不会抛，`runner.run` 正常返回、reply 为空——
          // 不标一下的话页面只会看到一个空回复，像"模型什么都没说"）
          return json(200, {
            reply: result.reply,
            logFile: basename(result.logFile),
            ...(abort.signal.aborted ? { interrupted: true } : {}),
          })
        } finally {
          if (chatLogFile !== undefined) {
            channels.delete(chatLogFile) // 残留通道只会让 /answer 白等
            runningLogs.delete(chatLogFile)
            // done 帧：页面据此收掉「进行中」气泡（丢帧数如实回报——页面可提示「以最终消息为准」）
            const dropped = liveDropped.get(chatLogFile) ?? 0
            liveDropped.delete(chatLogFile)
            if (streamed) broadcastLive(chatLogFile, { done: true, ...(dropped > 0 ? { dropped } : {}) })
          }
          runningChannel = undefined
          if (chatLogFile !== undefined) runningAborts.delete(chatLogFile) // 中断控制器随 run 结束一起下架
          // 注意：**不在这里 dispose 决策点 ctx**——它是装配级的（插件与其注册表都挂在上面），
          // 按根缓存复用；收在此处会让第二个请求遇到一个已经死掉的 ctx。根切换时才弃旧的。
        }
      }

      // 落地页：`/auth` 的 302 落在这里（此前落到 404 —— 启动链接撞死胡同）。
      // **如实**：这一版只有 API 载体，前端在里程碑 3；页面不编造任何形态的 UI。
      if (method === 'GET' && url.pathname === '/') {
        // 里程碑 3 的第一片（spec/web-ui.md）：占位页换成能用的页面。CSP 把「偷偷联网」变成不可能：
        // 脚本只允许同源（/ui.js）、连接只允许同源（/events /chat /sessions /answer）、无外部资源。
        // `img-src data:` 只有一处用途：**favicon 的 data URI**（零请求、不新开端点）；
        // 不给 `'self'`/`https:`，所以「从网络取图」这条路依然是堵死的。
        // 主题接缝（spec/web-ui.md 决策 4）：用户 token 覆盖注入在页面自带样式**之后** ⇒ 用户优先
        const theme = themeStyleTag(homedir())
        return new Response(uiHtml(activeRoot, theme.css), {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'content-security-policy': "default-src 'none'; img-src data:; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
          },
        })
      }
      // 轨迹（spec/trajectory.md）：事件的**派生投影**（turn → step → cell），**每次重算**、不缓存
      // （可丢弃可重算是它的纪律）；每格只带 seq 与标识指针，正文由 `/page` 按 seq 取。
      if (method === 'GET' && url.pathname === '/trajectory') {
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 快照读（与 `/sessions/export` 同口径）：文件不存在即 404——**不**照搬 `/events` 的「允许订阅尚未
        // 创建的会话」（那是流，UI 会在会话创建前订阅；快照读拿一个空轨迹只会掩盖拼错的会话名）。
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        let log: EventLog
        try {
          // 容忍末行撕裂（会话可能正在写）：轨迹是读侧派生，不该因为半行而整条不可用
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        return json(200, buildTrajectory(log.snapshot()))
      }
      // 会话全文检索（spec/session-search.md）：跨会话搜**正文**（user 文本 / assistant 文本块，不含工具输出）。
      // 真相仍是会话日志；索引只是**可丢弃的派生**（spec/derived-index.md C1：删掉它召回不变，回落扫描）。
      // 复用装配里那个索引句柄（`ToolAssembly.sessionIndex`）——不另开一个库句柄、不另同步一遍。
      if (method === 'GET' && url.pathname === '/search') {
        const query = (url.searchParams.get('q') ?? '').trim()
        // 空查询**拒绝**（不是空结果）：空结果看起来像「搜过了、确实没有」
        if (query === '') return json(400, { error: '缺 q（非空查询串）', code: 'bad-request' })
        const rawLimit = url.searchParams.get('limit')
        const limit = rawLimit === null ? DEFAULT_SEARCH_LIMIT : Number(rawLimit)
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
          return json(400, { error: `limit 必须是 1..${MAX_SEARCH_LIMIT} 的整数`, code: 'bad-request' })
        }
        const { sessionIndex } = await buildTools()
        const { hits, filesScanned, skipped } = await searchSessions({
          dir: sessionsDirOf(activeRoot),
          query,
          limit,
          ...(sessionIndex ? { index: sessionIndex } : {}),
        })
        return json(200, { hits, filesScanned, skipped }, NOSNIFF)
      }
      // 附件上传（spec/attachments.md）：**专用收件箱**——只往 `<工作区>/.daluo/uploads/` 加**新**文件、
      // 永不覆盖（重名加后缀）、上限与请求体上限同源。写面被目录限定，故不逐次走审批（理由写进 spec 决策 3）。
      if (method === 'POST' && url.pathname === '/upload') {
        let uploadName: string
        try {
          uploadName = safeUploadName(url.searchParams.get('name') ?? '')
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' }, NOSNIFF)
        }
        // Web Request 的 arrayBuffer：载体无关（自定义载体照样能用），且**二进制安全**——
        // 不走 request.text()（那会把非 UTF-8 的字节改掉，而"原样存"是这条能力的判据之一）
        const bytes = Buffer.from(await request.arrayBuffer())
        if (bytes.length === 0) return json(400, { error: '空文件（0 字节）不上传', code: 'bad-request' }, NOSNIFF)
        if (bytes.length > MAX_BODY_BYTES) {
          return json(413, {
            error: `超过 ${MAX_BODY_BYTES} 字节上限（与请求体上限同源，不另开特例）：大文件请直接放进工作区再用 @ 引用`,
            code: 'too-large',
          }, NOSNIFF)
        }
        const dir = join(daluoDirOf(activeRoot), UPLOADS_SUBDIR)
        mkdirSync(dir, { recursive: true })
        // 永不覆盖：撞名就加后缀（做了两次防线：basename 已排除分隔符 + 这里的包含判定兜底）
        let target = join(dir, uploadName)
        let suffix = 0
        while (existsSync(target)) {
          if (suffix >= MAX_UPLOAD_SUFFIX) {
            return json(409, { error: `同名文件太多（已到 ${MAX_UPLOAD_SUFFIX} 个后缀），换个名字再传`, code: 'busy' }, NOSNIFF)
          }
          suffix += 1
          const dot = uploadName.lastIndexOf('.')
          const stem = dot > 0 ? uploadName.slice(0, dot) : uploadName
          const ext = dot > 0 ? uploadName.slice(dot) : ''
          target = join(dir, `${stem}-${suffix}${ext}`)
        }
        const relative = `.daluo/${UPLOADS_SUBDIR}/${basename(target)}`
        if (!isWithinDir(activeRoot, target)) {
          return json(400, { error: '上传目标越界', code: 'outside-workspace' }, NOSNIFF)
        }
        // **原样落字节**（不是「读成字符串再写回去」——那会改掉非 UTF-8 的字节）
        await writeFile(target, bytes)
        const textLike = looksLikeText(bytes)
        return json(200, {
          name: basename(target),
          path: relative,
          bytes: bytes.length,
          textLike,
          // 如实说清两种结局：非文本落盘了但**模型拿不到内容**（读面只回文本）
          ...(textLike ? {} : { note: '非文本（含 NUL 或非法 UTF-8）：已落盘，但读面只回文本——模型拿不到内容' }),
        }, NOSNIFF)
      }
      // 输入队列的宿主面（spec/input-queue.md 演进节）：与 CLI 的 `daluo queue` **同源**——
      // 都是「restore 日志 → core 助手 append」，语义单一来源在 core（pending = queued − removed − delivered）。
      if (method === 'GET' && url.pathname === '/queue') {
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}`, code: 'not-found' })
        // 跑着就写/读**那条活日志**（缺省 messageInbox 读的是它的内存态）；否则从文件 restore
        const log = runningLogs.get(file) ?? (await EventLog.restore(file, { onTruncated: () => undefined }))
        // 直接读 fold 态（单一真相，页面不自己维护影子状态）
        return json(200, { pending: pendingInputs(log) }, NOSNIFF)
      }
      /**
       * 中断正在跑的 run（spec/web-ui.md 决策 13）：网页上的「停止」。
       * 没在跑 → **409 如实说**（不静默成功：静默成功会让用户以为停下了）。
       * 语义边界：停的是**这一次 run**（含它内部排队等待的回合）；**待发队列不丢**——那些项是
       * `inbox/queued` 事件，留在队列里，下次发送时照常投递。
       */
      if (method === 'POST' && url.pathname === '/interrupt') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session' })
        let sessionFile: string
        try {
          sessionFile = resolveSessionFile(sessionsDirOf(activeRoot), req.session) // 同 /events、/answer 的路径门
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        const abort = runningAborts.get(sessionFile)
        if (abort === undefined) return json(409, { error: '该会话没在跑（没有可中断的回合）' })
        abort.abort('user-interrupt')
        return json(200, { ok: true }, NOSNIFF)
      }

      if (method === 'POST' && url.pathname === '/queue') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as {
          session?: unknown
          op?: unknown
          id?: unknown
          content?: unknown
          placement?: unknown
        }
        if (typeof req.session !== 'string' || req.session === '') {
          return json(400, { error: '缺 session', code: 'bad-request' })
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        const content = typeof req.content === 'string' ? req.content : ''
        const id = typeof req.id === 'string' ? req.id : ''
        const placement = req.placement === 'steering' ? 'steering' : req.placement === 'queued' ? 'queued' : undefined
        // 同上：**跑着的那一轮**要能看见这次入队（它读的是活日志的内存 fold 态）
        const log = runningLogs.get(file) ?? (await EventLog.restore(file, { onTruncated: () => undefined }))
        try {
          if (req.op === 'add') {
            const newId = await enqueueInput(log, { content, ...(placement === undefined ? {} : { placement }) })
            return json(200, { id: newId, op: 'add', pending: pendingInputs(log) }, NOSNIFF)
          }
          if (req.op === 'edit') {
            await editInput(log, id, content)
            return json(200, { id, op: 'edit', pending: pendingInputs(log) }, NOSNIFF)
          }
          if (req.op === 'remove') {
            await removeInput(log, id)
            return json(200, { id, op: 'remove', pending: pendingInputs(log) }, NOSNIFF)
          }
          if (req.op === 'steer') {
            await requeueInput(log, id, placement ?? 'steering')
            return json(200, { id, op: 'steer', pending: pendingInputs(log) }, NOSNIFF)
          }
          return json(400, { error: `未知 op：${String(req.op)}（add / edit / remove / steer）`, code: 'bad-request' })
        } catch (error) {
          // core 的用户级错误（空内容 / 待发项不在队列里）如实转成 400——**不吞**
          if (error instanceof LifecycleUserError) {
            return json(400, { error: error.message, code: 'bad-request' })
          }
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      }
      // 流式增量的临时通道（spec/streaming.md 演进节）：**不是**日志通道——`/events` 是重放 + 跟随、
      // 靠 `id = seq` 保证「断线重连 = 重放」；增量是过程态，混进去会破坏那条性质。故这里**可丢**：
      // 队列满就丢帧（丢的只是过程态，最终消息经 `/events` 到达、真相不受影响）。
      if (method === 'GET' && url.pathname === '/live') {
        const name = url.searchParams.get('session') ?? ''
        if (name === '') return json(400, { error: '缺 session', code: 'bad-request' })
        let file: string
        try {
          // 与 /events 同一道路径门（用户可控文件名就那几处）
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        const encoder = new TextEncoder()
        const queue: string[] = []
        const MAX_LIVE_QUEUE = 1024
        let closed = false
        let target: ReadableStreamDefaultController<Uint8Array> | undefined
        const flush = (): void => {
          const c = target
          if (c === undefined || closed) return
          while (queue.length > 0 && (c.desiredSize ?? 1) > 0) {
            try {
              c.enqueue(encoder.encode(queue.shift()!))
            } catch {
              closed = true // 流已关/取消：停止投递（现实的收尾走 abort 那条路）
              return
            }
          }
        }
        const send = (frame: string): boolean => {
          if (closed) return false
          if (queue.length >= MAX_LIVE_QUEUE) return false // **可丢**：满了就不收，计数由广播方记
          queue.push(frame)
          flush()
          return true
        }
        const subscribers = liveSubscribers.get(file) ?? new Set<typeof send>()
        subscribers.add(send)
        liveSubscribers.set(file, subscribers)
        const cleanup = (): void => {
          closed = true
          subscribers.delete(send)
          if (subscribers.size === 0) liveSubscribers.delete(file)
        }
        // 心跳：探活 + 让「连上了」可见（一帧注释，客户端不必等到第一段文字）
        const beat = setInterval(() => {
          void send(HEARTBEAT_FRAME)
        }, HEARTBEAT_MS)
        const stop = (): void => {
          cleanup()
          clearInterval(beat)
        }
        // 客户端断开（适配器把 node 'close' 转成 request.signal）
        request.signal.addEventListener('abort', () => {
          stop()
          try {
            target?.close()
          } catch {
            /* 已经关了 */
          }
        }, { once: true })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            target = controller
            send(': live\n\n')
          },
          pull() {
            flush()
          },
          // **消费者取消**（seam 的唯一取消方式）：不清心跳就是永久泄漏（/events 当初的同一课）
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
      }
      // 会话内模型切换（spec/session-model.md）。目录探不到**不是** 500：回 {models, failure}——
      // 页面据此知道自己看的是不完整清单（上游「isolated provider failures」在单 endpoint 下的对应物）。
      if (method === 'GET' && url.pathname === '/models') {
        const name = url.searchParams.get('session') ?? ''
        let sessionFile: string | undefined
        if (name !== '') {
          try {
            sessionFile = resolveSessionFile(sessionsDirOf(activeRoot), name)
          } catch (error) {
            return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
          }
        }
        const settings = await loadSettings(globalSettingsFile(configDir()))
        const known = stringListSetting(settings, SETTING_MODELS_KNOWN) ?? []
        const { model: current, source } = await modelFor(sessionFile)
        let providerModels: string[] = []
        let failure: string | undefined
        try {
          providerModels = await llmRef.listModels()
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error)
        }
        // 当前值/默认值/已知清单**永远在列表里**——否则 UI 会显示「当前模型不在可选列表」这种自相矛盾
        const defaultModel = stringSetting(settings, SETTING_MODEL_DEFAULT) ?? llmRef.model
        const merged = [...new Set([...providerModels, ...known, current, defaultModel])].filter((m) => m.trim() !== '')
        merged.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        return json(200, {
          current,
          currentSource: source,
          default: defaultModel,
          models: merged,
          providerCount: providerModels.length,
          ...(failure === undefined ? {} : { failure }),
        }, NOSNIFF)
      }
      if (method === 'POST' && url.pathname === '/session-model') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; model?: unknown }
        if (typeof wanted.model !== 'string' || wanted.model.trim() === '') {
          return json(400, { error: '缺 model（非空模型名）', code: 'bad-request' })
        }
        const model = wanted.model.trim()
        let sessionFile: string | undefined
        if (typeof wanted.session === 'string' && wanted.session !== '') {
          try {
            sessionFile = resolveSessionFile(sessionsDirOf(activeRoot), wanted.session)
          } catch (error) {
            return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
          }
        }
        // 校验口径（spec 决策 3）：**清单取到 = 验过**（要求成员资格）；取不到则接受，但如实回 checked:false
        let providerModels: string[] | undefined
        try {
          providerModels = await llmRef.listModels()
        } catch {
          providerModels = undefined
        }
        if (providerModels !== undefined && !providerModels.includes(model)) {
          return json(400, { error: `清单里没有这个模型：${model}`, code: 'model-unavailable' })
        }
        // ① 落日志（真相）② 存默认（新会话起点）
        let seq: number | undefined
        if (sessionFile !== undefined) {
          // 单写者：会话在跑时它的日志归 run 写，这里再写就是两个写者 ⇒ 明拒（spec 的如实记）
          if (channels.has(sessionFile)) {
            return json(409, { error: '该会话正在跑：等这一轮结束再切（切换是给下一个请求用的）', code: 'busy' })
          }
          if (!existsSync(sessionFile)) {
            return json(404, { error: `会话文件不存在：${String(wanted.session)}`, code: 'not-found' })
          }
          try {
            const log = await EventLog.restore(sessionFile, { onTruncated: () => undefined })
            seq = log.snapshot().length + 1
            await log.append({
              sessionId: log.state.sessionId ?? String(wanted.session).replace(/\.jsonl$/u, ''),
              seq,
              ts: new Date().toISOString(),
              type: 'session/model-changed',
              model,
            })
          } catch (error) {
            return json(500, { error: `写会话日志失败：${error instanceof Error ? error.message : String(error)}`, code: 'internal' })
          }
        }
        let defaultSaved = true
        try {
          const settingsFile = globalSettingsFile(configDir())
          await saveSettings(settingsFile, setSetting(await loadSettings(settingsFile), SETTING_MODEL_DEFAULT, model))
        } catch {
          defaultSaved = false // 选择已落日志（真相在），默认没存上要如实说
        }
        return json(200, {
          model,
          checked: providerModels !== undefined,
          session: typeof wanted.session === 'string' ? wanted.session : null,
          ...(seq === undefined ? {} : { seq }),
          defaultSaved,
        }, NOSNIFF)
      }
      // 项目（工作区）选择与切换（spec/settings.md 决策 2/3）：让用户自己选目录，**选中即登记 + 记住 + 当场生效**。
      if (method === 'GET' && url.pathname === '/workspace') {
        const settings = await loadSettings(globalSettingsFile(configDir()))
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        const real = await realpathOrUndefined(activeRoot)
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        return json(200, {
          root: activeRoot,
          name: projectNameOf(activeRoot),
          roots,
          lastActive: stringSetting(settings, SETTING_ACTIVE_WORKSPACE_ROOT) ?? null,
          registered: real !== undefined && findWorkspaceByRoot(log.state, real) !== undefined,
        }, NOSNIFF)
      }
      /**
       * 已登记的工作区列表（spec/settings.md 决策 2/3）：**菜单式切换**的数据面（对齐 dsh 的 Workspaces 菜单）。
       * 只回名字与根（回绝对路径是有意的：这是「选项目」，路径就是产品本身，同 `/fs-dirs`）。
       */
      if (method === 'GET' && url.pathname === '/workspaces') {
        await ensureActiveRootRegistered(activeRoot, configDir())
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        const real = await realpathOrUndefined(activeRoot)
        // `workspaceId` **必须回**：菜单里「移除登记」要靠它（`workspace/unregistered` 按 id 认人）。
        // 活动根合成的那个条目不是登记项（id 用 'active' 占位）⇒ 页面对它**不给**移除动作。
        const 已登记 = log.state.workspaces.map((w) => ({ workspaceId: w.workspaceId, name: w.title, root: w.root }))
        // **把活动根并进来**（启动时用 `cwd`/设置的那个根不一定会被登记）：菜单里否则连「当前」都不出现，
        // 而它是用户最该看到的一项。列表语义 = 「可切换的根」= 已登记 ∪ 当前。
        const 合并 = real === undefined || 已登记.some((w) => w.root === real)
          ? 已登记
          : [{ workspaceId: 'active', name: projectNameOf(activeRoot), root: real }, ...已登记] // 用**规范路径**（登记表里存的也是它，比较才一致）
        return json(200, {
          active: activeRoot,
          workspaces: 合并.map((w) => ({
            workspaceId: w.workspaceId,
            name: w.name,
            root: w.root,
            active: real !== undefined && w.root === real,
            exists: existsSync(w.root), // 目录可能被删/被移走：菜单里如实标出来，别点了才发现
          })),
        }, NOSNIFF)
      }

      // 浏览面（spec/settings.md 决策 2）：**只列目录**、限定在允许根内、空路径 = 第一个根（缺省 HOME）。
      // 本面按设计回吐绝对路径（选项目要的就是路径），与 `/files` 那条「绝不回绝对路径」的纪律不冲突。
      if (method === 'GET' && url.pathname === '/fs-dirs') {
        const settings = await loadSettings(globalSettingsFile(configDir()))
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        try {
          return json(200, await listChildDirs(roots, url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      }
      if (method === 'POST' && url.pathname === '/workspace') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { path?: unknown }
        if (typeof wanted.path !== 'string') return json(400, { error: '缺 path（要切换到的目录）', code: 'bad-request' })
        // 有会话在跑就**明拒**：切根会关掉它正在用的外部资源（LSP/MCP/索引），
        // 与其把它拆一半，不如让用户知道「等它结束再切」（上游那条「不近似」的同一种态度）
        if (channels.size > 0) {
          return json(409, { error: '有会话在跑：切项目会拆掉它正在用的资源，等它结束再切', code: 'busy' })
        }
        const settingsFile = globalSettingsFile(configDir())
        const settings = await loadSettings(settingsFile)
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        let target: string
        try {
          target = await resolvePickableDir(roots, wanted.path)
        } catch (error) {
          const { status, body: errBody } = fileErrorStatus(error)
          return json(status, errBody, NOSNIFF)
        }
        // 顺序有讲究：**先登记、再写设置、最后切换**——任何一步失败都不会留下「记住了但没登记」的半截状态
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        const created = await log.create({ root: target, title: projectNameOf(target) })
        await saveSettings(settingsFile, setSetting(settings, SETTING_ACTIVE_WORKSPACE_ROOT, target))
        await switchRoot(target)
        return json(200, {
          root: activeRoot,
          name: projectNameOf(activeRoot),
          workspaceId: created.workspaceId,
          registered: true,
        }, NOSNIFF)
      }
      /**
       * 注销一条工作区登记（core 的 `WorkspaceLog.unregister` 早就有，2026-09-17 接上面）。
       * **为什么必须给这个入口**：删掉/搬走的目录会一直挂在菜单里（本次事故：143 个测试残留根），
       * 没有移除入口的话用户只能去手改 `workspaces.jsonl`。注销是**墓碑**（`workspace/unregistered` 事件），
       * 同 root 之后再登记会得到新 id——与 core 的口径一致，本面不另立语义。
       * 活动根不许注销（那等于把「我正在这儿」抹掉；切到别处再注销）。
       */
      if (method === 'POST' && url.pathname === '/workspaces/unregister') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { workspaceId?: unknown }
        if (typeof wanted.workspaceId !== 'string' || wanted.workspaceId === '') {
          return json(400, { error: '缺 workspaceId（要注销的登记项，见 GET /workspaces）', code: 'bad-request' })
        }
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        const entry = log.state.workspaces.find((w) => w.workspaceId === wanted.workspaceId)
        if (entry === undefined) return json(404, { error: '没有这条登记（可能已经注销过）', code: 'not-found' })
        const real = await realpathOrUndefined(activeRoot)
        if (real !== undefined && entry.root === real) {
          return json(409, { error: '这是当前工作区：先切到别处再注销', code: 'busy' })
        }
        await log.unregister(entry.workspaceId)
        return json(200, { workspaceId: entry.workspaceId, root: entry.root }, NOSNIFF)
      }

      /**
       * 斜杠命令（`spec/commands.md` 决策 1 的 HTTP 面——**原文就写着「与 UI 批次同做」**）：
       * 用户敲 `/title 新名` 这类**宿主动作**，页面不该把它发给模型（dsh 原文语义
       * *without sending it to the model*）。
       *
       * 与 CLI 的差别只有「谁在调」：命令集是**同一份**（`createBuiltinCommandRegistry`，在 core），
       * 事件语义（`command/run` + `command/done` 落盘、admission miss 不落事件、settle 不抛）
       * 也全部由 core 的注册表保证——本面只做「解析会话文件 → 拿单写者的那个 log → 执行 → 回话」。
       */
      if (method === 'GET' && url.pathname === '/commands') {
        return json(200, { commands: createBuiltinCommandRegistry().list().map((c) => ({ name: c.name, description: c.description })) }, NOSNIFF)
      }
      if (method === 'POST' && url.pathname === '/command') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { logFile?: unknown; line?: unknown }
        if (typeof wanted.line !== 'string' || wanted.line.trim() === '') {
          return json(400, { error: '缺 line（要执行的命令行，形如 /title 新名）', code: 'bad-request' })
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), typeof wanted.logFile === 'string' ? wanted.logFile : '')
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // **不预建空日志**（本仓红线：没有事件的会话文件会污染列表/搜索/导出）——
        // 命令是「对已有会话做的事」，会话还不存在就该先在输入框里说话。
        if (!existsSync(file)) return json(404, { error: '这个会话还没有日志（先发一条消息再敲命令）', code: 'not-found' })
        // 跑着的会话：**写进同一个 EventLog 实例**（单写者，同 /answer 的口径）——
        // 另开一份会让正在跑的那轮看不见这次改名/归档。
        const log = runningLogs.get(file) ?? (await EventLog.restore(file, { onTruncated: () => undefined }))
        const message = await createBuiltinCommandRegistry().execute(log, wanted.line)
        if (message === undefined) {
          // admission miss（名字没注册/形态不对）：core **不落任何事件**，这里如实回 400
          return json(400, { error: `未知命令：${wanted.line.split(/\s+/)[0]}（GET /commands 看可用命令）`, code: 'unknown-command' })
        }
        return json(200, { ok: true, message }, NOSNIFF)
      }

      /**
       * 已安装应用清单（spec/web-ui.md 决策 50）：给「用别的应用打开」列候选。
       * **只枚举、不执行**；非 macOS 如实回空 + `supported:false`（不假装有清单）。
       */
      if (method === 'GET' && url.pathname === '/apps') {
        const roots = opts.appRoots ?? applicationRoots(hostPlatform())
        const apps = roots.length === 0 ? [] : await listApplications(roots)
        return json(200, { platform: hostPlatform(), supported: roots.length > 0, roots, apps }, NOSNIFF)
      }

      /**
       * 宿主动作：在文件管理器里显示工作区 / 用某个应用打开工作区（决策 50）。
       *
       * 面很窄是**有意的**：只对**活动工作区根**动作，路径不来自请求体（没有"打开任意路径"这个口）；
       * `app` 必须是 `/apps` 枚举过的那份清单里的名字（argv 传参、不过 shell ⇒ 没有注入面）。
       * 平台做不到 ⇒ **501 如实说**；启动器早期失败 ⇒ 500 + **它的原话**（吞掉就只剩"点了没反应"）。
       */
      if (method === 'POST' && url.pathname === '/open-external') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { target?: unknown; app?: unknown }
        if (wanted.target !== 'finder' && wanted.target !== 'app') {
          return json(400, { error: "target 只能是 'finder' 或 'app'", code: 'bad-request' })
        }
        let target: { kind: 'finder' } | { kind: 'app'; app: string }
        if (wanted.target === 'finder') {
          target = { kind: 'finder' }
        } else {
          if (typeof wanted.app !== 'string' || wanted.app.trim() === '') {
            return json(400, { error: 'target=app 时缺 app（应用名，取自 GET /apps）', code: 'bad-request' })
          }
          const roots = opts.appRoots ?? applicationRoots(hostPlatform())
          const known = roots.length === 0 ? [] : await listApplications(roots)
          // **只认清单里的名字**：`open -a` 的参数不来自用户字符串（这条是安全边界，不是体验问题）
          if (!known.includes(wanted.app)) {
            return json(400, { error: `不认识这个应用：${wanted.app}（GET /apps 看清单）`, code: 'unknown-app' })
          }
          target = { kind: 'app', app: wanted.app }
        }
        const spec = launchSpecFor(hostPlatform(), target, activeRoot)
        if (spec === null) {
          return json(501, { error: `这个平台（${hostPlatform()}）上做不到「打开工作区」`, code: 'unsupported' })
        }
        try {
          await (opts.openExternal ?? ((s2) => launchDetached(s2)))(spec)
        } catch (error) {
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'launch-failed' })
        }
        return json(200, { ok: true, command: spec.command, args: spec.args }, NOSNIFF)
      }

      /**
       * 会话内切权限档（spec/policy.md 决策 9）：用户在 composer 的芯片上切，**可双向**
       *（放宽与收紧都是用户的显式决定——同行三家都是用户可切；agent 的 escalate 仍只能往高）。
       * 落 `policy/profile` 事件 ⇒ 跨回合、可重放、刷新后还在。**下一次请求生效**（在跑的那轮不打断）。
       */
      if (method === 'POST' && url.pathname === '/session-profile') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; profile?: unknown }
        if (wanted.profile !== 'read-only' && wanted.profile !== 'workspace' && wanted.profile !== 'danger-full') {
          return json(400, { error: "profile 只能是 read-only / workspace / danger-full", code: 'bad-request' })
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), typeof wanted.session === 'string' ? wanted.session : '')
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        if (!existsSync(file)) return json(404, { error: '这个会话还没有日志（先发一条消息再切档）', code: 'not-found' })
        const log = runningLogs.get(file) ?? (await EventLog.restore(file, { onTruncated: () => undefined }))
        const sessionId = log.state.sessionId
        if (sessionId === undefined) return json(409, { error: '会话还没有身份（缺 session/created）', code: 'conflict' })
        await log.append({
          sessionId, seq: log.snapshot().length + 1, ts: new Date().toISOString(),
          type: 'policy/profile', profile: wanted.profile, by: 'user',
        })
        // 生效档跟着更新（下一次 /chat 会再按日志确认一次——这里只是让"当前这轮之后"立刻对）
        effectiveProfile = wanted.profile
        return json(200, { ok: true, profile: wanted.profile, appliesTo: 'next-request' }, NOSNIFF)
      }

      // `@` 引用候选（spec/file-reference.md，M2-2）：补全用，**只回相对路径 + 类型**，不回内容。
      // 候选是「辅助」：路径门与遍历纪律都在 refs.ts（起点复用 M2-3 那道门、子项不跟随软链）。
      if (method === 'GET' && url.pathname === '/refs') {
        try {
          return json(200, await listCandidates(activeRoot, url.searchParams.get('query') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      }
      // 工作区文件读面（spec/web-files.md，M2-3）：右侧文件树的宿主能力。**只读**。
      // 路径一律相对工作区根，走 files.ts 那道五层路径门（相对路径 / 无 .. / isWithinDir / realpath 包含 /
      // 先 lstat 再跟随并复核类型）。**与上游刻意不同的一处**：dsh 的 read 允许工作区外，我们连 read 也 confine。
      if (method === 'GET' && url.pathname === '/files') {
        try {
          return json(200, await listWorkspace(activeRoot, url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      }
      if (method === 'GET' && url.pathname === '/file') {
        // 缺省不传 ⇒ undefined；传了但非数字/越界 ⇒ NaN 落到 readWorkspaceText 判成 400（不在这里悄悄兜底）
        const num = (name: string): number | undefined => {
          const value = url.searchParams.get(name)
          return value === null ? undefined : Number(value)
        }
        try {
          const page = await readWorkspaceText(activeRoot, url.searchParams.get('path') ?? '', {
            offset: num('offset'),
            limit: num('limit'),
          })
          return json(200, page, NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      }
      // 版本探针（spec/web-files.md 决策 7，stat-only）：预览端「变更条」的再探——
      // 不带内容、同一道路径门与同一套错误码（页面据此分辨「文件不在了」与「还是那份」）。
      if (method === 'GET' && url.pathname === '/file-version') {
        try {
          return json(200, await statWorkspaceVersion(activeRoot, url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      }
      // 这个会话此刻**在跑吗**（spec/web-ui.md）：审批条据此决定给不给按钮——
      // 历史里的 `ask/requested` 早已失效，弹一条注定 409 的条子会误导。
      // 提供方**列表**（spec/web-ui.md 决策 42/44）：读/增/改/删/设为当前 + 测连通。
      // 密钥只写不读：回给页面的永远只有「配没配 + 尾四位」，全量值绝不进响应、绝不进日志。
      // **只有一条规则**：解析用哪个提供方 = `activeProvider()`（activeProviderId 指的那条，
      // 缺省/悬空取第一条）——不做「哪个字段有值用哪个」的第二套推断。
      // ── 后台任务（spec/web-jobs.md）：进程内运行态的面 ────────────────────────────────────────
      // 对齐 dsh `ui-jobs`（会话头一个动作列出后台任务）。**如实记边界**：注册表是**进程级**的，
      // 我们的记录里没有「哪个会话起的」这一栏 ⇒ 这里给的是「这个服务进程里的后台任务」，
      // 不是「这个会话的」。本机单用户单工作区的用法下这条差别很小，但不假装有归属。
      if (method === 'GET' && url.pathname === '/tasks') {
        const tasks = backgroundRegistry().list().map((task) => {
          const tail = task.output.length > TASK_OUTPUT_TAIL_CHARS ? task.output.slice(-TASK_OUTPUT_TAIL_CHARS) : task.output
          return {
            taskId: task.taskId,
            command: task.command,
            status: task.status,
            startedAt: task.startedAt,
            ...(task.exitCode === undefined ? {} : { exitCode: task.exitCode }),
            ...(task.truncated === true ? { truncated: true } : {}),
            // 输出只给尾巴（**有界**：面板是「看进展」，不是把 256KB 搬上页面）
            outputTail: tail,
            outputBytes: Buffer.byteLength(task.output),
          }
        })
        return json(200, { tasks }, NOSNIFF)
      }
      if (method === 'POST' && url.pathname === '/task-stop') {
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const taskId = typeof body.taskId === 'string' ? body.taskId : ''
        if (taskId === '') return json(400, { error: '缺 taskId', code: 'bad-request' })
        return json(200, backgroundRegistry().stop(taskId))
      }

      // ── 工作区 git 事实（spec/web-git.md）：**只读派生** ──────────────────────────────────────
      // 跑的是真 git（argv 直传、有超时、有界），事实来自 git 自己——不落盘、不缓存、不进事件日志。
      // 不是仓库不是错误：`{ isRepo: false }`，页面据此不画 git 面。
      if (method === 'GET' && url.pathname === '/git') {
        return json(200, await readGitFacts(activeRoot), NOSNIFF)
      }
      if (method === 'GET' && url.pathname === '/git/diff') {
        const rel = url.searchParams.get('path') ?? ''
        if (rel === '') return json(400, { error: '缺 path', code: 'bad-request' })
        const result = await readGitDiff(activeRoot, rel)
        return json(200, { path: rel, ...result }, NOSNIFF)
      }
      if (url.pathname === '/provider' || url.pathname === '/provider/test') {
        const cfgFile = configFilePath(opts.configHome ?? userConfigDir(process.env))
        const masked = (user: Awaited<ReturnType<typeof loadUserConfig>>) => ({
          providers: (user.providers ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            baseUrl: p.baseUrl,
            model: p.model ?? '',
            contextWindowTokens: p.contextWindowTokens ?? '',
            apiKeySet: typeof p.apiKey === 'string' && p.apiKey !== '',
            apiKeyHint: typeof p.apiKey === 'string' && p.apiKey.length > 4 ? p.apiKey.slice(-4) : '',
          })),
          activeProviderId: activeProvider(user)?.id ?? '',
          configFile: cfgFile,
          // 跑着的这个进程实际在用什么（env 优先、且解析发生在启动/热替换时）
          runningBaseUrl: llmRef.baseUrl,
          runningModel: llmRef.model,
          envOverride: ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY', 'DALUO_LLM_MODEL'].filter((k) => (process.env[k] ?? '') !== ''),
          userConfigEmpty: (user.providers ?? []).length === 0,
          projectDotenv: existsSync(join(opts.cwd ?? process.cwd(), '.env')),
        })
        // 测连通：拿**表单里那份**（或指定/当前的条目）真打一次；密钥留空 ⇒ 用存着的那把
        if (url.pathname === '/provider/test') {
          if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'bad-request' })
          const raw = await request.text()
          let body: unknown
          try {
            body = JSON.parse(raw)
          } catch {
            return json(400, { error: 'body 非 JSON', code: 'bad-request' })
          }
          const req = (typeof body === 'object' && body !== null ? body : {}) as { id?: unknown; baseUrl?: unknown; apiKey?: unknown }
          const saved = await loadUserConfig(cfgFile)
          const byId = typeof req.id === 'string' ? (saved.providers ?? []).find((p) => p.id === req.id) : undefined
          const baseUrl = typeof req.baseUrl === 'string' && req.baseUrl.trim() !== ''
            ? req.baseUrl.trim()
            : (byId?.baseUrl ?? activeProvider(saved)?.baseUrl ?? llmRef.baseUrl)
          const apiKey = typeof req.apiKey === 'string' && req.apiKey !== ''
            ? req.apiKey
            : (byId?.apiKey ?? activeProvider(saved)?.apiKey)
          if (!/^https?:\/\//.test(baseUrl)) return json(400, { error: 'baseUrl 必须以 http:// 或 https:// 开头', code: 'bad-request' })
          const probe = llmRef.withConfig({ baseUrl, ...(apiKey !== undefined ? { apiKey } : {}) })
          const started = Date.now()
          try {
            const models = await probe.listModels()
            return json(200, { ok: true, models: models.length, ms: Date.now() - started, baseUrl }, NOSNIFF)
          } catch (error) {
            // 失败如实转出 provider 的原话（这是「能不能通」的答案本身）
            return json(200, { ok: false, ms: Date.now() - started, baseUrl, error: error instanceof Error ? error.message : String(error) }, NOSNIFF)
          }
        }
        if (method === 'GET') return json(200, masked(await loadUserConfig(cfgFile)), NOSNIFF)
        if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'bad-request' })
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as {
          op?: unknown; id?: unknown; name?: unknown; baseUrl?: unknown; apiKey?: unknown
          model?: unknown; contextWindowTokens?: unknown; clearApiKey?: unknown
        }
        const user = await loadUserConfig(cfgFile)
        const list = [...(user.providers ?? [])]
        const findAt = (id: unknown) => list.findIndex((p) => p.id === id)
        const badUrl = (v: string) => v !== '' && !/^https?:\/\//.test(v)
        const badWin = (v: string) => v !== '' && (!/^[0-9]+$/.test(v) || Number(v) <= 0)
        try {
          if (req.op === 'remove') {
            const at = findAt(req.id)
            if (at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
            list.splice(at, 1)
            // 删掉的正是当前那条 ⇒ 当前改成第一条（**一条规则**：不做"空 id 悬着"）
            const nextActive = user.activeProviderId === req.id ? (list[0]?.id ?? undefined) : user.activeProviderId
            await saveUserConfig(cfgFile, { ...user, providers: list, ...(nextActive !== undefined ? { activeProviderId: nextActive } : {}) })
            if (user.activeProviderId === req.id) applyActive(nextActive, list)
            return json(200, { op: 'remove', ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
          }
          if (req.op === 'activate') {
            const at = findAt(req.id)
            if (at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
            await saveUserConfig(cfgFile, { ...user, activeProviderId: list[at]!.id })
            applyActive(list[at]!.id, list)
            return json(200, { op: 'activate', ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
          }
          // 增/改：给了 id 就是改那条，没给就是新增
          const at = req.id === undefined ? -1 : findAt(req.id)
          if (req.id !== undefined && at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
          const prev = at >= 0 ? list[at]! : undefined
          const baseUrl = typeof req.baseUrl === 'string' ? req.baseUrl.trim() : (prev?.baseUrl ?? '')
          if (baseUrl === '') return json(400, { error: 'baseUrl 必填', code: 'bad-request' })
          if (badUrl(baseUrl)) return json(400, { error: 'baseUrl 必须以 http:// 或 https:// 开头', code: 'bad-request' })
          const win = typeof req.contextWindowTokens === 'string' ? req.contextWindowTokens.trim() : (prev?.contextWindowTokens ?? '')
          if (badWin(win)) return json(400, { error: '上下文窗口必须是正整数（token 数）', code: 'bad-request' })
          const name = typeof req.name === 'string' && req.name.trim() !== '' ? req.name.trim() : (prev?.name ?? providerNameOf(baseUrl))
          // 密钥：只有明确给新值或明确清除时才动它（没提到就保持——「保存一次把密钥抹了」不可能发生）
          const apiKey = req.clearApiKey === true ? undefined
            : typeof req.apiKey === 'string' && req.apiKey !== '' ? req.apiKey
              : prev?.apiKey
          const model = typeof req.model === 'string' ? req.model.trim() : (prev?.model ?? '')
          const entry = {
            id: prev?.id ?? `pv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name,
            baseUrl,
            ...(apiKey !== undefined ? { apiKey } : {}),
            ...(model !== '' ? { model } : {}),
            ...(win !== '' ? { contextWindowTokens: win } : {}),
          }
          if (at >= 0) list[at] = entry
          else list.push(entry)
          // 新增的第一条自动成为当前（否则新配完还得再点一下）
          const activeId = user.activeProviderId ?? entry.id
          await saveUserConfig(cfgFile, { ...user, providers: list, activeProviderId: activeId })
          if (activeId === entry.id) applyActive(entry.id, list)
          return json(200, { op: at >= 0 ? 'update' : 'add', id: entry.id, ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
      }
      // 消息/会话反馈（spec/message-feedback.md）：**薄壳**——校验与落盘都在 core
      // （`recordFeedback`/`retractFeedback`），这里只做「会话文件解析 + JSON 形状」。
      // 它落的是 `feedback/recorded|retracted` 元数据事件：**不启动模型工作**、不进上下文。
      if (url.pathname === '/feedback') {
        const name = method === 'GET' ? (url.searchParams.get('session') ?? '') : ''
        let body: unknown = {}
        let sessionName = name
        if (method === 'POST') {
          const raw = await request.text()
          try {
            body = JSON.parse(raw)
          } catch {
            return json(400, { error: 'body 非 JSON', code: 'bad-request' })
          }
          sessionName = String((body as { session?: unknown }).session ?? '')
        }
        if (sessionName === '') return json(400, { error: '缺 session', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), sessionName)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${sessionName}`, code: 'not-found' })
        // 跑着的那一轮要能看见这次反馈（它读的是活日志的内存 fold 态）——同 /queue 的口径
        const log = runningLogs.get(file) ?? (await EventLog.restore(file, { onTruncated: () => undefined }))
        if (method === 'GET') return json(200, { entries: feedbackEntries(log) }, NOSNIFF)
        const req = body as { op?: unknown; kind?: unknown; rating?: unknown; messageSeq?: unknown; category?: unknown; note?: unknown; id?: unknown }
        try {
          if (req.op === 'retract') {
            await retractFeedback(log, String(req.id ?? ''))
            return json(200, { op: 'retract', entries: feedbackEntries(log) }, NOSNIFF)
          }
          const id = await recordFeedback(log, {
            kind: req.kind === 'session' ? 'session' : 'message',
            ...(req.rating === 'positive' || req.rating === 'negative' ? { rating: req.rating } : {}),
            ...(typeof req.messageSeq === 'number' ? { messageSeq: req.messageSeq } : {}),
            ...(typeof req.category === 'string' ? { category: req.category } : {}),
            ...(typeof req.note === 'string' ? { note: req.note } : {}),
          })
          return json(200, { op: 'record', id, entries: feedbackEntries(log) }, NOSNIFF)
        } catch (error) {
          // 不合规一律 400 + core 的原话（LifecycleUserError 是用户错误，不是 500）
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
      }
      if (method === 'GET' && url.pathname === '/running') {
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        return json(200, { running: channels.has(file) })
      }
      if (method === 'GET' && url.pathname === '/ui.js') {
        return new Response(UI_JS, {
          status: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8', 'content-security-policy': "default-src 'none'" },
        })
      }

      // ── 终端（spec/web-terminal.md）：用户面板用的持久行式 shell ──────────────────────────────
      // 分工与上游一致：id/归属/收尾在注册表（core 的 TerminalRegistry），端点只做 HTTP 那一层。
      // **安全边界如实记**：这条面上的命令是**用户自己敲的**（等于他自己的 shell），所以不走模型那侧的
      // policy/沙箱；让模型也能驱动终端是另一片的事（那时必须进同一道 policy 门，spec 里记着）。
      // cwd 仍钉在工作区内（与 /files 同一道路径门）——要去别处由用户自己的 shell 去 cd。
      if (method === 'GET' && url.pathname === '/terminals') {
        return json(200, { terminals: terminals.list() })
      }
      if (method === 'POST' && url.pathname === '/terminal') {
        const raw = await request.text()
        let body: Record<string, unknown> = {}
        if (raw !== '') {
          try {
            body = JSON.parse(raw) as Record<string, unknown>
          } catch {
            return json(400, { error: 'body 非 JSON', code: 'bad-request' })
          }
        }
        let cwd = activeRoot
        if (typeof body.cwd === 'string' && body.cwd !== '') {
          try {
            cwd = await resolveWorkspacePath(activeRoot, body.cwd)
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
      }
      // 一屏快照（**屏幕模型**：格子 + 光标）。面板按它渲染——真 PTY 上 TUI 与行编辑都只有这一份真相。
      // 管道档返回 501：那时没有屏幕（面板走行式渲染，它自己知道）。
      if (method === 'GET' && url.pathname === '/terminal/screen') {
        const session = terminals.get(url.searchParams.get('id') ?? '')
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const view = session.screenView()
        if (view === null) return json(501, { error: '这个会话没有屏幕（管道档）', code: 'no-screen' })
        return json(200, view, NOSNIFF)
      }
      if (method === 'GET' && url.pathname === '/terminal/read') {
        const session = terminals.get(url.searchParams.get('id') ?? '')
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const num = (name: string): number | undefined => {
          const value = url.searchParams.get(name)
          return value === null ? undefined : Number(value)
        }
        return json(200, session.read({ offset: num('offset'), count: num('count') }), NOSNIFF)
      }
      // 增量流：先给启动那一段（motd），再跟着 shell 一块一块吐（净化过的文本）。
      // 与 /live 同一套骨架（队列 + 心跳 + abort 收尾）——这里没有「可丢」语义：终端输出丢了就真丢了，
      // 所以队列满了返回 false 由心跳那条路如实报（页面会看到 status 帧说「丢过」）。
      if (method === 'GET' && url.pathname === '/terminal/events') {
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
        // 首帧是**整段回滚**（不是只有 motd）：页面据此把这块画成服务端那份真相——
        // 于是「重连/重开这页」也是幂等的（同一份文本覆盖，不会把启动输出画两遍；这个坑活体踩到过）。
        push(frame({ kind: 'snapshot', text: session.read({ count: TERMINAL_SNAPSHOT_LINES }).text, status: session.status() }))
        const off = session.onOutput((chunk) => {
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
      }
      if (method === 'POST' && url.pathname === '/terminal/send') {
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const session = typeof body.id === 'string' ? terminals.get(body.id) : undefined
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        if (typeof body.text !== 'string' || body.text === '') return json(400, { error: '缺 text', code: 'bad-request' })
        if (Buffer.byteLength(body.text) > TERMINAL_WRITE_MAX_BYTES) {
          return json(413, { error: `一次最多写 ${TERMINAL_WRITE_MAX_BYTES} 字节`, code: 'too-large' })
        }
        // 面板那条路**不等就绪**：写进去就返回，输出走 /terminal/events（用户敲键不该被等）。
        // `raw: true` = **按键转发**（一个字节都不加/不改）：真 PTY 上方向键、Tab、Ctrl-C 都靠它。
        const raw = body.raw === true
        session.write(raw || body.submit === false ? body.text : `${body.text}\n`)
        return json(202, { ok: true })
      }
      if (method === 'POST' && url.pathname === '/terminal/resize') {
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const session = typeof body.id === 'string' ? terminals.get(body.id) : undefined
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const cols = typeof body.cols === 'number' ? body.cols : 0
        const rows = typeof body.rows === 'number' ? body.rows : 0
        if (cols <= 0 || rows <= 0) return json(400, { error: '缺 cols/rows', code: 'bad-request' })
        session.resize(cols, rows)
        return json(200, { ok: true, pty: session.usesPty })
      }
      if (method === 'POST' && url.pathname === '/terminal/signal') {
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const session = typeof body.id === 'string' ? terminals.get(body.id) : undefined
        if (session === undefined) return json(404, { error: '没有这个终端会话', code: 'not-found' })
        const signal = body.signal
        if (typeof signal !== 'string' || !TERMINAL_SIGNALS.includes(signal as TerminalSignal)) {
          return json(400, { error: `不认的信号：${String(signal)}`, code: 'bad-request' })
        }
        return json(200, { delivered: session.signal(signal as TerminalSignal) })
      }
      if (method === 'POST' && url.pathname === '/terminal/close') {
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const id = typeof body.id === 'string' ? body.id : ''
        return json(200, { closed: await terminals.close(id) })
      }

      // SSE 事件流（spec/web-transport.md §5）：先按 since 重放，再跟随追加。
      // session 与 /chat 的 logFile 是仅有的两个由**用户输入决定文件路径**的参数 ⇒ 都走 resolveSessionFile（越界 → 400）。
      // 应答审批/提问（spec/ask-channel.md 决策 3）：UI 看到 `ask/requested` 后经它放行/作答。
      if (method === 'POST' && url.pathname === '/answer') {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as Partial<AnswerRequest>
        if (typeof req.session !== 'string' || typeof req.id !== 'string') {
          return json(400, { error: '缺 session / id' })
        }
        // 与 /events 的 `session`、/chat 的 `logFile` **同一条路径门**（用户可控文件名只有这三处）
        let sessionFile: string
        try {
          sessionFile = resolveSessionFile(sessionsDirOf(activeRoot), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        const channel = channels.get(sessionFile)
        if (channel === undefined) {
          // 该会话没有在跑的通道（没跑 / 已结束 / 应答来晚了）——**不静默成功**
          return json(409, { error: '该会话当前没有等待应答的通道（没在跑，或已结束）' })
        }
        try {
          await channel.answer(req.id, {
            ...(typeof req.allow === 'boolean' ? { allow: req.allow } : {}),
            ...(typeof req.answer === 'string' ? { answer: req.answer } : {}),
            ...(Array.isArray(req.selected) ? { selected: req.selected } : {}),
          })
        } catch (error) {
          // 未知/已应答的 id：409（一条决定只用一次——重复沿用必须看得见地失败）
          return json(409, { error: error instanceof Error ? error.message : String(error) })
        }
        return json(200, { ok: true })
      }
      if (method === 'GET' && url.pathname === '/events') {
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 游标：query `since` 优先，其次浏览器断线自动带的 `Last-Event-ID`（两者同义）。
        const rawSince = url.searchParams.get('since') ?? request.headers.get('last-event-id') ?? '0'
        const since = Number(rawSince)
        if (!Number.isFinite(since) || since < 0) return json(400, { error: `since 非法：${rawSince}` })

        const encoder = new TextEncoder()
        // 两条中止来源合并：①客户端断开（适配器把 node 'close' 转成 request.signal）
        // ②**消费者 cancel()**（`response.body.cancel()`）——后者是 seam 的唯一取消方式，
        // 自审实测过：cancel() 空实现时轮询+心跳会永久泄漏、进程挂住。
        const ac = new AbortController()
        // 背压等待的唤醒者：`pull()`（消费者腾出空间）与 `cancel()`（取消）共用这一格
        let wake: (() => void) | undefined
        const onReqAbort = (): void => ac.abort()
        request.signal.addEventListener('abort', onReqAbort, { once: true })
        const stream = new ReadableStream<Uint8Array>(
          {
            start(controller) {
              let closed = false
              const send = (frame: string): void => {
                if (closed) return
                try {
                  controller.enqueue(encoder.encode(frame))
                } catch {
                  // 防御性不变量（现实路径不可达——enqueue 只在流已关/取消时抛，而那两条路都会先 abort）：
                  // enqueue 失败 ⇒ 中止。只置 closed 的话，closed 仅拦住后续 enqueue、拦不住
                  // followSession 的读/轮询主循环（canAccept 看 closed 但循环仍 100% 空转），finally 永不执行。
                  closed = true
                  ac.abort()
                }
              }
              const beat = setInterval(() => send(HEARTBEAT_FRAME), HEARTBEAT_MS)
              // **背压**：队列满（HWM=1）就返回 false → followSession 暂停（游标不前进，既不丢帧也不堆积）
              const canAccept = (): boolean => !closed && (controller.desiredSize ?? 1) > 0
              // **唤醒源**：消费者读走 → `pull()` 被调 → 唤醒 followSession 的背压等待。
              // 少了这一环，队列腾空就没有唤醒源，followSession 只能等下一次轮询 ⇒ 重放被限速到 ~8 帧/秒
              // （自审实测：1000 事件 125 秒；`canAccept` 恒 true 时只要 2ms）。
              // 窗口分析：`canAccept()` 返回 false 到 `demand()` 内重查 desiredSize 之间**没有 await**，
              // 且重查已确认队列非满就立刻返回，故不存在「错过唤醒而永久挂住」的窗口。
              const demand = (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
                // 已中止 / 已关闭 / 队列其实还有空间 → 立刻继续。
                // 重查 `desiredSize` 关掉了竞态窗口：从 `canAccept()` 返回 false 到这里**没有 await**，
                // 消费者回调插不进来；此后若消费者读走，`pull()` 会唤醒我们。
                if (signal.aborted || closed || (controller.desiredSize ?? 1) > 0) { resolve(); return }
                // **中止也要解开这个等待**：否则「队列满 + 断连」会让 followSession 永远卡在这里，
                // 心跳定时器、连接、fiber 一起泄漏。等待本身挂 abort（不依赖 cancel 与 demand 的调用顺序）。
                const onAbort = (): void => { wake = undefined; resolve() }
                signal.addEventListener('abort', onAbort, { once: true })
                wake = (): void => { signal.removeEventListener('abort', onAbort); resolve() }
              })
              void followSession(file, {
                since,
                onFrame: send,
                signal: ac.signal,
                canAccept,
                nextDemand: demand,
                onReset: () => send(RESET_FRAME),
              })
                .catch(() => undefined)
                .finally(() => {
                  clearInterval(beat)
                  request.signal.removeEventListener('abort', onReqAbort)
                  closed = true
                  try { controller.close() } catch { /* 已关 */ }
                })
            },
            pull() {
              const w = wake
              wake = undefined
              w?.() // 消费者腾出空间 → 唤醒背压等待（队列满时这是唯一的唤醒源）
            },
            cancel() {
              ac.abort() // 消费者取消 → 与断连同一条路：停止轮询、清定时器（等待由 demand 的 abort 监听解开）
            },
          },
          // HWM=1：队列里最多压 1 个 chunk，背压立刻生效（内存上界 ≈ 一个 chunk + 新增字节）
          { highWaterMark: 1 },
        )
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            // 任何中间层都别缓冲事件流（spec §5；若将来引入压缩，必须把 text/event-stream 排除）
            'x-accel-buffering': 'no',
          },
        })
      }

      // 只读分页（spec/web-transport.md §6，M1-4）：SSE 解决「边跑边看」；这里解决「打开大会话
      // 先拿最新一页、向上滚再拿更早的」——**传输窗口**问题。session 同走 resolveSessionFile
      // （与 /events、/chat 的 logFile 一起，仅有的用户可控路径参数）。
      if (method === 'GET' && url.pathname === '/page') {
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        const rawLimit = url.searchParams.get('limit') ?? '100'
        const limit = Number(rawLimit)
        const rawFrom = url.searchParams.get('from')
        const from = rawFrom === null ? undefined : Number(rawFrom)
        const rawBefore = url.searchParams.get('before')
        const before = rawBefore === null ? undefined : Number(rawBefore)
        // 有界 + fail loud（不静默回落——回落会让「我明明传了 5000」变成查不出的悬案）
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
          return json(400, { error: `limit 非法：${rawLimit}（1-${MAX_PAGE_LIMIT} 的整数）` })
        }
        if (from !== undefined && (!Number.isInteger(from) || from < 1)) {
          return json(400, { error: `from 非法：${rawFrom}（正整数）` })
        }
        if (before !== undefined && (!Number.isInteger(before) || before < 1)) {
          return json(400, { error: `before 非法：${rawBefore}（正整数）` })
        }
        if (from !== undefined && before !== undefined) {
          return json(400, { error: 'from 与 before 是两个方向的游标，只能传一个' })
        }
        // 与 daluo ls 同款：容忍末行残尾（读侧分页不因 torn tail 拒掉整个会话）。
        // 传输分页、内存全量读：JSONL 无行偏移索引（spec §6 如实记），本机单用户可接受。
        const log = await EventLog.restore(file, { onTruncated: () => undefined })
        const events = log.snapshot()
        const total = events.length > 0 ? events[events.length - 1]!.seq : 0
        // seq 密度由存储层硬校验（seq === 前一条 + 1，loadEvents 非单调即拒）⇒ 下标即 seq-1。
        // 前向：[from, from+limit)；后向：[max(1, before-limit), before)（排他终点——起点−limit 再钳 1
        // 会与本页重叠，钳位破坏半开不变量）；缺省：末尾 limit 条（入口页一次一跳）。
        let window: typeof events
        if (before !== undefined) {
          const end = Math.min(before - 1, events.length)
          window = events.slice(Math.max(0, end - limit), end)
        } else if (from !== undefined) {
          window = events.slice(from - 1, from - 1 + limit)
        } else {
          window = events.slice(Math.max(0, events.length - limit))
        }
        const firstSeq = window.length > 0 ? window[0]!.seq : null
        const lastSeq = window.length > 0 ? window[window.length - 1]!.seq : null
        // 链式游标（翻页不重不漏的唯一保证）：半开窗口 + seq 单调 ⇒ 任意链拼接 = 整份日志。
        // prevFrom = 本页首条 seq（即上一页的 before 值）——不是「首条−limit 钳 1」，见上。
        const nextFrom = lastSeq !== null && lastSeq < total ? lastSeq + 1 : null
        const prevFrom = firstSeq !== null && firstSeq > 1 ? firstSeq : null
        return json(200, {
          session: basename(file),
          events: window,
          firstSeq,
          lastSeq,
          total,
          prevFrom,
          nextFrom,
        })
      }

      /**
       * 用户设置（spec/settings.md 决策 5）：**只暴露白名单里的键**——设置文件里还有工作区根、
       * 模型清单这类别的东西，网页没有理由读写它们（写错了就是把用户的项目配置改坏）。
       * 未知键由 core 的 saveSettings 原样保留（**不是**网页来保）。
       *
       * `profile` 是**只读**回显：权限档由启动环境决定（`DALUO_PROFILE`），把「放宽自己权限」做成
       * 网页可写的开关是个安全决定，不该顺手加进来（要加得单独拍板）。
       */
      if (method === 'GET' && url.pathname === '/settings') {
        const file = globalSettingsFile(configDir())
        const settings = await loadSettings(file)
        return json(200, {
          file,
          // 启动环境那一档（**缺省档**：会话没有 policy/profile 事件时用它）。
          // 会话内可以切（POST /session-profile）——文案与判据在页面侧说清"缺省 vs 会话内"。
          profile: opts.profile ?? null,
          values: {
            theme: normalizeTheme(settings.values[SETTING_UI_THEME]),
            fontSize: clampFontSize(settings.values[SETTING_UI_FONT_SIZE]),
            sendWhileBusy: normalizeSendWhileBusy(settings.values[SETTING_UI_SEND_WHILE_BUSY]),
            processDisplay: normalizeProcessDisplay(settings.values[SETTING_UI_PROCESS_DISPLAY]),
            goalMode: normalizeGoalMode(settings.values[SETTING_UI_GOAL_MODE]),
            modelDefault: stringSetting(settings, SETTING_MODEL_DEFAULT) ?? null,
          },
        }, NOSNIFF)
      }
      if (method === 'POST' && url.pathname === '/settings') {
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return json(413, { error: `请求体超过 ${MAX_BODY_BYTES} 字节上限` })
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        const file = globalSettingsFile(configDir())
        let settings = await loadSettings(file)
        // 只认这四个键（**白名单**，不是「有什么写什么」）；值一律归一化，手改坏的值也能读回来
        if ('theme' in patch) settings = setSetting(settings, SETTING_UI_THEME, normalizeTheme(patch.theme))
        if ('fontSize' in patch) settings = setSetting(settings, SETTING_UI_FONT_SIZE, clampFontSize(patch.fontSize))
        if ('sendWhileBusy' in patch) settings = setSetting(settings, SETTING_UI_SEND_WHILE_BUSY, normalizeSendWhileBusy(patch.sendWhileBusy))
        if ('processDisplay' in patch) settings = setSetting(settings, SETTING_UI_PROCESS_DISPLAY, normalizeProcessDisplay(patch.processDisplay))
        if ('goalMode' in patch) settings = setSetting(settings, SETTING_UI_GOAL_MODE, normalizeGoalMode(patch.goalMode))
        await saveSettings(file, settings)
        return json(200, {
          file,
          values: {
            theme: normalizeTheme(settings.values[SETTING_UI_THEME]),
            fontSize: clampFontSize(settings.values[SETTING_UI_FONT_SIZE]),
            sendWhileBusy: normalizeSendWhileBusy(settings.values[SETTING_UI_SEND_WHILE_BUSY]),
            processDisplay: normalizeProcessDisplay(settings.values[SETTING_UI_PROCESS_DISPLAY]),
            goalMode: normalizeGoalMode(settings.values[SETTING_UI_GOAL_MODE]),
            modelDefault: stringSetting(settings, SETTING_MODEL_DEFAULT) ?? null,
          },
        }, NOSNIFF)
      }

      /**
       * 页面侧插件行（`spec/plugin-ui.md`）：插件交数据 + 宿主侧行为，页面只画。
       *
       * **GET 现问 `get()`**：插件是值的唯一真相，宿主不缓存（缓存就有第二个真相）。
       * 读不出来**如实 500**并说明哪一行——比给个空表安全（空表看起来像"没装插件"）。
       */
      if (method === 'GET' && url.pathname === '/plugin-ui') {
        const { probe } = await buildTools() // 先建/复用工具装配：诊断 probe 决定了装配里有没有那一条
        const asm = await decisionFor(probe)
        try {
          return json(200, { rows: asm.ui.list() }, NOSNIFF)
        } catch (error) {
          return json(500, { error: `插件行读不出来：${error instanceof Error ? error.message : String(error)}` })
        }
      }
      /**
       * 改一行的值：**服务端为准**（不做乐观更新，与 `POST /settings` 同口径）——
       * 返回的是**插件给出的新值**，不是我们以为写进去的值。
       */
      if (method === 'POST' && url.pathname === '/plugin-ui') {
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return json(413, { error: `请求体超过 ${MAX_BODY_BYTES} 字节上限` })
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        if (typeof patch.id !== 'string' || patch.id === '') return json(400, { error: '缺 id', code: 'bad-request' })
        if (!('value' in patch)) return json(400, { error: '缺 value', code: 'bad-request' })
        const { probe } = await buildTools()
        const asm = await decisionFor(probe)
        try {
          const value = await asm.ui.set(patch.id, patch.value)
          return json(200, { id: patch.id, value }, NOSNIFF)
        } catch (error) {
          if (error instanceof PluginUiNotFoundError) return json(404, { error: error.message })
          if (error instanceof PluginUiValueError) return json(400, { error: error.message, code: 'bad-request' })
          // 插件自己的 set 抛了：如实转出原因，不当成功（spec/plugin-ui.md 决策 5）
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
      }

      /**
       * 跨工作区分组列出会话（spec/settings.md 决策 6）：**只读**——别的根只列不写。
       * 读不到（目录没了/没权限）**如实标出来**，不让一个坏根吞掉整张表；缺省排除归档（同单根口径）。
       */
      if (method === 'GET' && url.pathname === '/sessions' && url.searchParams.get('grouped') === '1') {
        const includeArchived = url.searchParams.get('archived') === '1'
        await ensureActiveRootRegistered(activeRoot, configDir())
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        const real = await realpathOrUndefined(activeRoot)
        // **把活动根并进来**（同 `/workspaces`）：启动时用的根不一定被登记过，
        // 不并的话侧栏里连「我正在这个项目里」那一组都不出现。
        const 已登记 = log.state.workspaces
        const 活动根条目 = { workspaceId: 'active', root: real ?? activeRoot, title: projectNameOf(activeRoot) }
        const 根们 = real !== undefined && 已登记.some((w) => w.root === real)
          ? 已登记
          : [活动根条目, ...已登记]
        const groups = await Promise.all(根们.map(async (w) => {
          const active = real !== undefined && w.root === real
          if (!existsSync(w.root)) return { name: w.title, root: w.root, active, exists: false, sessions: [] }
          try {
            // 只对**活动根**传运行态供给。注：这条守卫今天**不可观测**（runningOf 按完整路径查，
            // 别的根的文件不可能命中），它是防御性的——若将来把键改成 basename，它能挡住
            // 「拿甲根的状态说乙根的事」。**别把它当成有判据覆盖**（变异②就是绿的那条）。
            const all = await sessionSummaries(w.root, active ? runningOf : undefined, active ? orderOfRoot(await loadSettings(globalSettingsFile(configDir())), w.root) : undefined)
            return {
              name: w.title, root: w.root, active, exists: true,
              sessions: all
                .filter((r) => includeArchived || r.archived !== true)
                .map(({ archived, ...rest }) => (includeArchived && archived === true ? { ...rest, archived: true } : rest)),
            }
          } catch (error) {
            return { name: w.title, root: w.root, active, exists: true, sessions: [], error: error instanceof Error ? error.message : String(error) }
          }
        }))
        // 活动工作区排最前（用户在看的是它）
        groups.sort((a, b) => Number(b.active) - Number(a.active))
        return json(200, { groups, active: activeRoot }, NOSNIFF)
      }

      // 会话文件列表（`?archived=1` 连同归档一起给——口径与 `daluo ls --archived` 同一条：
      // **缺省排除归档**，否则「归档了还在列表里」看起来就是坏的）
      if (method === 'GET' && url.pathname === '/sessions') {
        const includeArchived = url.searchParams.get('archived') === '1'
        const all = await sessionSummaries(activeRoot, runningOf, orderOfRoot(await loadSettings(globalSettingsFile(configDir())), activeRoot))
        return json(200, {
          sessions: all
            .filter((r) => includeArchived || r.archived !== true)
            .map(({ archived, ...rest }) => (includeArchived && archived === true ? { ...rest, archived: true } : rest)),
          archivedHidden: includeArchived ? 0 : all.filter((r) => r.archived === true).length,
        })
      }

      /**
       * 会话列表的手工顺序（`spec/web-ui.md` 决策 23）：GET 给当前根的次序，POST 写一条。
       *
       * **写的是"用户动过的顺序"**：表里只放被拖动过的那些名字（其余按 mtime 兜底）——
       * 否则每次新会话都得回写一次设置。表里多余的名字（会话被删了）不清理也不报错：
       * 排序时按名字命中，命不中的自然被忽略。
       */
      if (url.pathname === '/sessions/order' && (method === 'GET' || method === 'POST')) {
        const settingsFile = globalSettingsFile(configDir())
        const stored = normalizeSessionOrder((await loadSettings(settingsFile)).values[SETTING_UI_SESSION_ORDER])
        if (method === 'GET') return json(200, { order: stored[activeRoot] ?? [] }, NOSNIFF)
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const names = (typeof body === 'object' && body !== null ? (body as { names?: unknown }).names : undefined)
        if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || n === '')) {
          return json(400, { error: '缺 names（非空字符串数组）', code: 'bad-request' })
        }
        const next = { ...stored, [activeRoot]: names as string[] }
        await saveSettings(settingsFile, setSetting(await loadSettings(settingsFile), SETTING_UI_SESSION_ORDER, next))
        return json(200, { order: names }, NOSNIFF)
      }

      /**
       * 合法分叉锚点（`spec/web-ui.md` 决策 22）：一串 seq，指"这里切下去前缀是自洽的"
       * （前缀里每个 tool-call 都有对应 `tool/result`，同 core 的 `selfContainedBoundaries`）。
       *
       * **为什么让页面来问**：消息上的「分支」只知道那条消息自己的 seq，而它能切的前提是
       * "此刻没有未闭合的工具调用"——页面自己判会变成第二套实现（本仓最忌讳的那种漂移），
       * 让 core 算、页面用来挑**不超过它的最近锚点**，只有一份判定。
       */
      if (method === 'GET' && url.pathname === '/sessions/anchors') {
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}`, code: 'not-found' })
        try {
          const log = await EventLog.restore(file, { onTruncated: () => undefined })
          return json(200, { anchors: selfContainedBoundaries(log.snapshot()) }, NOSNIFF)
        } catch (error) {
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      }

      /**
       * 分支（fork，`spec/web-ui.md` 决策 20）：复制源前缀 + **重写 sessionId** + 落出生记录
       * （core 的 `forkSession`，语义单一来源）。本片只做「fork 整个会话」——
       * 从某条消息分叉（`--at`）要先把回合边界与"工具调用中途不许切"的语义摆到页面上，属下一笔。
       *
       * 跑着的不许 fork：它要读**完整前缀**，而且 `EventLog.restore` 会修末行撕裂（那是写）。
       */
      if (method === 'POST' && url.pathname === '/sessions/fork') {
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; at?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        // `at` = 从这条消息分叉（源 seq）。**校验留给 core**：它比这里知道得多——越界要报范围、
        // 锚点还得落在回合边界（前缀里每个 tool-call 都要有结果），不合法时它会**列出最近的合法锚点**，
        // 那条消息是可行动的（页面照实转给用户，不吞）。
        if (req.at !== undefined && (!Number.isInteger(req.at) || (req.at as number) < 1)) {
          return json(400, { error: '`at` 须为正整数序号', code: 'bad-request' })
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        const 外部分支写者 = runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (runningLogs.has(file) || channels.has(file) || 外部分支写者 !== undefined) {
          const why = 外部分支写者 === undefined ? '该会话正在跑' : writerBusyMessage(外部分支写者)
          return json(409, { error: `${why}：分支要读它的完整前缀，等这一轮结束（或先停止）`, code: 'busy' })
        }
        try {
          // 新文件名与 run/chat 同约定（s-<ts>.jsonl），撞名递增避让 ⇒ 不覆盖既有会话、身份也不撞
          const forked = await forkSession({
            sourceFile: file,
            newFile: makeNewSessionLogFile(activeRoot, Date.now()),
            ...(req.at === undefined ? {} : { atSeq: req.at as number }),
          })
          return json(200, { session: basename(forked.file), forkedFrom: req.session, ...(req.at === undefined ? {} : { at: req.at }) }, NOSNIFF)
        } catch (error) {
          if (error instanceof LifecycleUserError) return json(400, { error: error.message, code: 'bad-request' })
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      }

      /**
       * 会话行操作（对齐 dsh 的 Session actions）：改名 / 归档 / 取回 / 删除。
       *
       * 三条纪律：①**跑着的不许动**（409：日志归跑着的那轮写，改它等于两个写者）；
       * ②已归档的会话**仍可改名**（归档只是从列表里收起来，不是封存）；
       * ③**删除是不可逆的**（会话日志是唯一真相，删掉就没了）——页面上要两步确认，这里只管校验与执行。
       */
      if (method === 'POST' && (url.pathname === '/sessions/rename' || url.pathname === '/sessions/archive' || url.pathname === '/sessions/delete')) {
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; title?: unknown; archived?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        // 在跑吗：本进程的注册表 + **跨进程的写者锁**（另一个 serve/CLI 正在写同一条会话时也拦下）
        const 外部队列写者 = runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (runningLogs.has(file) || channels.has(file) || 外部队列写者 !== undefined) {
          const why = 外部队列写者 === undefined ? '该会话正在跑' : writerBusyMessage(外部队列写者)
          return json(409, { error: `${why}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
        }
        try {
          if (url.pathname === '/sessions/delete') {
            await rm(file) // 删的是**唯一真相**：不可逆，页面必须两步确认
            return json(200, { session: req.session, deleted: true }, NOSNIFF)
          }
          const log = await EventLog.restore(file, { onTruncated: () => undefined })
          if (url.pathname === '/sessions/rename') {
            if (typeof req.title !== 'string' || req.title.trim() === '') {
              return json(400, { error: '缺 title（非空字符串）', code: 'bad-request' })
            }
            await renameSession(log, req.title.trim()) // 空/超长在 core 拒（单一校验来源）
            return json(200, { session: req.session, title: req.title.trim() }, NOSNIFF)
          }
          const archived = req.archived === true
          await setArchived(log, archived)
          return json(200, { session: req.session, archived }, NOSNIFF)
        } catch (error) {
          if (error instanceof LifecycleUserError) return json(400, { error: error.message, code: 'bad-request' })
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      }

      // 会话日志导出（spec/session-export.md）：**原样回吐文件字节**——判据就是「与 JSONL 真相逐字一致」。
      // 刻意**不做**「读进来再序列化回去」：那会丢首行格式头、改变字段顺序/空白，看起来一样却不是真相。
      // dsh 侧是打 ZIP（`session-log-export/src/archive.ts` 的 `streamSessionLogZip`）——我们**不做压缩**：
      // 压缩属于传输关切，而本里程碑的判据恰恰是字节一致（分歧与理由写在 spec 里）。
      if (method === 'GET' && url.pathname === '/sessions/export') {
        const name = url.searchParams.get('session') ?? ''
        let exportFile: string
        try {
          // **用户输入决定文件路径 ⇒ 必须走同一道门**（basename + isWithinDir + realpath 包含）
          exportFile = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        let bytes: Buffer
        try {
          bytes = await readFile(exportFile)
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        return new Response(bytes, {
          status: 200,
          headers: {
            'content-type': 'application/x-ndjson; charset=utf-8',
            // 浏览器有了它才会当下载而不是当页面渲染
            'content-disposition': `attachment; filename="${basename(exportFile)}"`,
            'content-length': String(bytes.byteLength),
          },
        })
      }

      return json(404, { error: `not found: ${method} ${url.pathname}` })
    } catch (error) {
      return json(500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  return {
    fetch: handle,
    launchToken,
    close: async () => {
      // 关闭时释放派生索引的 sqlite 句柄：索引是**进程级复用**的长连接，不释放会在 Windows 上
      // 锁住 .daluo/index/*.sqlite（删目录/重建报 EBUSY；POSIX 因允许 unlink 打开中的文件而掩盖）。
      // 装配失败的 promise 直接吞掉：半路抛错时资源未建成（或已由调用方善后），close 不该再抛。
      const assembly = await toolsAssembly?.catch(() => undefined)
      await assembly?.close()
      // 终端是本进程起的长驻 shell：**必须一起收**，否则服务关了、shell 还挂着（孤儿进程；
      // 上游 terminal 服务的 dispose 同理是 awaited 收尾）。注册表在这个闭包里，所以收在这里。
      await terminals.closeAll()
    },
  }
}

/**
 * IncomingMessage → Fetch `Request`（node:http 适配器的上半）+ 体积是否超限。
 *
 * `signal`：客户端断开时中止——`/events` 靠它停止轮询（否则断连后 watcher 一直转）。
 */
async function toRequest(req: IncomingMessage): Promise<{ request: Request; tooLarge: boolean }> {
  // **不替客户端补 Host**：HTTP/1.0 可以不带 Host，但那种请求没有浏览器参与、
  // 也不该被当作本机同源页面——让围栏去拒（见 evaluateTrust 的「缺 Host → 403」）。
  // URL 需要一个 host 才能构造，故用占位；header 保持 Node 给的原文（可能没有）。
  const method = req.method ?? 'GET'
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') headers[k] = v
    else if (Array.isArray(v)) headers[k] = v.join(', ')
  }
  const withBody = method !== 'GET' && method !== 'HEAD'
  // **传字节不传字符串**：toString('utf8') 会把非 UTF-8 的字节改掉（附件上传判据抓到的真 bug）
  const read = withBody ? await readCappedBytes(req, MAX_BODY_BYTES) : undefined
  const urlHost = headers.host ?? 'localhost' // 仅用于构造 URL；**不会**被当作 Host 传给围栏
  const ac = new AbortController()
  req.on('close', () => ac.abort())
  return {
    tooLarge: read?.tooLarge === true,
    request: new Request(`http://${urlHost}${req.url ?? '/'}`, {
      method,
      headers,
      signal: ac.signal,
      ...(read !== undefined && !read.tooLarge ? { body: read.bytes } : {}),
    }),
  }
}

/**
 * node:http 适配器（下半）：本仓既有调用方与测试都经它。返回值带 `launchToken`，
 * 便于 bin 打印、测试走一次 `/auth`（不是「关掉认证」的开关——认证永远在）。
 */
export function createDaluoServer(opts: DaluoServerOptions): Server & { launchToken: string } {
  const handle = createDaluoFetch(opts)
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const { request, tooLarge } = await toRequest(req)
        if (tooLarge) {
          // 立刻回 413 + **把剩余 body drain 掉（丢弃）**：不掐连接——`req.destroy()` 会让客户端
          // 只看到 RST 而读不到我们的 413（二次自审实测），而「等 drain 完再回」又会让慢 body 干等。
          // drain 不占内存（数据直接丢），连接在后端读完 body 后仍可复用。
          req.resume()
          res.writeHead(413, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: `请求体超过 ${MAX_BODY_BYTES} 字节上限` }))
          return
        }
        const response = await handle.fetch(request)
        const headers: Record<string, string> = {}
        response.headers.forEach((value, key) => { headers[key] = value })
        res.writeHead(response.status, headers)
        // **立刻把响应头推出去**：Node 默认要等到第一次 `write` 才发 head，而 SSE 在「会话还没有任何事件」
        // 时会等到第一帧（最长一个心跳 15s）——客户端（浏览器 EventSource / fetch）在那之前连 200 都看不到，
        // `onopen` 白等 15 秒。这是集成用例耗时 15s 的根因，也是产品级延迟（自审后修）。
        res.flushHeaders()
        if (response.body === null) {
          res.end()
          return
        }
        // **流式**转发（不能用 `await response.text()`：那会把响应体整个缓冲，SSE 这类无限流永远等不到结束，
        // 客户端一个字节都收不到——2026-09-15 由 /events 的集成用例抓到）。`pipe` 同时处理背压与收尾：
        // 客户端断开 → req 'close' → request.signal 中止 → producer 结束 → 这里随之结束。
        const source = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream)
        // 防御性收口（现实路径不可达——但一旦发生就是 uncaughtException 崩进程）：web 流出错时
        // node 流侧若无 'error' 监听，Readable.fromWeb 会把错误直接抛到事件循环。挂上 → 拆连接。
        source.on('error', () => res.destroy())
        source.pipe(res)
      } catch (error) {
        // headers 已发出（流式响应中途出错）不能再补 500——writeHead 会抛 ERR_HTTP_HEADERS_SENT
        // 变成 unhandled rejection；此时唯一诚实的做法是拆连接（客户端看到异常结束，spec/b3-server.md 错误节）。
        if (res.headersSent) {
          res.destroy()
          return
        }
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
      }
    })()
  })
  server.on('close', () => { void handle.close() }) // 终端同在这条路上（见 createDaluoFetch 的 close）
  return Object.assign(server, { launchToken: handle.launchToken })
}
