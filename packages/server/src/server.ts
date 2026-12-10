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
import type { ModsActionManager } from '@daluo/core/internal'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { createReadStream, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, basename, sep, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createLazyModsService } from './mods.ts'

import { applicationRoots, launchDetached, launchSpecFor, listApplications } from './open-external.ts'
import { randomBytes, timingSafeEqual } from 'node:crypto'

import {
  AgentRunner, assembleDecisionContext, createBuiltinCommandRegistry, mergeTools,
  assembleTools, toolResultsDirOf, DEFAULT_SESSION_BUDGET, SESSION_COMPACT_BUDGET, compactBudgetForModel,
  EventLog,
  clampFontSize,
  loadSettingsSync, 外部Hook配置,
  normalizeGoalMode,
  normalizeProcessDisplay,
  normalizeSessionOrder,
  normalizeSendWhileBusy,
  normalizeTheme,
  normalizeUiScale,
  searchSessions,
  sessionTitleOf,
  SETTING_UI_FONT_SIZE,
  SETTING_UI_GOAL_MODE,
  SETTING_UI_PROCESS_DISPLAY,
  SETTING_UI_SCALE,
  SETTING_UI_SESSION_ORDER,
  SETTING_UI_SEND_WHILE_BUSY,
  SETTING_UI_THEME,
  FileSystemSkillProvider,
  RunRegistry,
  SessionLabelError,
  assertLabelsOk,
  labelsOf,
  setLabels,
  SkillRegistry,
  type RunHandle,
  type SkillRoot,
  sessionBudgetFromEnv, verifyBudgetFromEnv
} from '@daluo/core'
// 内部实现面（诊断探针/守卫）——不是 SDK 契约（spec/sdk-surface.md）
import { daluoDirOf } from '@daluo/core'
import { LifecycleUserError, editInput, enqueueInput, forkSession, makeNewSessionLogFile, pendingInputs, removeInput, renameSession, requeueInput, selfContainedBoundaries, setArchived, interruptedCallsReport, // 上一回合没跑完的调用（G3-16）——服务端把它说给运维/日志

  loadProjectDocs, // 项目规范（AGENTS.md / CLAUDE.md）——网页侧起的会话也要按这个仓的规矩干
  共享快照, fileHash, repairLedgerPathOf, } from '@daluo/core/internal'
import { 文件订阅集, 缺省忽略, 自动召回开着, 命令流 } from '@daluo/core/internal'
import { createRouteTable, resolveMaxBodyBytes, type RouteDef } from './routes.ts'
// 响应构造与读体原语（拆分第 1 刀：所有路由模块共用同一份，见 `http-primitives.ts` 头注）
import { NOSNIFF, json, readJsonObject } from './http-primitives.ts'
// R3：错误码词表（spec/web-errors.md）——`json()` 的漏斗用它补码，产品从包入口拿它穷尽 switch
export { DEFAULT_ERROR_CODE, ERROR_CODES, isErrorCode, withErrorCode, type ErrorCode } from './error-codes.ts'
import { withErrorCode } from './error-codes.ts'
import {
  DEFAULT_STATIC_AUTH,
  DEFAULT_STATIC_CACHE_CONTROL,
  DEFAULT_STATIC_CSP,
  MAX_STATIC_BYTES,
  matchStaticMount,
  mimeOf,
  resolveStaticTarget,
  type StaticMount,
} from './static.ts'
import { pluginPageRoutes } from './plugin-page.ts'
import { eventsRoutes } from './events-routes.ts'
import { createLiveHub } from './live-hub.ts'
import { liveRoutes } from './live-routes.ts'
import { fileRoutes } from './file-routes.ts'
import { repoRoutes } from './repo-routes.ts'
import { externalRoutes } from './external-routes.ts'
import { commandRoutes } from './command-routes.ts'
import { authRoutes } from './auth-routes.ts'
import { skillRoutes } from './skill-routes.ts'
import { turnRoutes } from './turn-routes.ts'
import { inputRoutes } from './input-routes.ts'
import { chatRoutes } from './chat-routes.ts'
import { createToolAssembly } from './tool-assembly.ts'
import { 造请求处理器 } from './request-handler.ts'
import { toRequest, urlPathnameOf } from './node-adapter.ts'
// 工作区自动登记三条（拆 `server.ts` 第 26 刀）：纯函数 + 幂等注册，不碰载体状态。
export { shouldAutoRegister, tempRoots } from './workspace-registry.ts'
import { ensureActiveRootRegistered } from './workspace-registry.ts'
import { uiRoutes } from './ui-routes.ts'
import { askRoutes } from './ask-routes.ts'
import { runRoutes } from './run-routes.ts'
import { create运行态, 关闭遥测, 标记在跑会话终止 } from './run-state.ts'
import { settingsRoutes } from './settings-routes.ts'
import { sessionRoutes } from './session-routes.ts'
import { pluginManagementRoutes } from './plugin-management.ts'
import { goalRoutes } from './goal-routes.ts'
import { modsRoutes } from './mods-routes.ts'
import { writerBusyReason } from './writer-guard.ts'
import { 搜索响应 } from './search-route.ts'
import { webRoutes, webShell, type WebServerOptions } from './web.ts'
import { isWithinDir, liveWriterPid, readRepairs, writerBusyMessage } from '@daluo/core/internal'
import { 是会话日志名 } from '@daluo/core/internal'
import type { DiagnosticsProbeFn, ModManager } from '@daluo/core/internal'
import { Context } from '@daluo/cordis'
import { buildThread, buildTrajectory, createAskChannel, createSessionGrants, estimateTokens, liveAsks, measureSessionTokens, type AskChannel, type SessionGrants } from '@daluo/core/internal'
import { computeTurnChanges, undoLastTurn } from './turn-changes.ts'
import { themeStyleTag } from './theme.ts'
import { homedir } from 'node:os'
import { readGitDiff, readGitFacts } from '@daluo/core'
// terminal 能力包（2026-11-05 拆出 core，第 3 刀）：契约跟着搬——网页面板的终端注册表与信号类型
// 从能力包导出面拿（core 公开面不再有终端符号，快照 diff 见 api-surface.json 本次提交）。
import { TerminalRegistry } from '@daluo/terminal'
// 终端面板九条路由（拆分第 2 刀）：注册表由载体持有并 close，根走 getter（切根后新终端落新根）
import { terminalRoutes } from './terminal-routes.ts'
// 模型与提供方设置页四条路由（拆分第 3 刀）：目录/切换/清单/探测只依赖配置目录，不碰载体那坨状态
import { providerRoutes } from './provider-routes.ts'
// 就绪探针（spec/web-readiness.md，2026-12-02）：/ready 查本地依赖、不打模型；/health 一个字不动
import { readinessRoute } from './readiness.ts'
import { createRunAdmission, parseMaxConcurrentRuns } from './concurrency.ts'
// 工作区面五条路由（拆分第 4 刀）：只在「当前根 + 配置目录 + 切根动作」这条线上
import { 切根许可, workspaceRoutes } from './workspace-routes.ts'
import type { PolicyProfile } from '@daluo/core'
import type { AskQuestion } from '@daluo/core/internal'
import { HEARTBEAT_FRAME, HEARTBEAT_MS, RESET_FRAME, followSession, resolveSessionFile } from './events.ts'
import { FileApiError, fileErrorStatus, listWorkspace, rawContentType, readWorkspaceBytes, readWorkspaceText, resolveWorkspacePath, statWorkspaceVersion } from './files.ts'
import { backgroundRegistry } from '@daluo/core/internal'
import { createTeamAssembly, type TeamService } from '@daluo/team'
import { mapBackgroundTask, teamRoutes } from './team-panel.ts'
import { feedbackEntries, recordFeedback, retractFeedback } from '@daluo/core/internal'
import { activeProvider, configFilePath, loadUserConfig, providerNameOf, userConfigDir, type UserImage } from '@daluo/core/internal'
import {
  listChildDirs,
  pickerRoots,
  projectNameOf,
  realpathOrUndefined,
  resolvePickableDir,
  switchableRoots,
} from './project.ts'
import { REFERENCE_PROMPT, listCandidates } from './refs.ts'
import type { LlmClient, Tool, ToolAssembly } from '@daluo/core'
// computer use 能力包（2026-11-05 拆出 core）：CUA 工具由载体自己装配（env 门在能力包里，
// 缺省 off；server 无交互入口 ⇒ 不传 ask，只剩允许列表——与拆前行为一致）。
import { createComputerUseForWorkspace, type ComputerUseAssembly } from '@daluo/computer-use'
import { createTerminalTool } from '@daluo/terminal'
// memory 能力包（2026-11-05 拆出 core，第 5 刀）：store 恢复、三工具与引擎边界段由载体装配。
import { autoExtractBoundary, forgetTool, recallTool, rememberTool, restoreMemoryStores, type MemoryStores } from '@daluo/memory'
import { createLspAssemblyForEnv } from '@daluo/lsp'
import type { SessionIndex } from '@daluo/core'
import type { DecisionAssembly } from '@daluo/core'
import { PluginUiNotFoundError, PluginUiValueError } from '@daluo/core'
import {
  WorkspaceLog,
  findWorkspaceByRoot,
  globalSettingsFile,
  goalModeFromEnv,
  globalWorkspaceRegistryFile,
  listPersonaFiles,
  MAX_PERSONA_BYTES,
  loadSettings,
  PersonaError,
  projectPersonaDir,
  readPersonaText,
  setSetting,
  stringListSetting,
  stringSetting,
  userPersonaDir,
  SETTING_ACTIVE_WORKSPACE_ROOT,
  SETTING_AGENT_PERSONA_FILE,
  SETTING_PICKER_ROOTS,
  SETTING_MODEL_DEFAULT,
  SETTING_PLUGINS_DISABLED,
} from '@daluo/core/internal'

import {
  DEFAULT_SESSION_TTL_MS,
  SESSION_COOKIE,
  evaluateTrust,
  newLaunchToken,
  parseCookies,
  sameToken,
  signSession,
  verifySession,
  type PublicTrustPolicy,
} from './trust.ts'
import { decideAuth, defaultVerifier, LOCAL_PRINCIPAL, type Principal, type RequestVerifier, type Verified } from './auth.ts'
import { resolveChatImages, threadImagesRelative } from './chat-images.ts'

// 传输原语作为**包面**导出：CLI 的 `daluo serve` 要 `resolveServeHost`、嵌入方要自己挂载体时
// 要 `evaluateTrust`/cookie 原语——它们是 spec/web-transport.md 的公开判据，不是内部细节。
export * from './trust.ts'

/**
 * 请求体上限（本机服务的硬化：防一个本机进程用超大 body 把内存吃满）。
 * **R4 起不再是本文件的常量**——它成了三级优先级的**末级兜底**
 * （路由 `maxBodyBytes` > 装配方 `DaluoServerOptions.maxBodyBytes` > `DEFAULT_MAX_BODY_BYTES`），
 * 解析在 `routes.ts` 的 `resolveMaxBodyBytes`（纯函数），消费方只有两个：
 * node:http 适配器（读 body **之前**问 `handle.maxBodyBytesFor`）与处理器（`ctx.maxBodyBytes`）。
 */

import type { AnswerRequest, ChatRequest } from './server-types.ts'
export type { AnswerRequest, ChatRequest } from './server-types.ts'

export const DEFAULT_MAX_EXPORT_BYTES = 64 * 1024 * 1024

// 装配选项的**契约**搬去了 `server-options.ts`（拆 `server.ts` 第 24 刀）；这里只留 re-export，
// 包面符号与形状逐字不变（api-surface.json 零变化）。
export type { DaluoServerOptions } from './server-options.ts'
import type { DaluoServerOptions } from './server-options.ts'

/** 本机免 token 模式下验证器要返回的那个身份（spec/web-transport.md §3 修订）。 */
export { LOCAL_PRINCIPAL }
export type { Verified }

/** 载体 seam 的句柄（spec/web-transport.md §4）。 */
export interface DaluoFetchHandle {
  fetch(request: Request): Promise<Response>
  /**
   * **这个 host 的归属 id**（`D-18`）：同进程多 host 时区分「谁起的后台任务」。
   * 暴露出来是为了**判据能测真路径**（用假 id 起任务等于没测「自己的」），将来桌面壳也靠它给窗口命名。
   */
  hostOwner: string
  /** 本进程 launch token：bin 打印给本机用户；测试据它走一次 `/auth`。 */
  launchToken: string
  /**
   * **真实匹配顺序的只读视图**（内建 + 装配方注入，按优先级排好）——诊断/自审用。
   * R1 的核心承诺是"加端点不必改核心文件"，这一项是它的**可自审性**：装配方能看到自己那条
   * 有没有被谁挡住、覆盖有没有生效。
   */
  routes: readonly RouteDef[]
  /**
   * **run 注册表**（R10）：装配方直接查/验它——诊断、自测、"这条记录的任务在跑吗/结果怎样"。
   * 与 HTTP 的 `/runs` 是**同一份事实**（端点只是它的一个只读投影）。
   */
  runs: RunRegistry
  /**
   * **mod 管理器**（`X-03`）：桌面端画 mod 面的唯一来源，与 CLI 共用 core 的加载器 / 限额。
   * 惰性：没访问不读 `<configHome>/plugins`（接线见 `./mods.ts`）。
   */
  readonly mods: ModsActionManager
  /**
   * **这条 (方法, 路径) 的请求体上限**（R4；`spec/web-transport.md` §7）。
   *
   * 为什么要有它：body 是在**派发（含路由匹配）之前**读进来的，所以 node:http 适配器必须能自己问出
   * "这条请求的上限是多少"，否则路由级 `maxBodyBytes` 形同虚设（请求在进到处理器之前就被兜底值掐了）。
   * 它走的是**同一张路由表**（`endpointRoutes.match`）——不复制匹配逻辑，就不会有第二条匹配规则。
   */
  maxBodyBytesFor(method: string, pathname: string): number
  /**
   * **当前工作区根**——与全部路由读的是同一个值（`POST /workspace` 切换后跟着变）。
   * 为什么暴露：启动行要如实报「根是什么、从哪来」（`workspaceRootSource`）。容器里配置目录一旦持久化/共享，
   * 重启后根会跟着漂到设置里上次那个工作区，而此前没有任何输出说明这一点
   * （2026-12-02 下游审查 issue #8，`postmortem/0017-repro-issue8-10-before.txt`：cwd 在 A、agent 跑在 B、零行日志）。
   */
  workspaceRoot(): string
  /** 这个根是**从哪来的**（显式 cwd / 设置里上次的项目 / 进程 cwd / 运行中切换）——「静默继承」必须报得出来。 */
  workspaceRootSource(): WorkspaceRootSource
  /** 释放长连接资源（LSP/MCP/派生索引）——与 server.close 同源，可单独调。 */
  close(): Promise<void>
}

/**
 * 工作根的来源（`handle.workspaceRootSource()`；启动行据此说明「根是从哪来的」，spec/settings.md 决策 3 修订）。
 * 四种各是一档，`settings` 与 `process` 的区别正是下游踩到的那个坑：「启动就继承」与「回落到进程 cwd」。
 */
export type WorkspaceRootSource =
  /** 装配方显式给了 `cwd`（CLI 的 `--cwd`）——显式优先这一档。 */
  | 'cwd'
  /** 没给 cwd、用户级设置里记着上次的工作区且目录还在——**静默继承就是这一档**。 */
  | 'settings'
  /** 都没有（没记过 / 目录已不在）：回落 `process.cwd()`。 */
  | 'process'
  /** 本次进程里经 `POST /workspace` 切过。 */
  | 'switched'

/**
 * 附件收件箱（spec/attachments.md 决策 1/2）：`<工作区>/.daluo/uploads`。
 * **上限不另开特例**——就是请求体上限：给上传开一个更大的口子等于在传输硬化上开洞，
 * 而这个功能要的是「小文件收件箱」（1MB ≈ 25 万 token 文本）。超限如实告诉用户另一条路（直接 cp 进工作区）。
 */
import { MAX_UPLOAD_SUFFIX, UPLOADS_SUBDIR, looksLikeText, readCappedBody, readCappedBytes, safeUploadName } from './request-body.ts'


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

/** 分页单页上限（spec/web-transport.md §6）：有界——分页的意义就是传输窗口，不设限等于没分页。 */
const MAX_PAGE_LIMIT = 1000

/**
 * 会话摘要（spec/web-ui.md 的侧栏）：`title` 取 `session/renamed` 的**投影**（不是另存一份）、
 * `lastActiveMs` 取 mtime——D5 的侧栏要显示「标题 + 相对时间」，而 dsh 的侧栏正是这两样。
 * **一条坏日志不中断整表**（同 `daluo ls` 的容错）：restore 失败的仍列出，只是没有标题。
 */

import { orderOfRoot, sessionSummaries, sessionsDirOf, type SessionRunningOf } from './session-summaries.ts'
/** 常量时间比较两个 token —— 已提到 `trust.ts`（`auth.ts` 的默认验证器也要用），此处保留导入方引用。 */

export function createDaluoFetch(opts: DaluoServerOptions): DaluoFetchHandle {
  /**
   * 每会话的运行中通道（spec/ask-channel.md 决策 3）：`/answer` 必须拿到**跑那个会话的通道**——
   * 应答要写进同一个 `EventLog` 实例（单写者），而实例是 run 内部建的，故按 logFile 索引。
   */
  /** 本 host 的归属 id（`D-18`）：同进程多 host 时区分「谁起的后台任务」，见 `host-scope.ts`。 */
  const hostOwner = `host-${Math.random().toString(36).slice(2, 10)}`
  const channels = new Map<string, AskChannel>()
  /**
   * 每会话的**权限授予账本**（`spec/permission-response.md` 决策 3）：`allow-session` 选中后，
   * 本会话内该工具免这道确认。按 logFile 索引（与 `channels` 同款）——**授予是会话级的**，
   * 不是进程级的（进程级会让 A 会话批的事在 B 会话生效）。
   *
   * 一份账本两个口：**写**在通道（`ask-channel` 的 `settle`）、**读**在 dispatch 的 ask 分支
   * （经 `RunInput.sessionGrants`）——两处指向同一实例，所以「批了就生效」不需要额外同步。
   */
  const grantsBySession = new Map<string, SessionGrants>()
  const grantsFor = (file: string): SessionGrants => {
    const 已有 = grantsBySession.get(file)
    if (已有 !== undefined) return 已有
    const 新 = createSessionGrants()
    grantsBySession.set(file, 新)
    return 新
  }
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
  /** mods 服务（惰性；目录 `<configHome>/plugins`，与 CLI 同一约定）。 */
  const modsBridge = createLazyModsService(configDir, () => activeRoot, opts.env ?? process.env)
  const modsServiceOf = () => modsBridge.get()
  const modsOf = () => modsServiceOf().manager
  /**
   * **请求级会话权限档**。异步上下文跟着每个 HTTP 请求的调用链走，并发会话互不串台。
   * `/chat` 在恢复本会话日志后进入该上下文；`policy.getProfile()` 等下游每次用时才读。
   * `undefined` = 本请求会话没有 `policy/profile` 事件 → 落回启动档。
   */
  const 请求档 = new AsyncLocalStorage<PolicyProfile | undefined>()

  /**
   * 当前请求生效的权限档（**用时才读**，与 policy 的 `getProfile` 同一份定义）。
   *
   * 为什么提出单个来源：Guardian 也要读它——「完全放开」必须真的全部放行；两处各写一份
   * `?? 'danger-full'` 迟早漂。为什么必须是 AsyncLocalStorage：工具装配按根缓存、policy 的
   * `getProfile` 是闭包，若用进程级变量，B 会话切档会改掉 A 正在跑的工具派发（GitHub #123）。
   */
  const 现档 = (): PolicyProfile => 请求档.getStore() ?? opts.profile ?? 'danger-full'
  /** 非 `/chat` 的 run 入口也按会话日志绑定请求档（目前是 `/team/wake`）。 */
  const withSessionProfile = async <T>(file: string, work: () => Promise<T>): Promise<T> => {
    const log = await EventLog.restore(file, { onTruncated: () => undefined })
    return 请求档.run(log.state.profile, work)
  }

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
  /**
   * **根的来源**（issue #8）：三档取值链本身是对的（spec/settings.md 决策 3 修订——用户在界面里选了项目、
   * 重启还给他是惊喜不是惊吓），缺的是「落在哪一档」没有任何输出。这里如实记下，经句柄交给启动行。
   */
  let 根来源: WorkspaceRootSource = opts.cwd !== undefined ? 'cwd' : 记住的工作区 !== undefined ? 'settings' : 'process'
  let activeRoot = opts.cwd ?? 记住的工作区 ?? process.cwd()
  const runner = new AgentRunner()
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
  /**
   * 用户配置里当前那条提供方（**带 `models` 清单**）——每模型窗口要用它（决策 64）。
   *
   * **为什么现读而不是缓存**：装配时读一次的文件很小（几 KB），相对一次 LLM 调用可以忽略；
   * 换来的是**不会有过期缓存**（用户在界面改完清单，下一次请求就该按新窗口算——
   * 「改完立刻生效」是与 `llmRef` 同一条纪律，而缓存最容易在这里失守）。
   * 读不到就当没有（窗口回落到 `compact`）：配置坏了不该让 run 起不来。
   */
  const activeProviderCfg = async (): Promise<ReturnType<typeof activeProvider>> => {
    try {
      return activeProvider(await loadUserConfig(configFilePath(opts.configHome ?? userConfigDir(process.env))))
    } catch {
      return undefined
    }
  }
  /**
   * **装配期 fail loud**（`spec/budget-duration-observability.md`、`spec/web-transport-public-deploy.md` AC-11）：
   * 这些旋钮写错了不该等到第一次 `/chat`（成 500）或第一次切根（成 500）才暴露。纯校验，返回值不缓存。
   */
  const 配置env = opts.env ?? process.env
  sessionBudgetFromEnv(配置env)
  verifyBudgetFromEnv(配置env)
  切根许可(配置env, opts.trust)
  /**
   * **会话级并发闸的上限**（`spec/web-concurrency.md`）：本机缺省不限（行为逐字不变），对外模式缺省 4；
   * `DALUO_SERVE_MAX_CONCURRENT_RUNS=0` 显式不限。在这里解析一次，装配期就把非法值炸掉。
   */
  const maxConcurrentRuns = parseMaxConcurrentRuns(配置env, opts.trust)
  const compact = opts.compact ?? { ...SESSION_COMPACT_BUDGET } // 共享常量（spec/compaction.md 演进节）
  const launchToken = opts.launchToken ?? newLaunchToken()
  const sessionTtlMs = opts.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS

  /**
   * **工具桥**（拆 `server.ts` 第 23 刀）：工具 / 模型选择 / 决策点 / 技能 / 静态响应。
   * 装配的缓存、按根失效、三份资源的释放都在 `tool-assembly.ts`；载体只把注入面交进去。
   *
   * 这里解构出的是**函数引用**（它们在那份闭包里，函数声明提升 ⇒ 解构此刻已可用）：
   * 端点表与各路由模块按名字拿到它们，与拆分前逐字相同。
   */
  const 工具 = createToolAssembly({
    opts,
    root: () => activeRoot,
    configDir,
    llm: () => llmRef,
    profile: 现档,
    // **唯一活动会话的通道**（issue #70）：工具装配按根缓存、不认会话；并发时给 undefined 让
    // Guardian 的 review 确认 fail-safe 偏拒，而不是落到「最后开跑的那个」通道上串台。
    singleActiveChannel: () => (channels.size === 1 ? [...channels.values()][0] : undefined),
    mods: modsServiceOf,
  })
  const { buildTools, modelFor, modelCatalog, decisionFor, pageAssembly, buildSkills, skillGrants, serveStatic } = 工具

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
  /** 运行中的 TeamService（按会话文件；`/team` 的「运行中」只能来自它，见 team-panel.ts 头注）。 */
  const teamServices = new Map<string, TeamService>()
  // 运行态接线（run 注册表 + 工具登记 + 遥测）：拆去 `run-state.ts`；`handle.runs` 仍暴露给装配方。
  const { runs, toolActivity, telemetry, 自建遥测 } = create运行态({ ...(opts.telemetry === undefined ? {} : { injected: opts.telemetry }), env: opts.env ?? process.env, configDir: configDir() })
  const runAdmission = createRunAdmission(() => runs.list({ status: 'running' }).length, maxConcurrentRuns)
  /** 给会话摘要用：这个文件此刻在本进程里跑着吗（**只对活动根有意义**，见 SessionSummary 的注释）。 */
  const runningOf: SessionRunningOf = (file) => runs.list({ status: 'running' }).some((r) => r.logFile === file)
  /** `/live` 的广播面（订阅者表 + 丢帧计数 + 命令流转发）：拆 `server.ts` 第 11 刀搬去 `live-hub.ts`。 */
  const liveHub = createLiveHub()
  /** 终端会话表（spec/web-terminal.md）：一个浏览器面板一枚持久 shell；服务关闭时全部收掉。 */
  const terminals = new TerminalRegistry()
  /** 工作区变更订阅集（spec/file-watch.md；`G2-40`）：**按根复用**盘面监听，订阅者按 `taskId` 隔离。 */
  const watches = new 文件订阅集()

  /**
   * 切换活动工作区根（spec/settings.md 决策 3）：**改根 + 作废三份按根缓存**——
   * 装配里捕获了旧根（policy 白名单、会话检索索引、结构图都按旧根建过），不换就等于
   * 「界面说切了、底下没切」。下一次请求按新根懒重建（细节在 `tool-assembly.ts`）。
   */
  async function switchRoot(next: string): Promise<void> {
    if (next === activeRoot) return
    activeRoot = next
    根来源 = 'switched' // 「这次进程里换过」要与「启动就继承」区分得开（issue #8）
    await 工具.invalidate()
  }

  /** 静态挂载（spec/web-static.md）：缺省一个都不开；装配方传进来。 */
  const staticMounts: readonly StaticMount[] = opts.staticMounts ?? []
  /** 内建 UI 是否注册（缺省开；`ui: false` = 把 `/` 让给产品的 SPA）。 */
  const uiEnabled = opts.ui !== false
  /**
   * **认证通道**（R5 + R6 后半）：缺省 = 本机 launch token 那个验证器（与现状逐字等价）。
   * 装配方传自己的就整条换掉——四档声明与 `roles` 照常作用在它认出来的身份上。
   */
  const verifier: RequestVerifier = opts.verifier ?? defaultVerifier({ launchToken, now: () => Date.now() })
  /** 内建 UI 页面的 CSP：缺省与本次改动前的字面量逐字相同（`DEFAULT_STATIC_CSP`）。 */
  const uiCsp = opts.uiCsp ?? DEFAULT_STATIC_CSP

  /**
   * **端点表**（spec/web-routing.md；R1 声明式路由 + R6 路由级 auth）。
   *
   * 迁移策略（用户口径「**去除硬编码、不采取兼容模式**」）：把原来的 `if (method === … && url.pathname === …)`
   * **逐组搬进这张表，搬完即删那一组的 if**——同一端点任何时刻只有一条路。表尾那段"尚未迁移"的
   * if 链会逐组缩短直到归零（两道结构闸钉住：`url.pathname ===` 计数归零 + 本表条数 = 迁移前分支数）。
   *
   * 处理器体**逐字保留**（含它们闭包到的变量——本表建在 `createDaluoFetch` 里，与原来的 if 同一个作用域），
   * 只把 `url`/`method` 换成从 `ctx` 取——改体是另一件事，混在一起没法审。
   */
  const 端点定义: RouteDef[] = [
    // 存活与登录两条（拆 `server.ts` 第 16 刀）：`/health` 与 `/auth`（只认 launch token，不认当前根）。
    ...authRoutes({ launchToken, sessionTtlMs }),
    // 就绪探针（spec/web-readiness.md）：四项本地检查、不打模型。`userProviderConfigured` 读用户配置（异步），
    // 配置坏了当没有——探针自己不许 500。
    readinessRoute({
      root: () => activeRoot,
      configDir,
      env: opts.env ?? process.env,
      userProviderConfigured: async () => {
        try {
          const p = activeProvider(await loadUserConfig(configFilePath(configDir())))
          return p !== undefined && typeof p.apiKey === 'string' && p.apiKey !== ''
        } catch {
          return false
        }
      },
    }),
    // 技能清单（`spec/builtin-skills.md` §2）：Web `/` 菜单的补全来源，只回可斜杠触发的名字与描述
    ...skillRoutes({ buildSkills, root: () => activeRoot }),
    // 会话生命周期一条（拆 `server.ts` 第 22 刀）：`POST /chat` —— 建 run → 装工具/技能/决策点 → 跑一轮 → 收尾。
    // 收的是那几张**跨请求共享表**的引用与一个可变量（`llmRef`）：单写者，另开一份会撞「已被外部改动」。
    ...chatRoutes({
      maxConcurrentRuns,
      runAdmission,
      root: () => activeRoot,
      configDir,
      opts,
      runner,
      runs,
      runningLogs,
      toolActivity, telemetry,
      channels,
      teamServices,
      live: liveHub,
      grantsFor,
      llm: () => llmRef,
      setRequestProfile: (value) => { 请求档.enterWith(value) },
      // 当前生效档（与 policy 的 getProfile 同一来源 `现档()`）：技能插值执行器只在全权档真跑
      currentProfile: 现档,
      buildTools,
      buildSkills,
      skillGrants,
      decisionFor,
      modelFor,
      activeProviderCfg,
      compact,
      newLogFile,
      mods: modsServiceOf,
      compactForModelResolver,
    }),
    // 页面外壳与插件 UI 面板三条（拆 `server.ts` 第 20 刀）：`GET /` 与 `GET|POST /plugin-ui`。
    // 它们只读**按根缓存的决策点装配**——与 `/chat`、插件页共用同一份（分两份就是静默漂移）。
    ...uiRoutes({
      assembly: pageAssembly,
      shell: {
        themeCss: () => themeStyleTag(homedir()).css,
        uiCsp,
        webDir: opts.webDir,
        ...(opts.version === undefined ? {} : { version: () => opts.version! }),
      },
      buildTools,
      decisionFor,
    }),
    // 回合与轨迹四条（拆 `server.ts` 第 17 刀）：`/trajectory` `/thread` `/turn-changes` `/turn-undo`。
    ...turnRoutes({ root: () => activeRoot, runningLogs, runningOf }),
    // 输入面六条（拆 `server.ts` 第 19 刀）：`/search` `/upload` `/queue` `/interrupt` `/command/stop`。
    ...inputRoutes({ root: () => activeRoot, runningLogs, runs, channels, runningOf, configDir, buildTools }),
    // 过程态 SSE 一条（拆 `server.ts` 第 11 刀）：`/live` 跟**过程**（可丢、无游标），与 `/events` 分工。
    ...liveRoutes({ root: () => activeRoot, hub: liveHub }),
    // 模型与提供方设置页四条路由（拆分第 3 刀）：`/models`、`/session-model`、`/provider`、`/provider/test`
    ...providerRoutes({
      resolveSession: (name) => resolveSessionFile(sessionsDirOf(activeRoot), name),
      configDir,
      // **项目根 = 当前活动根**，与其余全部路由同一个来源（2026-12-02 下游审查 issue #10，`postmortem/0017`）。
      // 此前是 `opts.cwd ?? process.cwd()`——跳过了「设置里上次的项目」那一档：不传 cwd 而设置里记着项目时，
      // 会话/文件/git 全在记着的那个根，唯独设置页认为项目根是进程 cwd（`projectDotenv` 报 false，
      // 而跑着的那份正读着 `.env`）。同一个旋钮两个入口两套待遇——与 planMode / sessionCompactBudget /
      // skillRoots 是同一个形状。
      projectRoot: () => activeRoot,
      // 页面「env 覆盖了哪些键」要与跑着的那一份同源（serve 下凭证在 `.env` 里）
      env: opts.env ?? process.env,
      // getter：`applyActive` 会整条换掉它，按值传等于给模块一个旧连接的快照
      llmRef: () => llmRef,
      modelFor,
      modelCatalog,
      applyActive,
      runningOf,
      channels,
    }),
    // 工作区面五条路由（拆分第 4 刀）：`/workspace`(GET/POST)、`/workspaces`、`/workspaces/unregister`、`/fs-dirs`
    ...workspaceRoutes({
      root: () => activeRoot,
      configDir,
      switchRoot,
      // 运行中切根的许可（spec/web-transport-public-deploy.md 二）：对外模式默认拒；门在两条切根 handler 的最前面
      switchAllowed: () => 切根许可(opts.env ?? process.env, opts.trust),
      ensureRegistered: (r) => ensureActiveRootRegistered(r, configDir()),
      runningCount: () => runs.list({ status: 'running' }).length,
      pendingAsks: () => channels.size,
    }),
    // 内建命令两条（拆 `server.ts` 第 15 刀）：`/commands` 与 `/command`（写进同一份活日志）。
    ...commandRoutes({ root: () => activeRoot, runningLogs }),
    // 宿主侧四条（拆 `server.ts` 第 14 刀）：`/apps` `/open-external` `/session-profile` `/refs`。
    // 平台与「打开」都是注入点（判据验得到别的平台分支、拦得下真进程）。
    ...externalRoutes({
      root: () => activeRoot,
      profile: opts.profile ?? null,
      hostPlatform,
      ...(opts.appRoots === undefined ? {} : { appRoots: opts.appRoots }),
      ...(opts.openExternal === undefined ? {} : { openExternal: opts.openExternal }),
      runningLogs,
    }),
    // 工作区文件面五条（拆 `server.ts` 第 12 刀）：`/files` `/file` `/file/raw` `/file-version` `/watch`。
    ...fileRoutes({ root: () => activeRoot, watches }),
    // 读侧三条线（拆 `server.ts` 第 13 刀）：`/tasks` `/task-stop`（后台任务）、`/git*`、`/feedback`。
    ...repoRoutes({ root: () => activeRoot, profile: opts.profile ?? null, runningLogs, hostOwner }),
    // 模块 13（spec/web-ui.md）：团队 / 子智能体 / 后台任务的路由体在 team-panel.ts，这里只注入运行态入口。
    ...teamRoutes({ sessionsDir: () => sessionsDirOf(activeRoot), running: (file) => runningOf(file) || runningLogs.has(file), liveWriterPid, writerBusyMessage, service: (file) => teamServices.get(file), hostOwner, projectDir: () => activeRoot, withSessionProfile }),
    // 模块 18（spec/web-ui.md）：目标 / 计划模式的用户写入口（spec/goal-ops.md、spec/plan-mode.md）。
    ...goalRoutes({
      resolveSession: (name) => resolveSessionFile(sessionsDirOf(activeRoot), name),
      // 「在跑 / 外部写者」的判定单一来源是 `writer-guard.ts`（与 /sessions/* 同一份，别在这里手抄第二份）
      busyReason: (file) => writerBusyReason({ runningOf, runningLogs, channels }, file),
    }),
    // 运行态四条（拆 `server.ts` 第 9 刀）：`/running` 与 `/runs*`（注册表由载体持有，这四条只读）。
    ...runRoutes({ maxConcurrentRuns, root: () => activeRoot, runs, runningOf, runningLogs, toolActivity }),
    // 终端面板九条路由（拆分第 2 刀搬去 `terminal-routes.ts`）：注册表由载体持有，根走 getter
    ...terminalRoutes({ terminals, root: () => activeRoot, env: opts.env ?? process.env }),
    // 授权应答面三条（拆 `server.ts` 第 8 刀）：`/answer` / `/grants` / `/grants/revoke`。
    // 收的是两张表的**引用**：账本是会话级、通道是每 run 的临时件，读写必须落在同一实例上。
    ...askRoutes({ root: () => activeRoot, channels, grantsBySession }),
    // 会话事件读两条（拆 `server.ts` 第 7 刀）：`/events`（SSE 跟随）与 `/page`（分页快照）。
    ...eventsRoutes({ root: () => activeRoot }),
    // 设置与人格五条（拆 `server.ts` 第 10 刀）：`/settings`（GET/POST）与 `/personas`。
    ...settingsRoutes({ root: () => activeRoot, configDir, profile: opts.profile ?? null }),
    // 页面侧插件的素材面与数据面（spec/plugin-page.md）：路由与处理器都在 plugin-page.ts，
    // 这里只把「按根缓存的决策点装配」注入进去（它属于载体）。
    ...pluginPageRoutes(pageAssembly),
    // 模块 11「插件」页（spec/web-ui.md）：列表读的是**同一次装配**；启停只写设置 + 弃旧装配
    //（下一条消息重新装配 ⇒ 立即生效，不重启 serve；内置/注册表在服务端 403，不允许停止）。
    ...pluginManagementRoutes({
      assembly: pageAssembly,
      settingsFile: () => globalSettingsFile(configDir()),
      reload: () => 工具.invalidateDecision(),
    }),
    // Vite 前端的带 hash 资源（`spec/web-frontend.md` 决策 3）：`/assets/*`，处理器在 `web.ts`。
    // 与内建 UI 走同一条让位规则——`ui: false` 时产品 SPA 占 `/`，不该被内建前端截走
    // （R2「谁占 `/` 由装配方定」）。
    ...(uiEnabled ? webRoutes({ assembly: pageAssembly, themeCss: () => themeStyleTag(homedir()).css, uiCsp, webDir: opts.webDir }) : []),
    // 会话面十一条（拆 `server.ts` 第 6 刀）：列表/顺序/锚点/分叉/改名/归档/标签/删除/导出 + `/tokens`。
    // 只依赖「当前根（getter）+ 配置目录 + 本进程运行态」——切根后 `root()` 自己跟上。
    ...sessionRoutes({
      root: () => activeRoot,
      configDir,
      runningOf,
      runningLogs,
      channels,
      newLogFile, // `POST /sessions` 与 `/chat` 共用同一个编号器
      ensureActiveRootRegistered: () => ensureActiveRootRegistered(activeRoot, configDir()),
      maxExportBytes: opts.maxExportBytes ?? DEFAULT_MAX_EXPORT_BYTES,
    }),
    // mods 面（桌面端渲染用；拉取式，树不进事件流）
    ...modsRoutes({ mods: modsOf }),
  ]

  /**
   * **内建 UI 的端点**（`GET /`，P6 起是 React 外壳）：`opts.ui === false` 时从表里摘掉，
   * 把 `/` 让给装配方的 SPA（R2「谁占 `/` 由装配方定」）。
   * 用**摘表**而不是"派发时特判跳过"：后者等于它还占着路径（只是拒绝服务），
   * 而这里要的是**让位**——路径真正回到静态挂载手里。
   */
  const 内建UI路径 = ['/'] as const
  /** 装配方注入的在**前**：同具体度时先登记的先赢（`sort` 稳定）⇒ 产品能显式覆盖内建那条。 */
  const endpointRoutes = createRouteTable([
    ...(opts.routes ?? []),
    ...(uiEnabled ? 端点定义 : 端点定义.filter((r) => !内建UI路径.includes(r.path as (typeof 内建UI路径)[number]))),
  ])

  // HTTP 装配（`request-handler.ts`）：信任围栏 → 授权 → 路由表 → 静态挂载 → 404。
  const { fetchHandler, maxBodyBytesFor } = 造请求处理器({
    routes: endpointRoutes, staticMounts, verifier, hostOwner, serveStatic,
    ...(opts.trust === undefined ? {} : { trust: opts.trust }),
    ...(opts.maxBodyBytes === undefined ? {} : { maxBodyBytes: opts.maxBodyBytes }),
  })

  return {
    fetch: fetchHandler.fetch,
    hostOwner,
    launchToken,
    // 真实匹配顺序的只读视图（内建 + 注入，已按优先级排好）：装配方能自审"我那条有没有被挡住"
    routes: endpointRoutes.list(),
    // R10：装配方直接查/验注册表（诊断、测试断言、产品自己做进度面板）
    runs,
    // mods：惰性建，首次访问才读 `<configHome>/plugins`（见 `modsOf`）
    get mods() { return modsOf() },
    // R4：适配器在**读 body 之前**问上限（body 是在派发/匹配之前读进来的）
    maxBodyBytesFor,
    // 根与它的来源（issue #8）：全部路由读的同一个 activeRoot + 它落在取值链的哪一档
    workspaceRoot: () => activeRoot,
    workspaceRootSource: () => 根来源,
    close: async () => {
      // **先给在跑的会话补终止记录**（`D-24` 选 A：只标终止）——放在资源释放之前：
      // 后面的 `工具.close()` 即使失败，终止事实也已经落地；本函数逐条 try/catch，绝不阻塞关闭。
      await 标记在跑会话终止(runningLogs)
      // 关闭时释放派生索引的 sqlite 句柄：索引是**进程级复用**的长连接，不释放会在 Windows 上
      // 锁住 .daluo/index/*.sqlite（删目录/重建报 EBUSY；POSIX 因允许 unlink 打开中的文件而掩盖）。
      // 装配失败的 promise 直接吞掉：半路抛错时资源未建成（或已由调用方善后），close 不该再抛。
      // 三份进程级资源（工具/CUA/插件装配）：派生索引的 sqlite 句柄在 Windows 上会锁住
      // `.daluo/index/*.sqlite`；插件 `ctx.effect` 里可能 spawn 子进程/开监听/挂 watcher。
      // 装配失败的 promise 直接吞掉：半路抛错时资源未建成（或已由调用方善后），close 不该再抛。
      // mods 服务是私有 Context 的进程内资源：即使工具装配 close 抛错也要收
      try {
        await 工具.close()
      } finally {
        modsBridge.dispose()
      }
      // 后台任务同样是进程内运行态；**只停自己的**（`D-18`：不加归属会杀掉别的窗口的活，实测过）。
      backgroundRegistry().shutdown({ owner: hostOwner })
      // 终端是本进程起的长驻 shell：**必须一起收**，否则服务关了、shell 还挂着（孤儿进程；
      // 上游 terminal 服务的 dispose 同理是 awaited 收尾）。注册表在这个闭包里，所以收在这里。
      await terminals.closeAll()
      // 变更订阅的盘面监听同样是进程级资源：服务关了还挂着就是泄漏的文件描述符。
      watches.close()
      liveHub.dispose() // 命令流是进程级登记：服务这层只借它的帧，关了就把订阅摘掉（登记本身不归服务）
      await 关闭遥测(telemetry, 自建遥测)
    },
  }
}


/**
 * node:http 适配器（下半）：本仓既有调用方与测试都经它。返回值带 `launchToken`，
 * 便于 bin 打印、测试走一次 `/auth`（不是「关掉认证」的开关——认证永远在）。
 */
/**
 * 按模型解压缩预算（`G5-57`）：子运行换了模型（子代理 / workflow node / 成员 / 席位）时，窗口要跟着换 ——
 * 模型属性，沿用父的要么触发过晚（撞 400）、要么每轮白压。与「本 run 预算」同一张表、同一套回落。
 */
export function compactForModelResolver(
  provider: Parameters<typeof compactBudgetForModel>[0],
  compact: Parameters<typeof compactBudgetForModel>[2],
  env: Record<string, string | undefined>,
): (model: string) => Parameters<typeof compactBudgetForModel>[2] {
  return (model) => compactBudgetForModel(provider, model, compact, env)
}

export function createDaluoServer(opts: DaluoServerOptions): Server & {
  launchToken: string
  hostOwner: string
  routes: readonly RouteDef[]
  runs: RunRegistry
  /** 当前工作区根及其来源（与 `DaluoFetchHandle` 同一份；CLI 的启动行从这里读）。 */
  workspaceRoot: () => string
  workspaceRootSource: () => WorkspaceRootSource
  dispose: () => Promise<void>
} {
  const handle = createDaluoFetch(opts)
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        // R4：**读 body 之前**先问这条 (方法, 路径) 的上限——用与派发**同一张表**解析，
        // 于是路由级 `maxBodyBytes` 在适配器这一层就生效（否则请求在进处理器之前就被兜底值掐了）。
        const 本次上限 = handle.maxBodyBytesFor(req.method ?? 'GET', urlPathnameOf(req.url))
        const { request, tooLarge } = await toRequest(req, 本次上限)
        if (tooLarge) {
          // 立刻回 413 + **把剩余 body drain 掉（丢弃）**：不掐连接——`req.destroy()` 会让客户端
          // 只看到 RST 而读不到我们的 413（二次自审实测），而「等 drain 完再回」又会让慢 body 干等。
          // drain 不占内存（数据直接丢），连接在后端读完 body 后仍可复用。
          req.resume()
          res.writeHead(413, { 'content-type': 'application/json' })
          // R3：这条在 `json()` 之前就返回了（体还没读完，派发层还没进场），形状必须与别处**逐字同源**
          res.end(JSON.stringify(withErrorCode(413, { error: `请求体超过 ${本次上限} 字节上限` })))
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
  return Object.assign(server, {
    launchToken: handle.launchToken,
    hostOwner: handle.hostOwner,
    routes: handle.routes,
    runs: handle.runs,
    workspaceRoot: handle.workspaceRoot,
    workspaceRootSource: handle.workspaceRootSource,
    // 显式收口入口：`close` 事件里的 `handle.close()` 是 fire-and-forget（浏览器端关闭路径不该等），
    // 而**程序化关闭**（CLI 的 SIGINT、测试、宿主）需要 `await` 到资源真收完。
    dispose: handle.close,
  })
}
