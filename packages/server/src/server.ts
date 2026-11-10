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
import { createReadStream, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join, basename, sep, resolve } from 'node:path'
import { tmpdir } from 'node:os'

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
} from '@daluo/core'
// 内部实现面（诊断探针/守卫）——不是 SDK 契约（spec/sdk-surface.md）
import { daluoDirOf } from '@daluo/core'
import { LifecycleUserError, editInput, enqueueInput, forkSession, makeNewSessionLogFile, pendingInputs, removeInput, renameSession, requeueInput, selfContainedBoundaries, setArchived, interruptedCallsReport, // 上一回合没跑完的调用（G3-16）——服务端把它说给运维/日志

  loadProjectDocs, // 项目规范（AGENTS.md / CLAUDE.md）——网页侧起的会话也要按这个仓的规矩干
  共享快照, fileHash, repairLedgerPathOf, } from '@daluo/core/internal'
import { 文件订阅集, 缺省忽略, 自动召回开着 } from '@daluo/core/internal'
import { 命令流 } from '@daluo/core/internal'
import { createRouteTable, resolveMaxBodyBytes, type RouteDef } from './routes.ts'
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
  readStaticFile,
  resolveStaticTarget,
  type StaticMount,
} from './static.ts'
import { pluginPageRoutes } from './plugin-page.ts'
import { pluginManagementRoutes } from './plugin-management.ts'
import { goalRoutes } from './goal-routes.ts'
import { 搜索响应 } from './search-route.ts'
import { webRoutes, webShell, type WebServerOptions } from './web.ts'
import { isWithinDir, liveWriterPid, probeProvider, readRepairs, writerBusyMessage } from '@daluo/core/internal'
import { 是会话日志名 } from '@daluo/core/internal'
import type { DiagnosticsProbeFn } from '@daluo/core/internal'
import { Context } from '@daluo/cordis'
import { buildThread, buildTrajectory, createAskChannel, createSessionGrants, estimateTokens, liveAsks, measureSessionTokens, type AskChannel, type SessionGrants } from '@daluo/core/internal'
import { computeTurnChanges, undoLastTurn } from './turn-changes.ts'
import { themeStyleTag } from './theme.ts'
import { homedir } from 'node:os'
import { readGitDiff, readGitFacts } from '@daluo/core'
// terminal 能力包（2026-11-05 拆出 core，第 3 刀）：契约跟着搬——网页面板的终端注册表与信号类型
// 从能力包导出面拿（core 公开面不再有终端符号，快照 diff 见 api-surface.json 本次提交）。
import { TerminalRegistry, type TerminalSignal } from '@daluo/terminal'
import type { PolicyProfile } from '@daluo/core'
import type { AskQuestion } from '@daluo/core/internal'
import { HEARTBEAT_FRAME, HEARTBEAT_MS, RESET_FRAME, followSession, resolveSessionFile } from './events.ts'
import { FileApiError, fileErrorStatus, listWorkspace, rawContentType, readWorkspaceBytes, readWorkspaceText, resolveWorkspacePath, statWorkspaceVersion } from './files.ts'
import { backgroundRegistry } from '@daluo/core/internal'
import { createTeamAssembly, type TeamService } from '@daluo/team'
import { mapBackgroundTask, teamRoutes } from './team-panel.ts'
import { feedbackEntries, recordFeedback, retractFeedback } from '@daluo/core/internal'
import { activeProvider, configFilePath, loadUserConfig, normalizeProviderModels, providerNameOf, saveUserConfig, userConfigDir, visionForModel, type UserImage } from '@daluo/core/internal'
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
  saveSettings,
  setSetting,
  stringListSetting,
  stringSetting,
  userPersonaDir,
  SETTING_ACTIVE_WORKSPACE_ROOT,
  SETTING_AGENT_PERSONA_FILE,
  SETTING_PICKER_ROOTS,
  SETTING_MODEL_DEFAULT,
  SETTING_MODELS_KNOWN,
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

export interface ChatRequest {
  prompt: string
  /** 流式（spec/streaming.md 演进节）：页面发 true，增量经 `/live` 出；缺省 false（不改既有 API 行为）。 */
  stream?: boolean
  sessionId?: string
  logFile?: string
  /**
   * **这次 run 的关联标签**（R14；spec/run-registry.md「R14」节）：产品在"记录 42"这个按钮上触发 run，
   * 当下就知道它属于哪条业务实体，随请求给出最直接（清单 R14 那句 `RunInput.metadata`）。
   *
   * - 与**会话标签**（R25 的 `session/labels`）**共用一套词汇与上限**（`assertLabelsOk`：32/64/256），
   *   形状不合法回 400；**不新开第二套"run 专属元数据"概念**（同一 notion 的两个存放点）。
   * - **不给**（`undefined`）⇒ 快照开跑那一刻的会话标签（会话本身就是信封，R25）；
   *   **给空对象**（`{}`）⇒ 显式清空、**不继承**——两种"空"必须分得开，否则产品没法起一条与实体无关的 run。
   */
  meta?: Record<string, string>
  /**
   * 用户随这句附的图（模块 17，`spec/web-ui.md` 模块 17）：**只给工作区相对路径**
   * （上传响应里的 `path`）。服务端自己过路径门、读字节、按字节头认类型与尺寸
   * （不采信客户端报的 mediaType/bytes），解析成 `message/user.images` 的绝对路径引用。
   * 缺省 = 纯文本；带图但当前模型没声明视觉输入时，core 会如实记一行「没随请求发送」。
   */
  images?: readonly { path: string }[]
}

/** `/answer` 的请求体（spec/ask-channel.md 决策 3）：对一条 `ask/requested` 作答。 */
export interface AnswerRequest {
  /** 会话文件名（与 `/events` 的 `session` 同一条路径门）。 */
  session: string
  /** 待应答项 id（从 `/events` 的 `ask/requested` 里取）。 */
  id: string
  /** kind=permission：是否放行。 */
  allow?: boolean
  /**
   * kind=permission：回了**哪个按钮**（`ask/requested.permissionOptions` 里的 `optionId`；
   * `spec/permission-response.md`）。认不出的 id 由通道的解析层拒（409，不静默降级）。
   */
  optionId?: string
  /** kind=permission：**改后批准**——改写后的输入（会重过 policy 再执行）。 */
  modifiedInput?: unknown
  /** kind=question：自由文本答案与选中的 label。 */
  answer?: string
  selected?: string[]
}

/** 会话导出缺省上限（64 MiB）：超过就该走「分段/外部工具」，而不是让服务端把整份拉进内存。 */
export const DEFAULT_MAX_EXPORT_BYTES = 64 * 1024 * 1024

export interface DaluoServerOptions extends WebServerOptions {
  llm: LlmClient
  /** 会话落盘目录基准（缺省 process.cwd()——同 CLI 的 .daluo/sessions 约定）。 */
  cwd?: string
  /**
   * 页面页脚展示的版本（缺省空串 ⇒ 页脚不显示）。由宿主注入 `cliVersion()`——server 包自己
   * 的 package.json 版本与用户装的 `daluo` 命令版本不是同一个数（monorepo 里两包各自升），
   * 页脚要报的是**用户真正在跑的那个**。
   */
  version?: string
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
   * `createLspAssemblyForEnv(cwd, env).probe`（@daluo/lsp，第 6 刀拆出后）生成后传入。
   * 生命周期归调用方（建议 server 'close' 时关）。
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
   * 会话导出（`/sessions/export`）的**体积上限**（字节；缺省 64 MiB）。
   * 超过 ⇒ **413 + 什么都不读**（`G2-41`：先预扫体积，别把一次导出变成一次内存事故）。
   * **判据必须注入**（写一个真 64 MiB 的夹具是浪费）：同 `configHome` / `openExternal` 先例。
   */
  maxExportBytes?: number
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
   * **结构化**权限确认通道（`spec/permission-response.md`）：与 `askUser` 同款约定（缺省走内建通道，
   * 显式传入则覆盖），但带**请求方给的选项**与「**改后批准**」。
   * 内建通道这一侧由 `/answer` 收 `optionId` / `modifiedInput`（页面按 `ask/requested.permissionOptions` 渲染按钮）。
   */
  askPermission?: (
    request: import('@daluo/core/internal').PermissionRequest,
  ) => Promise<import('@daluo/core/internal').PermissionAnswer>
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
  /**
   * **静态资源挂载**（spec/web-static.md；R2）。装配方声明「哪个 URL 前缀对应磁盘上哪个目录」，
   * 基座负责按 URL 取文件、管 MIME 与 CSP、跑 SPA fallback。缺省空数组 = 一个静态面都不开。
   *
   * 谁占 `/` 由这份数组决定（产品 SPA 想要 `/` 就挂 `/`）——基座不替装配方做路径归属的优先级魔法；
   * 内建 UI 那条 `/` 是**路由表里的端点**，要让位得由装配方自己从表里去掉（本片不动那条默认行为）。
   */
  staticMounts?: readonly StaticMount[]
  /**
   * 是否注册**内建 UI** 的端点（`GET /`，P6 起是 React 外壳）；缺省 `true`。
   *
   * **这是「谁占 `/` 由装配方定」的开关**（R2 的附带要求）：产品的 SPA 要占根，就传 `false`——
   * 那两条从路由表里摘掉，`/` 归静态挂载。做成显式开关而不是"看见挂了 `/` 就自动让位"，
   * 是因为静默让位会让「内建 UI 突然不见了」变成一件要靠猜的事。
   */
  ui?: boolean
  /**
   * **装配方注入的路由**（R1 的核心承诺；spec/web-routing.md 破坏性变更第 3 条）。
   *
   * 没有这个口子的话，R1 只把**基座内部**那 58 条分支改成了声明式——**产品仍然加不了一个端点**，
   * 还得自己写 fetch wrapper 包在基座前面（那正是 R1 存在的理由）。
   *
   * **与内建同形时注入的赢**（同名同方法、或同具体度）：装配方是"最后说话的人"，
   * 而"把内建那条换掉"是合法需求（产品的 `/settings` 不该被基座的接住）。顺序写死在建表前，
   * 且 `handle.routes` 能看到真实匹配顺序——覆盖是**可见的**，不是静默的。
   */
  routes?: readonly RouteDef[]
  /**
   * **请求体上限的全局缺省**（R4；`spec/web-transport.md` §7）。缺省 = `DEFAULT_MAX_BODY_BYTES`
   * （1 MiB，与改动前逐字相同 ⇒ 不配它行为**逐字不变**）。
   *
   * 优先级：**路由 `RouteDef.maxBodyBytes` > 这个 > 内建缺省**。
   * 两类用途分清楚：①"整个部署都该更宽/更严"（内网归档服务）用这个；②"**某一条上传**要 5MB"用路由级
   * ——`spec/attachments.md` 决策 1 说过「给上传开一个更大的口子等于在传输硬化上开洞」，
   * 所以单条上传的放大必须落在那条路由的声明上，不是把全局撑大。
   * 不是正整数 ⇒ **装配期抛**（fail loud）。
   */
  maxBodyBytes?: number
  /**
   * **具名角色子代理**（R9；`spec/subagent-roles.md`）：产品声明它的角色（persona + 工具白名单 +
   * 可选 model），HTTP 会话里模型**只能按名选**，改不了角色的内容。
   *
   * - **缺省不声明 = 现状逐字不变**（模型仍可用 `subagent` 的 `tools` 参数自己限定子代理工具面）。
   * - 白名单里的名字必须在这个装配方的工具集里存在，否则**该轮装配就抛**（fail loud，
   *   不是"悄悄少给一个工具"）——所以这条选项写错会在第一次请求就报出来。
   */
  subagentRoles?: readonly import('@daluo/core').SubagentRole[]
  /**
   * **技能接缝（R15）**：`runner.run` 早就收 `input.skills`，但**服务端此前一个技能都不传**
   * （这条路全文没有 `skills` 这个词）⇒ HTTP 会话里 `skillCandidates = []`、**技能工具压根不注册**。
   * 两个口子，语义如下（spec/skills-portability.md）：
   * - `skillRoots`：便利缝——额外发现根，**排在四个默认根之前**（产品仓里的技能同名时优先）。
   * - `skills`：整条接管（来源不止文件系统时：远程/打包/MCP）。
   * 两个都给 ⇒ **`skills` 赢**，并且装配期 warn 一句（不静默）。
   * **缺省什么都不传 = 现状**（HTTP 会话依然没有技能）——不去偷偷扫用户的 home：
   * 那会让"会话里突然冒出一堆技能"变成没人能解释的事。
   */
  skills?: SkillRegistry
  skillRoots?: readonly SkillRoot[]
  /**
   * **额外只读可及根（R16）**：这些目录里的文件**读得到**（含 bash 把其中的脚本当程序跑），
   * **但写仍然拒**。装配时会自动并入 `skillRoots` 的目录——技能根与策略根是同一份事实，
   * 分两处写必然漂（spec/skills-portability.md）。
   */
  readOnlyRoots?: readonly string[]
  /**
   * **认证通道（R6 后半；spec/auth-principal.md）**：给定请求回「你是谁 + 走哪条通道」，
   * 认不出回 `undefined`（抛异常也按认不出处理 ⇒ 401，不是 500）。
   *
   * 缺省 = 本机 launch token 那个验证器（cookie 走签名+有效期、bearer 走常量时间比较），
   * 身份是 `{ id: 'local', roles: ['owner'] }`——**与 R1/R6 落的现状逐字等价**。
   * 产品接自己的 OIDC/JWT 会话就传这个：路由上声明的四档与 `roles` 会照常作用在它认出来的身份上。
   */
  verifier?: RequestVerifier
  /**
   * **信任围栏策略**（spec/web-transport.md §8 对外模式）：不传 = 本机 loopback
   * （围栏行为与本次改动前**逐字相同**）；传了则把 Host 的允许集从「只有 loopback」
   * 换成「loopback + 声明的那一个公开主机」，且带 Origin 的请求必须严格等于声明的公开源。
   *
   * 为什么做成装配方的声明而不是「看绑定地址自动放宽」：围栏放宽的后果是 RCE 外流，
   * 那件事必须是**显式写下来的一行**，不能由另一个配置间接推出来（推出来就没人对它负责）。
   * 绑定地址那一侧同一口径——`resolveServeHost` 只在拿到这个策略时才放行非 loopback。
   */
  trust?: PublicTrustPolicy
  /**
   * 内建 UI 页面的 CSP（缺省 = `DEFAULT_STATIC_CSP`，与本次改动前的字面量**逐字相同**）。
   * R2 要的「可配 CSP」对基座自己的页面同样成立——否则产品想放宽 `img-src https:` 还得改基座源码。
   * 注意它只作用于 HTML 响应；`/assets/*` 的静态资源响应不带 CSP（对 JS/CSS 本来就基本无效）。
   */
  uiCsp?: string
}

/** 本机免 token 模式下验证器要返回的那个身份（spec/web-transport.md §3 修订）。 */
export { LOCAL_PRINCIPAL }
export type { Verified }

/** 载体 seam 的句柄（spec/web-transport.md §4）。 */
export interface DaluoFetchHandle {
  fetch(request: Request): Promise<Response>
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
   * **这条 (方法, 路径) 的请求体上限**（R4；`spec/web-transport.md` §7）。
   *
   * 为什么要有它：body 是在**派发（含路由匹配）之前**读进来的，所以 node:http 适配器必须能自己问出
   * "这条请求的上限是多少"，否则路由级 `maxBodyBytes` 形同虚设（请求在进到处理器之前就被兜底值掐了）。
   * 它走的是**同一张路由表**（`endpointRoutes.match`）——不复制匹配逻辑，就不会有第二条匹配规则。
   */
  maxBodyBytesFor(method: string, pathname: string): number
  /** 释放长连接资源（LSP/MCP/派生索引）——与 server.close 同源，可单独调。 */
  close(): Promise<void>
}

/**
 * **JSON 响应的唯一漏斗**（R3；spec/web-errors.md）：`status >= 400` 时经 `withErrorCode` 补 `code`
 * ——能由状态码推出的（400/401/403/404/405/409/413/415/500/501）不必每条手写，于是**不会漂移**
 * （改前实测：202 处错误响应里 36 处没有 code）。要更具体的码就在 payload 里显式写（`busy` 之于 409）。
 *
 * 抛出的三种情形（码不在词表 / 状态码没缺省码又没给 / 体不是对象）都会落进派发层的 `try`
 * ⇒ 最坏是一条带 `code: 'internal'` 的 500，而不是空 body。
 *
 * 注入路由（`RouteDef.run` 返回的 `Response`）**不经过这里**——产品自己的信封是它自己的事（决策 1）。
 */
function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(withErrorCode(status, body)), {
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
interface SessionSummary { name: string; title?: string; /** **缺省排序键**（`G3-23`）：创建时间（毫秒）——首事件 `ts` 是权威来源，读不到回落文件名 `s-<ts>.jsonl`。 */ createdAtMs: number; /** 最近活动（文件 mtime；仍如实给，只是**不再当排序键**——避免列表随活跃上下跳）。 */ lastActiveMs: number; archived: boolean; waiting?: true; running?: true; /** 被崩溃修复过（G8-25，spec/repair-observability.md）：修复账本非空才写 —— 与 waiting/running 同档，缺项不占位。 */ repaired?: true; /** 关联标签（R25；spec/session-events.md）：非空才写。**不参与 fold**，纯可查标识。 */ labels?: Readonly<Record<string, string>>; /** 出生记录（fork 的源文件与切点）；根会话没有。 */ forkedFrom?: { readonly file: string; readonly seq: number } }

/** 首事件 ts → 毫秒（解析不出来 ⇒ undefined，交给回落）。 */
function 首事件ts(ts: string | undefined): number | undefined {
  if (ts === undefined) return undefined
  const ms = Date.parse(ts)
  return Number.isFinite(ms) ? ms : undefined
}

/** 文件名里的创建时间（`s-<ts>.jsonl`）——首事件 ts 读不到时的**回落**（不是主来源）。 */
function createdAtMsFromName(name: string): number {
  const m = /^s-(\d+)\.jsonl$/.exec(name)
  return m === null ? 0 : Number(m[1])
}

/** 取某个根的手工顺序（设置里 `ui.sessionOrder` 的 [root]；没有就是空表 ⇒ 全按**创建时间**）。 */
function orderOfRoot(settings: { values: Record<string, unknown> }, root: string): string[] {
  return normalizeSessionOrder(settings.values[SETTING_UI_SESSION_ORDER])[root] ?? []
}

/**
 * 进程内运行态（只有活动根问得出答案）。
 *
 * 列表这一段的**派生结果**走共享快照（`G10-39`，spec/shared-snapshot.md）：指纹（`size:mtime:账本mtime`）
 * 没变的会话**不重折**、条目**按引用复用**（实测：52 会话 / 1.3 MB 从每次 ≈25 ms 降到只做 stat）。
 * 快照**不是第二真相**：指纹对不上就重派生，整份删掉重建与逐轮重算等价（可丢弃）。
 */
type SessionRunningOf = (file: string) => boolean
/** 快照里的条目 = 除 `running` 之外的全部字段（`running` 是**每次调用**的运行态，不进快照）。 */
type SessionSummaryCore = Omit<SessionSummary, 'running'>
/** 每个根一张列表快照（键是根路径；条目键是日志 basename —— 跨根会串，所以不能共用一张）。 */
const 摘要快照们 = new Map<string, 共享快照<SessionSummaryCore>>()

async function sessionSummaries(
  activeRoot: string,
  runningOf?: SessionRunningOf,
  /** 用户手工排过的顺序（会话文件名数组，spec/web-ui.md 决策 23）：排过的按它、没排过的按 mtime 兜底。 */
  order?: readonly string[],
): Promise<{ rows: SessionSummary[]; revision: string }> {
  const dir = join(activeRoot, '.daluo', 'sessions')
  let files: string[]
  try {
    files = readdirSync(dir).filter((f) => 是会话日志名(f))
  } catch {
    files = []
  }
  // 新鲜度指纹只做 stat（不读文件）：`size:mtime` + 修复账本的 mtime（账本变了 ⇒ `repaired` 可能变）
  const 源s = await Promise.all(files.map(async (name) => {
    const file = join(dir, name)
    const info = await stat(file).catch(() => undefined)
    const 账本 = await stat(repairLedgerPathOf(file)).then((s) => s.mtimeMs, () => 0)
    return { 源: name, 指纹: `${info?.size ?? 0}:${info?.mtimeMs ?? 0}:${账本}`, lastActiveMs: info?.mtimeMs ?? 0 }
  }))
  const 现有 = 源s.filter((s) => s.指纹.split(':')[0] !== '0')
  let 快照 = 摘要快照们.get(activeRoot)
  if (快照 === undefined) {
    快照 = new 共享快照<SessionSummaryCore>(async (name, 指纹) => {
      const file = join(dir, name)
      // mtime 直接从指纹里解（并发刷新时别去读共享的「本轮源表」——那是会串的）
      const 最后活动 = Number(指纹.split(':')[1] ?? 0) || 0
      try {
        const log = await EventLog.restore(file, { onTruncated: () => undefined })
        // 用户起的名字优先；没起过名就从**原始事件**里首条用户消息派生（读时派生、不落日志——
        // spec/session-lifecycle.md 演进「显示层兜底」）。派生不出来才回落成文件名（前端用 name）。
        const title = sessionTitleOf(log.state, log.snapshot())
        // 被崩溃修复过？（G8-25）账本是**旁路文件**；它损坏不该打掉整张表 ⇒ 降级成「没修过」
        const 修复过 = await readRepairs(file).then((notes) => notes.length > 0, () => false)
        return {
          name,
          ...(title === undefined ? {} : { title }),
          // 缺省排序键（G3-23）：创建时间 = **首事件的 ts**（权威）；读不到才回落文件名里的 ts
          createdAtMs: 首事件ts(log.snapshot()[0]?.ts) ?? createdAtMsFromName(name),
          lastActiveMs: 最后活动,
          archived: log.state.archived === true,
          ...(Object.keys(labelsOf(log.snapshot())).length > 0 ? { labels: labelsOf(log.snapshot()) } : {}),
          ...(log.state.forkedFrom === undefined ? {} : { forkedFrom: { file: log.state.forkedFrom.file, seq: log.state.forkedFrom.seq } }),
          // 在等你拍板：从日志判（requested − answered），任何根都准；**过期的那些不算**（`P1-59`）——发起它的进程结束后 `ask/answered` 永远没人写，否则侧栏永远亮、答它却回 409
          ...(liveAsks(log.state.asks.pending).length > 0 ? { waiting: true as const } : {}),
          ...(修复过 ? { repaired: true as const } : {}),
        }
      } catch {
        // 损坏会话仍列出（无标题），不让一条坏日志吞掉整表；创建时间只能回落文件名
        return { name, createdAtMs: createdAtMsFromName(name), lastActiveMs: 最后活动, archived: false }
      }
    })
    摘要快照们.set(activeRoot, 快照)
  }
  const 刷新 = await 快照.刷新(现有)
  const rows: SessionSummary[] = 刷新.全量.map((r) => (runningOf !== undefined && runningOf(join(dir, r.name)) ? { ...r, running: true as const } : r))
  const ranked = rows
  const 手工 = new Map<string, number>()
  for (let i = 0; i < (order ?? []).length; i += 1) 手工.set((order ?? [])[i]!, i)
  const sorted = ranked.sort((a, b) => {
    // 手工排过的排在前面并按用户给的次序；表里没有的（新会话、别处建的）按 mtime 跟在后面
    const ia = 手工.get(a.name)
    const ib = 手工.get(b.name)
    if (ia !== undefined && ib !== undefined) return ia - ib
    if (ia !== undefined) return -1
    if (ib !== undefined) return 1
    // 缺省按**创建时间**倒序（`G3-23`：上游把这条从活跃时间改过来，正是为了「列表不再随会话活跃上下跳动」）；
    // 并列时按 **文件名码点序**收尾 —— 排序必须**确定性**（同输入同输出），否则 UI 每次刷新都可能换序。
    return b.createdAtMs - a.createdAtMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  })
  /**
   * **响应 revision**（`G10-39`）＝ 快照 revision + 这次请求的筛选/顺序。
   *
   * 为什么要把后两项并进来：快照 revision 只反映**派生事实**（标题/归档/血缘…），而同一份事实在不同
   * `archived` / 用户手工顺序下**是同一次响应里的不同视图** —— 只比快照 revision 会在用户改排序之后
   * 错误地回答「没变」。并进来之后，「同一个响应 revision」⟺「同一份响应」。
   */
  const revision = fileHash(JSON.stringify([刷新.revision, runningOf !== undefined, order ?? [], files.length]))
  return { rows: sorted, revision }
}


/** 常量时间比较两个 token —— 已提到 `trust.ts`（`auth.ts` 的默认验证器也要用），此处保留导入方引用。 */

export function createDaluoFetch(opts: DaluoServerOptions): DaluoFetchHandle {
  /**
   * 每会话的运行中通道（spec/ask-channel.md 决策 3）：`/answer` 必须拿到**跑那个会话的通道**——
   * 应答要写进同一个 `EventLog` 实例（单写者），而实例是 run 内部建的，故按 logFile 索引。
   */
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

  /**
   * 当前生效的权限档（**用时才读**，与 policy 的 `getProfile` 同一份定义）。
   *
   * 为什么提出来：Guardian 现在也要读它——「完全放开」必须真的全部放行（2026-11-04 用户定稿：
   * 选了完全放开还被 Guardian review 拦下 ⇒ 档位语义失真）。两处各写一份 `?? 'danger-full'`
   * 迟早漂（一处改了另一处忘），故只留这一个来源。
   */
  const 现档 = (): PolicyProfile => effectiveProfile ?? opts.profile ?? 'danger-full'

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
  /** CUA 装配（同款 promise 缓存 + 按根失效；缺省 off ⇒ undefined promise 也缓存，防重复探测）。 */
  let cuaAssembly: Promise<ComputerUseAssembly | undefined> | undefined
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
      enableSessionIndex: enableIndex,
      // LSP（第 6 刀拆出 core）：env 解析 + 探测 + 单 manager 在 @daluo/lsp；装配产出注入
      // 内核（管理合并与 close 收口）。注意与 toolsAssembly 同缓存同失效——切根时随 close 一起走。
      lsp: createLspAssemblyForEnv(activeRoot, process.env),
    })
    cuaAssembly ??= createComputerUseForWorkspace({ cwd: activeRoot, env: process.env })
    // memory（第 5 刀拆出 core）：store 在这里恢复（projects + global 两个 scope——HTTP 入口
    // 曾漏 global 导致 recall 少一半，这条教训跟着搬）。enableMemory=false ⇒ 不挂不透出。
    const memoryPromise = enableMemory ? restoreMemoryStores(activeRoot) : undefined
    const [assembly, cua, memory] = await Promise.all([toolsAssembly, cuaAssembly, memoryPromise])
    // terminal 工具已拆出 core（第 3 刀）：agent 面常驻，这里同 cli 的 setupSession 一样补上。
    return {
      tools: [
        ...assembly.tools,
        ...(memory ? [rememberTool(memory), recallTool(memory), forgetTool(memory)] : []),
        createTerminalTool({ cwd: activeRoot }),
        ...(cua?.tools ?? []),
      ],
      ...(memory ? { memory } : {}),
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
  /** 运行中的 TeamService（按会话文件；`/team` 的「运行中」只能来自它，见 team-panel.ts 头注）。 */
  const teamServices = new Map<string, TeamService>()
  /**
   * **run 注册表**（R10；spec/run-registry.md）：此前这里是两个**内部 Map**——`runningAborts`
   * （中断控制器）与 `channels`（应答通道），外部拿不到；`GET /running` 只答「这个会话在不在跑」一个布尔；
   * `/interrupt` 与它还是**两张表各查各的**。现在统一投影自注册表：
   * `/runs`、`/runs/:id`、`POST /runs/:id/cancel`，以及既有的 `/running`、`/interrupt`、
   * 会话摘要里的 `running` 位——**一份事实，多处只读**。
   *
   * **每实例一个**（不是进程单例）：一个进程里两个 server（测试里遍地都是）不该互相看见对方的 run。
   * `handle.runs` 把它暴露给装配方（诊断/自审/直接查）。
   */
  const runs = new RunRegistry()
  /** 给会话摘要用：这个文件此刻在本进程里跑着吗（**只对活动根有意义**，见 SessionSummary 的注释）。 */
  const runningOf: SessionRunningOf = (file) => runs.list({ status: 'running' }).some((r) => r.logFile === file)
  const liveSubscribers = new Map<string, Set<(frame: string) => boolean>>()
  /** 终端会话表（spec/web-terminal.md）：一个浏览器面板一枚持久 shell；服务关闭时全部收掉。 */
  const terminals = new TerminalRegistry()
  /** 工作区变更订阅集（spec/file-watch.md；`G2-40`）：**按根复用**盘面监听，订阅者按 `taskId` 隔离。 */
  const watches = new 文件订阅集()
  const liveDropped = new Map<string, number>()
  /**
   * **命令过程帧 → /live**（`G2-44`，spec/command-stream.md）：命令流的登记是**进程级**的
   * （同 `/tasks` 读 `backgroundRegistry()` 的形状），所以订阅在装配处挂一次，按帧里的
   * `会话`（= 日志文件路径，与 `/live`、`/events` 同一个键）转进那条过程态通道。
   */
  const 退订命令流 = 命令流().订阅((帧) => { broadcastLive(帧.会话, { 命令: 帧 }) })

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
   * 逐提供方探目录，回**分组的**模型目录（spec/session-model.md 演进节，对齐 dsh 的 `buildModelCatalog`）。
   *
   * **为什么要分组、为什么要隔离失败**（2026-09-19 用户实测驱动）：
   * 改前 `/models` 只探**当前那一条**连接、把结果摊成一张平表；某条探不通时整张表就只剩「当前模型」一项
   * ——用户看到的是一个**只有一项的下拉**，完全分不清是「坏了」还是「只有这一个」。
   * dsh 的做法是逐 provider 建、**单个 provider 的失败被隔离**（原话：*successful non-empty provider
   * groups and isolated provider failures*）。这里照做：每组带自己的 `failure`，
   * **一条探不通不影响别家的清单**；当前在用的那组标 `active` 并排最前。
   */
  async function modelCatalog(
    user: Awaited<ReturnType<typeof loadUserConfig>>,
    known: readonly string[],
  ): Promise<{ groups: { id: string; name: string; baseUrl: string; active: boolean; models: { name: string; contextWindowTokens: string }[]; declaredCount: number; probedCount: number; failure?: string }[] }> {
    const 用的 = activeProvider(user)
    // 候选 = 用户配置里**启用**的提供方；一条都没有就退化成「当前连接」单组（与改前行为一致）
    const 候选 = (user.providers ?? []).filter((p) => p.enabled !== false)
    const 条目 = 候选.length > 0
      ? 候选.map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, apiKey: p.apiKey, models: p.models ?? [], active: p.id === 用的?.id }))
      : [{ id: 'running', name: providerNameOf(llmRef.baseUrl), baseUrl: llmRef.baseUrl, apiKey: undefined, models: [] as { name: string; enabled?: boolean; contextWindowTokens?: string }[], active: true }]
    const groups = await Promise.all(条目.map(async (g) => {
      let 探到的: string[] = []
      let failure: string | undefined
      try {
        // 用**那一条自己的**连接参数探（withConfig 只换连接，复用 fetch/超时/重试）
        探到的 = await llmRef.withConfig({ baseUrl: g.baseUrl, ...(g.apiKey !== undefined ? { apiKey: g.apiKey } : {}) }).listModels()
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
      }
      const 声明 = g.models.filter((m) => m.enabled !== false).map((m) => m.name)
      // 声明序在前（用户自己排的），探到的其余按字典序——**不打乱用户的顺序**（决策 64）
      const rest = [...new Set([...探到的, ...known])].filter((m) => !声明.includes(m)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      return {
        id: g.id,
        name: g.name,
        baseUrl: g.baseUrl,
        active: g.active,
        // 声明的带窗口（UI 画徽章），探到的没有窗口信息 ⇒ 空串
        models: [
          ...g.models.filter((m) => m.enabled !== false).map((m) => ({ name: m.name, contextWindowTokens: m.contextWindowTokens ?? '' })),
          ...rest.map((name) => ({ name, contextWindowTokens: '' })),
        ],
        declaredCount: 声明.length,
        probedCount: 探到的.length,
        ...(failure === undefined ? {} : { failure }),
      }
    }))
    // 当前在用的那组排最前（用户看的就是它）
    groups.sort((a, b) => Number(b.active) - Number(a.active))
    return { groups }
  }

  /**
   * 取（或建）当前活动根的决策点装配。`probe` 是后置诊断的接缝——只有第一次建的时候才用得上；
   * 根不变时后续请求拿到的是同一份（含同一个插件行注册表）。
   */
  async function decisionFor(probe: DiagnosticsProbeFn | undefined, builtinTools: readonly Tool[]): Promise<DecisionAssembly> {
    if (decisionAssembly !== undefined && decisionRoot === activeRoot) return decisionAssembly
    decisionRoot = activeRoot
    decisionAssembly = assembleDecisionContext({
      cwd: activeRoot,
      // R24：内置工具表交进来——合并（内置 + 插件）在 core 里做一次，载体不再自己 mergeTools。
      // 与"按根缓存"不冲突：内置工具是装配级常量，换根时这份缓存一起换。
      builtinTools,
      env: process.env, // 与工具面同约定（DALUO_PLUGINS / DALUO_PLUGINS_FILE 走进程环境）
      disabledPlugins: stringListSetting(loadSettingsSync(globalSettingsFile(configDir())), SETTING_PLUGINS_DISABLED) ?? [],
      externalHooks: 外部Hook配置(loadSettingsSync(globalSettingsFile(configDir())).values).configs, // P1-70：用户级 hooks.commands（脏项逐条丢）
      policy: {
        ...(opts.policyAsk ? { ask: opts.policyAsk } : {}),
        // 档位：低档（workspace/read-only）下副作用动作会走 ask ⇒ 审批通道真的有触发源
        ...(opts.profile ? { profile: opts.profile } : {}),
        // **用时才读**（`getProfile` 是闭包，policy 每次判权限都调它）：会话内切的档立刻在这一轮之后生效
        //（在跑的那一轮不打断——它的档在 /chat 开头已经定下）。没有会话档就落到启动环境那一档。
        getProfile: 现档,
        ...(opts.getProfile ? { getProfile: opts.getProfile } : {}),
        // **技能目录自动进只读白名单**（R16）：技能根与策略根是同一份事实——分两处写必然漂，
        // 所以在这里并入，产品只写一次 `skillRoots`。显式给的 `readOnlyRoots` 与技能根合并（去重）。
        ...(只读可及根().length > 0 ? { readOnlyRoots: 只读可及根() } : {}),
      },
      ...(guardianLlm
        ? {
            guardianLlm,
            // 「完全放开」= 全部放行（2026-11-04 用户定稿，`spec/permission-response.md` 演进节）：
            // 会话档是 danger-full 时**不跑** Guardian 审查。与 TUI 危险模式同义（刀57/62：绕过 Guardian +
            // 档位钉 danger-full），区别只在开关位置——Web 没有 `/danger`，权限档就是它唯一的总开关，
            // 所以最宽那档必须真的「全放行」，否则用户会看到「完全放开却仍被拦下」。
            // 用时才读（与 `getProfile` 同款）：会话内切档在下一轮生效，在跑的那轮不打断。
            guardianEnabled: () => 现档() !== 'danger-full',
            // `review` 这一态**必须有人可问**（`spec/permission-response.md` 刀58 的教训：
            // 「需人工 review」若没有人工通道，就等于一条 error）。低档（workspace/read-only）下
            // Guardian 照审，拿不准时走页面已有的审批通道问人：允许 → 执行，拒绝/超时 → error（fail-safe 不破）。
            guardianConfirm: (question: string) =>
              (opts.askUser ?? ((q: string) => runningChannel?.askUser(q) ?? Promise.resolve(false)))(question),
          }
        : {}),
      ...((opts.afterEditDiag ?? probe) ? { afterEditDiag: opts.afterEditDiag ?? probe } : {}),
    })
    return decisionAssembly
  }

  /**
   * 页面侧贡献的装配来源（`spec/plugin-page.md`）：`GET /`、`/plugin-assets/...`、`/plugin-data/...` 共用。
   *
   * 与 `/chat`、`/plugin-ui` 是**同一份按根缓存**（`decisionFor`）——页面拿到的脚本清单、素材挂载
   * 与 agent 实际吃的策略来自同一次装配；分两份的话「页面注入了脚本、底下却是另一套插件」就是静默漂移。
   * 代价如实写：**首屏会等一次装配**（插件模块导入 + 可能的 MCP/LSP 连接，只发生一次）；
   * 装了慢 MCP 的部署首屏会变慢——这是「页面侧插件」的固有成本，不藏。
   */
  async function pageAssembly(): Promise<DecisionAssembly> {
    const { probe, tools: builtinTools } = await buildTools()
    return decisionFor(probe, builtinTools)
  }

  /** 会话内模型切换：**落日志**（真相）+ 存默认（新会话的起点）。 */
  async function switchRoot(next: string): Promise<void> {
    if (next === activeRoot) return
    activeRoot = next
    const stale = toolsAssembly
    const staleCua = cuaAssembly
    toolsAssembly = undefined
    cuaAssembly = undefined
    if (stale !== undefined) {
      try {
        await (await stale).close()
      } catch {
        /* 关不掉不该拦住切换：新装配照样能建 */
      }
    }
    if (staleCua !== undefined) {
      try {
        await (await staleCua)?.close()
      } catch {
        /* 同上：CUA 关不掉不拦切换 */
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
   * **只读可及根（R16）**：显式 `readOnlyRoots` + `skillRoots` 的目录，去重。
   * 技能根自动并进来是需求原话「技能目录自动进入可读/可执行白名单」——产品配一次就够。
   */
  const 只读可及根 = (): string[] => [
    ...new Set([...(opts.readOnlyRoots ?? []), ...(opts.skillRoots ?? []).map((r) => r.dir)]),
  ]

  /**
   * **技能注册表（R15）**：`skills` 整条接管优先；否则由 `skillRoots` 建一个文件系统 provider。
   * 缺省（都不给）⇒ `undefined`，run 里不传 `skills` ⇒ 与改动前逐字相同。
   *
   * **"两个都给了"在装配期就 warn**（不放在 buildSkills 里）：那是**配置错误**，要在一启动就看得见，
   * 而不是等第一次会话才在日志里冒出来。
   */
  if (opts.skills !== undefined && (opts.skillRoots?.length ?? 0) > 0) {
    console.warn('[daluo] skills 与 skillRoots 同时给了：用 skills（整条接管优先于加根）')
  }
  const buildSkills = (): SkillRegistry | undefined => {
    if (opts.skills !== undefined) return opts.skills
    if ((opts.skillRoots?.length ?? 0) === 0) return undefined
    const 注册表 = new SkillRegistry()
    // 每 run 新建：根要跟着**当前工作区**走（见 /chat 那处的注释）。configHome 注入进 provider，
    // 否则测试会去扫**用户真实**的 `<home>/.config/daluo/skills`（同 configDir 那条先例）。
    注册表.registerProvider(
      new FileSystemSkillProvider({
        cwd: activeRoot,
        ...(opts.configHome !== undefined ? { configHome: opts.configHome } : {}),
        extraRoots: opts.skillRoots,
      }),
    )
    return 注册表
  }

  /**
   * **静态响应**（spec/web-static.md）：解析 → 读 → 带头回。四种结果各自的码是**分档**的：
   * `400` = 客户端给的路径形状不对（畸形编码 / `..` / 反斜杠 / 冒号，可自查）；
   * `404` = 门过了但没这个文件（**含"软链指向外面"**——不告诉探测者这里有个指向外面的软链）；
   * `413` = 文件超过静态上限；`500` = 挂载本身配坏了（相对路径 / 目录不存在）——那是运维要看的，
   * 不该伪装成用户的 404。
   *
   * 两个头是**必须**的：`nosniff`（不给浏览器"按内容猜类型"的余地）与 `content-security-policy`
   * （缺省与内建 UI 逐字相同，装配方按挂载覆盖）。404 的正文**不含磁盘路径**（只回 URL），
   * 与文件读面同一条纪律：别把服务器目录结构告诉调用方。
   */
  const serveStatic = async (mount: StaticMount, subPath: string, method: string, pathname: string): Promise<Response> => {
    const 解 = await resolveStaticTarget(mount, subPath)
    if (!解.ok) {
      if (解.status === 500) return json(500, { error: 解.原因, code: 'internal' })
      if (解.status === 400) return json(400, { error: `静态路径不合法：${解.原因}`, code: 'bad-request' })
      return json(404, { error: `not found: ${method} ${pathname}`, code: 'not-found' })
    }
    const 读 = await readStaticFile(解.hit.file, mount.maxBytes)
    if (!读.ok) {
      if (读.原因 === 'too-large') {
        const 上限 = mount.maxBytes ?? MAX_STATIC_BYTES
        return json(413, { error: `文件超过静态上限 ${上限} 字节`, code: 'payload-too-large' })
      }
      return json(404, { error: `not found: ${method} ${pathname}`, code: 'not-found' })
    }
    return new Response(method === 'HEAD' ? null : 读.bytes, {
      status: 200,
      headers: {
        'content-type': mimeOf(解.hit.file),
        'content-security-policy': mount.csp ?? DEFAULT_STATIC_CSP,
        'cache-control': mount.cacheControl ?? DEFAULT_STATIC_CACHE_CONTROL,
        'x-content-type-options': 'nosniff',
        'content-length': String(读.bytes.byteLength),
      },
    })
  }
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
    {
      method: 'GET',
      path: '/health',
      auth: 'public', // 存活探针：免认证，但仍过信任围栏（围栏在派发之前）
      run: () => json(200, { ok: true }),
    },
    {
      // `/auth` 一个路径两种方法（POST {token} 程序调 / GET ?token= 浏览器启动链接）⇒ `ANY` + 体内分流
      method: 'ANY',
      path: '/auth',
      auth: 'public', // 换 cookie 的入口本身当然要免认证
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'POST',
      path: '/chat',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        let chatLogFile: string | undefined // finally 里要按它删通道（声明在 try 外）
        let streamed = false // finally 里要按它决定发不发 done 帧（同 chatLogFile：声明在 try 外）
        // R10：run 句柄也要在 try 外（`const` 若声明在 try 块里，catch/finally 看不见它——它们是平级的不同块）
        let 本run: RunHandle | undefined
        // 决策点 ctx 与页面侧注册表都是**装配级**的（按根缓存，见 decisionAssembly 的注释）：
        // 不再"每请求建一份、finally 收一份"——收了会把插件与服务一起收掉。
        try {
          const raw = await request.text()
          // **按字节**（`raw.length` 是字符数：40 万汉字只有 40 万字符却约 1.2MB——二次自审实测
          // seam 路径曾因此放行 ~3–4MB）。适配器侧同口径，两处 413 文案一致。
          if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) {
            return json(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）` })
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
          // 用户附图（模块 17）：请求里只有路径，真伪由服务端读字节判定（见 `chat-images.ts`）。
          let 用户图: UserImage[] = []
          try {
            用户图 = await resolveChatImages(activeRoot, chat.images)
          } catch (error) {
            if (!(error instanceof FileApiError)) throw error
            const 映射 = fileErrorStatus(error)
            return json(映射.status, 映射.body)
          }
          // R14：`meta` 的形状与会话标签**同一套口径**（决策 5）——先给人话，再交给 `assertLabelsOk` 的
          // 上限（32 条 / 键 64 / 值 256）。**不做宽容转换**：值不是字符串就 400，不 `String(v)` 吞下去。
          if (chat.meta !== undefined) {
            if (typeof chat.meta !== 'object' || chat.meta === null || Array.isArray(chat.meta)) {
              return json(400, { error: 'meta 要是对象（字符串字典）', code: 'bad-request' })
            }
            for (const [k, v] of Object.entries(chat.meta)) {
              if (typeof v !== 'string') return json(400, { error: `meta 值必须是字符串：${k}`, code: 'bad-request' })
            }
            try {
              assertLabelsOk(chat.meta)
            } catch (error) {
              if (error instanceof SessionLabelError) return json(400, { error: error.message, code: 'bad-request' })
              throw error
            }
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
          // R14：顺手在这一趟里取**开跑那一刻的会话标签**（`labelsOf` 是独立投影，不碰 fold）——
          // run 的 meta 缺省快照它。多读一次日志只为取标签是不必要的 IO，两者共用这一次 restore。
          let 会话标签: Readonly<Record<string, string>> = {}
          try {
            const 恢复 = await EventLog.restore(logFile, { onTruncated: () => undefined })
            effectiveProfile = 恢复.state.profile
            会话标签 = labelsOf(恢复.snapshot())
          } catch {
            effectiveProfile = undefined // 日志读不出来 → 用缺省档（不在权限面上"猜一个更低档"）
          }
          const { tools, memory, probe } = await buildTools()
          /**
           * **技能（R15）**：每 run 建一次，因为发现根要跟着**当前工作区**（`activeRoot`）走——
           * provider 的根在构造时就定死（`fs-provider.ts` 的构造函数），装配时建一次的话，
           * 用户切了工作区技能还留在旧根上（那是"技能忽然没更新"最难查的一类）。
           * 构造只是记几个字符串 + 一个空 Map，不碰 IO；真正的扫描在 `list()`（懒）。
           */
          const runSkills = buildSkills()
          // 决策点装配（spec/plugin-system.md 决策 6）：与 CLI/MCP **同一份**入口——页面侧注册表
          // → 用户插件 → 内置 policy/guardian/after-edit-diag（顺序即语义）。按根缓存，见决策点装配声明。
          const plugins = await decisionFor(probe, tools)
          const decision = plugins.ctx
          // 工具面：**已经是内置 + 插件的合并结果**（R24；`spec/plugin-tools.md` 决策 4'）
          const allTools = plugins.tools
          const { model: chosenModel } = await modelFor(logFile)
          /**
           * **每模型窗口真的驱动压缩**（spec/web-ui.md 决策 64）：这里是「知道会话最后用哪个模型」的
           * 唯一一处（`chosenModel`），窗口又是模型属性——所以这一轮的压缩预算在这里按它算。
           *
           * 改前：`compact` 在**服务进程装配时**算一次就定死了（`serveCompactBudget`），于是两个后果——
           * ①界面里改窗口要重启才生效；②同一端点下 1M 与 128k 两个模型共用提供方那一个数
           * （按 128k 压一个 1M 窗口的模型 = 每轮白压；反过来 = 撞 400）。两条都在这行之后不成立。
           */
          const 提供方 = await activeProviderCfg() // G5-57：也给子运行解预算（同一张表、同一套回落）
          const 本run预算 = compactBudgetForModel(提供方, chosenModel, compact, process.env)
          const 子run预算 = compactForModelResolver(提供方, compact, process.env)
          // 中断控制器（spec/web-ui.md 决策 13）：**signal 每 run 换新**（AbortSignal 一旦 aborted
          // 永不复位，跨 run 复用会让下一次 run 一开始就 aborted、直接空跑——那是"点了停止之后再也跑不动"）。
          // R10：登记进 run 注册表 —— 中断器由它持有，`/interrupt`、`/runs/:id/cancel` 都从同一处取。
          // R14：关联标签。**显式 `meta` 优先**（产品为这一次 run 命名），缺省才快照会话标签；
          // 两者都空时**不写这个字段**（与"显式 `{}`"分得开：后者是产品说了"这条 run 与实体无关"）。
          const runMeta: Readonly<Record<string, string>> | undefined =
            chat.meta !== undefined ? chat.meta : Object.keys(会话标签).length > 0 ? 会话标签 : undefined
          本run = runs.start({
            sessionId,
            logFile,
            ...(ctx.principal !== undefined ? { principalId: ctx.principal.id } : {}),
            ...(runMeta !== undefined ? { meta: runMeta } : {}),
          })
          const abort = 本run.abort
          chatLogFile = logFile // 先占位：下面的注册与 finally 的清理都按它
          const result = await runner.run({
            prompt: chat.prompt,
            // 图与那句话**同一条事件**（core 的 user images 通道，刀72 已接）：字节在磁盘，事件只记引用
            ...(用户图.length === 0 ? {} : { images: 用户图 }),
            sessionId,
            logFile: (chatLogFile = logFile),
            // 会话内模型（spec/session-model.md 决策 4）：**下一个请求**生效——开跑时按
            // 「会话日志里的模型 ?? 设置默认 ?? 客户端自带」选客户端（withModel 复用同一 endpoint/fetch/重试）
            llm: chosenModel === llmRef.model ? llmRef : llmRef.withModel(chosenModel),
            signal: abort.signal, // 可中断（G1）：网页上的「停止」走这条
            decision,
            tools: allTools,
            // R15：技能接口（此前服务端**一个都不传** ⇒ HTTP 会话里技能工具压根不注册）
            ...(runSkills === undefined ? {} : { skills: runSkills }),
            budget: { maxTurns: opts.maxTurns ?? DEFAULT_SESSION_BUDGET.maxTurns },
            planMode: opts.planMode ?? 'auto',
            // 续跑一致性告知（G3-19）：本版本不认识的条目被跳过时出声。服务端没有终端通知位，
            // 走 `console.warn`（与既有的「skills/skillRoots 冲突」同一出口），绝不静默丢一段链。
            // 上一回合没跑完的调用（G3-16）：服务端没有终端通知位，走 console.warn（与既有出口同一档）
            onInterruptedTurn: (info) => console.warn(interruptedCallsReport(info.calls)),
            onIgnored: (info) => console.warn(
              `[daluo] 会话日志含本版本不认识的事件（${info.type}，第 ${info.line} 行）——已跳过（它来自更新的版本）`,
            ),
            // 工作区 cwd：动态上下文块 + **文件变更前自动打点**（spec/workspace-rewind.md）——
            // 与 `toolResultsDir: toolResultsDirOf(activeRoot)` 同一份根（此前这里不传 ⇒ 网页侧静默不打点）。
            env: { cwd: activeRoot },
            // 目标模式（spec/a2-plan-goal.md 演进）：**用户显式开启**——设置面板那行为准，
            // env（DALUO_GOAL=1）作为进程级兜底。缺省关：普通问答/只读探查不再被套目标语义。
            requireGoalCompletion: goalModeFromEnv(process.env) || normalizeGoalMode((await loadSettings(globalSettingsFile(configDir()))).values[SETTING_UI_GOAL_MODE]) === 'on',
            enableSubagent: true,
            // R9：**具名角色**（spec/subagent-roles.md）——产品声明它的角色（persona + 工具白名单 +
            // 可选 model），模型只能按名选。不声明 ⇒ 零改动（模型仍可自己填 `tools` 子集）。
            // 白名单里的名字必须在装配目录（工具集）里存在，否则**这一轮装配就抛**（fail loud）。
            ...(opts.subagentRoles !== undefined ? { subagentRoles: opts.subagentRoles } : {}),
            enableWorkflow: true,
            // Agent Teams（第 7 刀：引擎在 @daluo/team，经注入面装配）。服务回调对齐旧 onTeamService：
            // Root 建服务时 set 一次（peer 复用注入实例不回调）——/team 的「运行中」只能来自它。
            teamAssembly: createTeamAssembly({ onService: (service) => { teamServices.set(logFile, service) } }),
            toolResultsDir: toolResultsDirOf(activeRoot),
            // 请求不变式检查（spec/llm-transport.md 演进3）：**缺省关**——一次检查 = 一次全量 JSONL IO/每
            // 请求，属诊断开关不是产品缺省。页面/客户端要查「这轮请求能不能从日志重建」时，进程 env 开。
            invariants: process.env.DALUO_INVARIANTS === '1',
            // 项目规范（AGENTS.md / CLAUDE.md / 用户级 ~/.claude/CLAUDE.md）进静态 system
            // （spec/system-prompt.md 决策 6）。**每个 run 现读一次**：文件改了下一轮就生效——
            // 规范是「用户正在写的东西」，比「进程启动那一刻的快照」更符合预期（代价是每次 ≤3 次文件读）。
            ...(() => {
              const docs = loadProjectDocs({ cwd: activeRoot, env: process.env })
              return docs ? { projectDocs: docs } : {}
            })(),
            // 按**本次会话用的那个模型**算出来的预算（决策 64；没声明就回落到装配时那份）
            compact: 本run预算,
            compactForModel: 子run预算, // G5-57：子运行换模型（角色声明的 model）时按子模型窗口重算
            // `@` 引用指引（spec/file-reference.md 决策 4）：**常驻**一段固定文本——
            // 与上游同款（它按 agent 注册一次常驻），且**每次请求完全相同** ⇒ 对提示词缓存友好。
            // 为什么不按「检测到 @ 才加」：那要在服务端再写一份提及语法，与客户端那套（光标语法）
            // 必然漂移——两条不同的活（服务端只需知道「有没有像提及的东西」）不值得合成一份四不像。
            extraSystem: REFERENCE_PROMPT,
            // 审批/提问通道（spec/ask-channel.md 决策 3）：**缺省接管**——问题落成事件（UI 经 /events 可见）
            // + 进程内等待者，`/answer` 应答即放行。`opts.askUser/askQuestion` 显式传入则覆盖（显式优先）。
            // 用「当前通道」间接引用：通道要挂在 run 内部建的 EventLog 上（单写者），而它在 run 开始后才存在。
            askUser: opts.askUser ?? ((question: string) => runningChannel?.askUser(question) ?? Promise.resolve(false)),
            // 结构化权限确认（spec/permission-response.md）：**优先于** askUser —— 它带请求方给的选项
            // （允许一次 / 本会话总是允许 / 改后批准 / 拒绝）与「改后批准」；UI 经 `/answer` 回 `optionId`。
            // **但显式注入的 `askUser` 不许被内建通道顶掉**：那条接缝（嵌入方与既有判据在用）一旦被内建的
            // 结构化通道覆盖，`askUser` 就再不会被调用，询问退化成「等内建通道超时」（默认 5 分钟）。
            // 实测踩到：`server-assembly.test.ts` 的 askUser 接缝用例从断言失败变成 30s 超时。
            // 「显式传入则覆盖（显式优先）」这条既有约定必须逐字遵守，覆盖不了就**不装**。
            // 通道尚未就绪（理论上工具执行前一定就绪）⇒ deny：fail-safe 偏拒，不放行。
            ...(opts.askPermission !== undefined
              ? { askPermission: opts.askPermission }
              : opts.askUser === undefined
                ? {
                    askPermission: (req: import('@daluo/core/internal').PermissionRequest) =>
                      runningChannel?.askPermission(req) ?? Promise.resolve({ kind: 'deny' as const }),
                  }
                : {}),
            // 授予的**读门**：与本会话通道同一个账本（写门在通道）——「批了就不再问」靠这一行兑现
            sessionGrants: grantsFor(logFile),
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
              runningChannel = createAskChannel(sessionLog, {
                ...(opts.askTimeoutMs !== undefined ? { timeoutMs: opts.askTimeoutMs } : {}),
                // 与 `sessionGrants`（下面喂给 dispatch 的读门）**同一个实例**：批了就生效
                grants: grantsFor(logFile),
              })
              runningLogs.set(chatLogFile!, sessionLog)
              channels.set(chatLogFile!, runningChannel)
            },
            ...(memory && 自动召回开着(process.env)
              ? { autoRecall: { store: memory.projects, limit: 5, ...(memory.authorization ? { authorization: memory.authorization } : {}) }, autoExtract: autoExtractBoundary({ store: memory.projects, ...(memory.authorization ? { authorization: memory.authorization } : {}) }) }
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
        } catch (error) {
          // R10：失败的收尾。**被取消的那条不算 failed**——abort 会让在飞的 fetch 抛错，
          // 若这里一律标 failed，那个 run 的终止原因就永远显示"出错"（`finish` 幂等，finally 里
          // 那条 `cancelled` 也救不回来）。所以先看信号，再按错误收尾。
          if (本run !== undefined) {
            runs.finish(
              本run.id,
              本run.abort.signal.aborted
                ? { status: 'cancelled' }
                : { status: 'failed', error: error instanceof Error ? error.message : String(error) },
            )
          }
          throw error
          throw error
        } finally {
          if (chatLogFile !== undefined) {
            channels.delete(chatLogFile) // 残留通道只会让 /answer 白等
            runningLogs.delete(chatLogFile)
            teamServices.delete(chatLogFile)
            // done 帧：页面据此收掉「进行中」气泡（丢帧数如实回报——页面可提示「以最终消息为准」）
            const dropped = liveDropped.get(chatLogFile) ?? 0
            liveDropped.delete(chatLogFile)
            if (streamed) broadcastLive(chatLogFile, { done: true, ...(dropped > 0 ? { dropped } : {}) })
          }
          runningChannel = undefined
          // R10：正常/被取消的收尾（取消不特殊，它只是另一个终止原因）
          if (本run !== undefined) runs.finish(本run.id, { status: 本run.abort.signal.aborted ? 'cancelled' : 'done' })
          // 注意：**不在这里 dispose 决策点 ctx**——它是装配级的（插件与其注册表都挂在上面），
          // 按根缓存复用；收在此处会让第二个请求遇到一个已经死掉的 ctx。根切换时才弃旧的。
        }
      },
    },
    {
      method: 'GET',
      path: '/',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`。
      // P6：这个位置由 React 前端（Vite 产物）占据——注入、CSP、`no-store` 都在 `web.ts` 的 `webShell()`，
      // 载体只留这一行（旧页 `page.js` 已删，不再有第二条页面路径）。
      auth: 'any',
      run: async () => webShell({ assembly: pageAssembly, themeCss: () => themeStyleTag(homedir()).css, uiCsp, webDir: opts.webDir, ...(opts.version === undefined ? {} : { version: () => opts.version! }) }),
    },
    {
      method: 'GET',
      path: '/trajectory',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/thread',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 快照读（与 `/trajectory` 同口径）：文件不存在即 404——不把「拼错的会话名」渲染成空会话。
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        let log: EventLog
        try {
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        // 呈现投影在 core（`buildThread`）：页面**不重算 fold**，只做「回合 → 组件」的映射。
        return json(200, { session: basename(file), ...threadImagesRelative(buildThread(log.snapshot()), activeRoot) })
      },
    },
    {
      method: 'GET',
      path: '/turn-changes',
      // 回合文件改动卡（spec/web-turn-changes.md）：按影子快照算每一轮的真 diff（不是输入行数相加）。
      auth: 'any',
      run: async (request, ctx) => {
        const name = ctx.url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        let log: EventLog
        try {
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        try {
          return json(200, await computeTurnChanges({ cwd: activeRoot, view: buildThread(log.snapshot()) }), NOSNIFF)
        } catch (error) {
          return json(500, { error: `算回合文件改动失败：${error instanceof Error ? error.message : String(error)}` })
        }
      },
    },
    {
      method: 'POST',
      path: '/turn-undo',
      auth: 'any',
      run: async (request) => {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; key?: unknown }
        const name = typeof req.session === 'string' ? req.session : ''
        const key = typeof req.key === 'number' ? req.key : Number(req.key)
        if (name === '' || !Number.isInteger(key)) return json(400, { error: '需要 session（文件名）与 key（用户消息 seq）', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        if (runningOf(file)) return json(409, { error: '会话还在跑：等这一轮结束再撤销（撤销会覆盖正在写的文件）', code: 'busy' })
        let log: EventLog
        try {
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        const 结果 = await undoLastTurn({ cwd: activeRoot, view: buildThread(log.snapshot()), key })
        // 错误码走封闭词表（spec/web-errors.md）：撤销失败统一 409，只有「会话还在跑」用 busy。
        if (!结果.ok) return json(409, { error: 结果.reason ?? '撤销失败', code: 结果.原因码 === 'running' ? 'busy' : 'conflict', restored: 结果.restored, removed: 结果.removed })
        return json(200, { ok: true, restored: 结果.restored, removed: 结果.removed }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/search',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => 搜索响应({ url: ctx.url, activeRoot, configDir: configDir(), buildTools }),
    },
    {
      method: 'POST',
      path: '/upload',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
        if (bytes.length > ctx.maxBodyBytes) {
          return json(413, {
            error: `超过 ${ctx.maxBodyBytes} 字节上限（与请求体上限同源，不另开特例）：大文件请直接放进工作区再用 @ 引用`,
            code: 'payload-too-large',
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
      },
    },
    {
      method: 'GET',
      path: '/queue',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'POST',
      path: '/interrupt',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
        const 取消 = runs.cancelByLogFile(sessionFile)
        if (!取消.cancelled) return json(409, { error: '该会话没在跑（没有可中断的回合）' })
        return json(200, { ok: true }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/command/stop',
      // R6：cookie 或 Bearer **任一**有效（与 /interrupt /terminal/signal 同族）。
      auth: 'any',
      /**
       * **单独停某一条命令**（`G2-44`，spec/command-stream.md）。
       *
       * 与 `/interrupt` 的分工：那条停的是**整个回合**（模型的下一步、后面的计划全没）；这条只收掉
       * **一条正在跑的命令**（进程树一起收，`G2-46` 那套），模型拿到的是「这条被停了」的结果，可以
       * 换条命令继续。以前遇到跑飞的命令只有「停整个回合」这一个选择，代价是整轮白跑。
       *
       * 三档结果各说各的（**不折成一个 false**）：`已停` 200 / `已结束` 409（本来就没在跑）/
       * `没有这条` 404（从来没见过或早清出了保留窗口）。带 `session` 就顺带挡跨会话。
       */
      run: async (request, ctx) => {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { toolCallId?: unknown; session?: unknown }
        if (typeof req.toolCallId !== 'string' || req.toolCallId === '') return json(400, { error: '缺 toolCallId', code: 'bad-request' })
        let 会话: string | undefined
        if (typeof req.session === 'string' && req.session !== '') {
          try {
            会话 = resolveSessionFile(sessionsDirOf(activeRoot), req.session) // 同 /events、/answer 的路径门
          } catch (error) {
            return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
          }
        }
        const 果 = 命令流().停(req.toolCallId, 会话)
        if (果 === '已停') return json(200, { ok: true, stopped: true, toolCallId: req.toolCallId }, NOSNIFF)
        // 409/404 都用**词表里已有的**码（`error-codes.ts` 是封闭词表：编一个 `already-finished`
        // 会在响应构造处直接抛 ⇒ 500，而 500 把「已经结束了」说成了「服务坏了」）。
        if (果 === '已结束') return json(409, { error: '这条命令已经结束了', code: 'conflict' }, NOSNIFF)
        return json(404, { error: '没有这条在跑的命令', code: 'not-found' }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/queue',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/live',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
            // 首帧带**当前在跑的命令**（`G2-44`）：页面在命令跑到一半时连上来，也能立刻看到
            // 「谁在跑、跑到哪儿了」（否则要等下一块输出，长命令下那是几秒甚至几十秒的黑屏）。
            for (const 在跑 of 命令流().在跑(file)) send(`data: ${JSON.stringify({ 命令: { kind: '命令起', toolCallId: 在跑.toolCallId, 会话: 在跑.会话, command: 在跑.command, ...(在跑.cwd !== undefined ? { cwd: 在跑.cwd } : {}), at: 在跑.startedAt, 已有: 在跑.尾部 } })}\n\n`)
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
      },
    },
    {
      method: 'GET',
      path: '/models',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
        const defaultModel = stringSetting(settings, SETTING_MODEL_DEFAULT) ?? llmRef.model
        const 用户配置 = await loadUserConfig(configFilePath(opts.configHome ?? userConfigDir(process.env)))
        // 分组目录（每条提供方各自探、失败互相隔离）——**这是本端点的主产物**
        const { groups } = await modelCatalog(用户配置, known)
        const 当前组 = groups.find((g) => g.active)
        // 平表（`models`）仍回：给「当前值/默认值永远在列表里」这条老纪律用（会话日志里的模型可能
        // 早就不在任何一家的目录里了——那时它仍必须能显示出来，否则 UI 自相矛盾）
        const flat = [...new Set([
          ...(当前组?.models.map((m) => m.name) ?? []),
          ...groups.flatMap((g) => g.models.map((m) => m.name)),
          current, defaultModel,
        ])].filter((m) => m.trim() !== '')
        // 组里的 models 已经滤掉关掉的了 ⇒ declared 不再重复带 enabled（少一个没用字段）
        const 声明 = (当前组?.models ?? []).map((m) => ({ name: m.name, contextWindowTokens: m.contextWindowTokens }))
        return json(200, {
          current,
          currentSource: source,
          // 当前模型声明了图片输入没有（模型级 > 提供方级；未声明 = false）——Web 发送闸用它提示。
          currentVision: visionForModel(activeProvider(用户配置), current) ?? llmRef.supportsVision,
          default: defaultModel,
          models: flat,
          /** 分组目录（按提供方）：`{id,name,baseUrl,active,models[],failure?}`——UI 据此画分组选择器。 */
          groups,
          /** 当前那条的声明清单（带窗口）——选择器画徽章用，不必再问一次 /provider。 */
          declared: 声明,
          providerCount: 当前组?.probedCount ?? 0,
          /** 当前那条的失败（**只有它失败才写**；别家的失败在各组的 failure 里）——老字段，保持兼容。 */
          ...(当前组?.failure === undefined ? {} : { failure: 当前组.failure }),
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/session-model',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; model?: unknown; provider?: unknown }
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
        /**
         * **换提供方**（spec/session-model.md 演进节，2026-09-19 用户实测驱动）：
         * 提供方与模型是**一次选择的两半**（对齐 dsh 的 `ModelSelection { provider, model }`）——
         * 「先切提供方、再切模型」那两步在界面上不存在。给了 `provider` 就顺带把它设为当前
         * （写 `activeProviderId` + 热替换连接），与 `POST /provider {op:'activate'}` 同一条路。
         */
        const 用户配置 = await loadUserConfig(configFilePath(opts.configHome ?? userConfigDir(process.env)))
        if (typeof wanted.provider === 'string' && wanted.provider !== '') {
          const 目标 = (用户配置.providers ?? []).find((p) => p.id === wanted.provider)
          if (目标 === undefined) return json(404, { error: '没有这个提供方', code: 'not-found' })
          if (目标.enabled === false) return json(409, { error: '这个提供方已关闭：先打开它，或切到别的提供方', code: 'disabled' })
          if (activeProvider(用户配置)?.id !== 目标.id) {
            const cfgFile = configFilePath(opts.configHome ?? userConfigDir(process.env))
            await saveUserConfig(cfgFile, { ...用户配置, activeProviderId: 目标.id })
            applyActive(目标.id, 用户配置.providers ?? [])
          }
        }
        /**
         * 成员资格：**advisory（只作参考），不再硬拒**（spec/session-model.md 演进节）。
         *
         * 改前的口径是「清单取到 = 验过 ⇒ 不在里面就 400 `model-unavailable`」。它把用户卡死过：
         * 目录探不到时列表只剩一项（用户根本没得选），而目录探到了也不代表不能试——
         * dsh 那条注释说得更准：*catalog membership is advisory, so a route serving a model
         * it stopped advertising is missing from the groups yet perfectly usable*。
         *
         * 现在：**选择一律记下**，只如实回报「在不在目录里」（`found`）；真正的把关交给**下一次请求**——
         * 上游不支持会当场报错（流内错误帧那条已经会 fail loud），不再在选的时候替用户猜。
         */
        let providerModels: string[] | undefined
        try {
          providerModels = await llmRef.listModels()
        } catch {
          providerModels = undefined
        }
        // `found` = 这个模型**在不在**目录里（含用户手抄的声明清单）——**只如实回报，不据此拒绝**
        // （理由见上面那段：成员资格是 advisory；改前拿它硬拒，把「目录探不到时唯一能选的那一项」
        //  也一起拒掉了，用户看到的就是「切不了」）。
        const 声明 = (activeProvider(用户配置)?.models ?? [])
          .filter((m) => m.enabled !== false).map((m) => m.name)
        const found = providerModels === undefined ? null : providerModels.includes(model) || 声明.includes(model)
        // ① 落日志（真相）② 存默认（新会话起点）
        let seq: number | undefined
        if (sessionFile !== undefined) {
          // 单写者：会话在跑时它的日志归 run 写，这里再写就是两个写者 ⇒ 明拒（spec 的如实记）。
          // **用注册表判**（R10）：它比 `channels`/`runningLogs` 更早置位（后者要等 `onSessionLog`），
          // 否则"刚 /chat 就改名"这段窗口拦不住——而 `/running` 已经是注册表口径，两边必须同一份事实。
          if (runningOf(sessionFile) || channels.has(sessionFile)) {
            return json(409, { error: '该会话正在跑：等这一轮结束再切（切换是给下一个请求用的）', code: 'busy' })
          }
          if (!existsSync(sessionFile)) {
            return json(404, { error: `会话文件不存在：${String(wanted.session)}`, code: 'not-found' })
          }
          try {
            const log = await EventLog.restore(sessionFile, { onTruncated: () => undefined })
            seq = log.nextSeq()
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
          /** **在不在目录里**：true/false = 目录取到了、这就是答案；null = 目录取不到，不知道（**不猜**）。 */
          found,
          ...(typeof wanted.provider === 'string' && wanted.provider !== '' ? { provider: wanted.provider } : {}),
          session: typeof wanted.session === 'string' ? wanted.session : null,
          ...(seq === undefined ? {} : { seq }),
          defaultSaved,
        }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/workspace',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/workspaces',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/fs-dirs',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const settings = await loadSettings(globalSettingsFile(configDir()))
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        try {
          return json(200, await listChildDirs(roots, url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'POST',
      path: '/workspace',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
        // 与其把它拆一半，不如让用户知道「等它结束再切」（上游那条「不近似」的同一种态度）。
        // **判据含注册表**（R10）：`channels` 要等 `onSessionLog` 才置位，只认它就有"刚 /chat 就切项目"
        // 这段窗口——而 `/running` 已经是注册表口径，两边必须同一份事实。
        if (channels.size > 0 || runs.list({ status: 'running' }).length > 0) {
          return json(409, { error: '有会话在跑：切项目会拆掉它正在用的资源，等它结束再切', code: 'busy' })
        }
        const settingsFile = globalSettingsFile(configDir())
        const settings = await loadSettings(settingsFile)
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        // 登记过的工作区**一律可切**（菜单里摆着的就必须能点——见 `switchableRoots` 的由来；
        // 浏览仍只认 pickerRoots）。注意注册表要在这里**再读一次**（下面登记时也会读），
        // 因为「可切集合」依赖它，读一次就够。
        const registry = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        let target: string
        try {
          target = await resolvePickableDir(switchableRoots(roots, registry.state.workspaces.map((w) => w.root)), wanted.path)
        } catch (error) {
          const { status, body: errBody } = fileErrorStatus(error)
          return json(status, errBody, NOSNIFF)
        }
        // 顺序有讲究：**先登记、再写设置、最后切换**——任何一步失败都不会留下「记住了但没登记」的半截状态
        const log = registry
        const created = await log.create({ root: target, title: projectNameOf(target) })
        await saveSettings(settingsFile, setSetting(settings, SETTING_ACTIVE_WORKSPACE_ROOT, target))
        await switchRoot(target)
        return json(200, {
          root: activeRoot,
          name: projectNameOf(activeRoot),
          workspaceId: created.workspaceId,
          registered: true,
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/workspaces/unregister',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/commands',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        return json(200, { commands: createBuiltinCommandRegistry().list().map((c) => ({ name: c.name, description: c.description })) }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/command',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/apps',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const roots = opts.appRoots ?? applicationRoots(hostPlatform())
        const apps = roots.length === 0 ? [] : await listApplications(roots)
        return json(200, { platform: hostPlatform(), supported: roots.length > 0, roots, apps }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/open-external',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as {
          target?: unknown; app?: unknown; path?: unknown; reveal?: unknown
        }
        if (wanted.target !== 'finder' && wanted.target !== 'app') {
          return json(400, { error: "target 只能是 'finder' 或 'app'", code: 'bad-request' })
        }
        // path = **工作区相对**（缺省 '' = 活动根）；reveal = 在文件管理器里选中它（缺省 false）。
        // 类型在进路径门之前就判：`path: 42` 不该先被当成路径再报一个含糊的错。
        if (wanted.path !== undefined && typeof wanted.path !== 'string') {
          return json(400, { error: 'path 必须是字符串（相对工作区根的路径）', code: 'bad-request' })
        }
        if (wanted.reveal !== undefined && typeof wanted.reveal !== 'boolean') {
          return json(400, { error: 'reveal 必须是 boolean', code: 'bad-request' })
        }
        const 相对路径 = typeof wanted.path === 'string' ? wanted.path : ''
        const reveal = wanted.reveal === true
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
        // 路径门与 /file 一族同源：绝对路径 / `..` / 软链越界 ⇒ 400（`fileErrorStatus` 带稳定 code）。
        // 这一道是必须的：`open`/`explorer` 的 argv 直接来自它，路径若能从请求体逃出工作区，
        // 一个 cookie 就能把宿主机任意文件交给 GUI 打开。
        let 绝对路径: string
        try {
          绝对路径 = await resolveWorkspacePath(activeRoot, 相对路径)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
        const spec = launchSpecFor(hostPlatform(), target, 绝对路径, { reveal })
        if (spec === null) {
          const 动作 = reveal ? '在文件管理器里选中' : '打开工作区'
          return json(501, { error: `这个平台（${hostPlatform()}）上做不到「${动作}」`, code: 'unsupported' })
        }
        try {
          await (opts.openExternal ?? ((s2) => launchDetached(s2)))(spec)
        } catch (error) {
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'launch-failed' })
        }
        return json(200, { ok: true, command: spec.command, args: spec.args }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/session-profile',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
          sessionId, seq: log.nextSeq(), ts: new Date().toISOString(),
          type: 'policy/profile', profile: wanted.profile, by: 'user',
        })
        // 生效档跟着更新（下一次 /chat 会再按日志确认一次——这里只是让"当前这轮之后"立刻对）
        effectiveProfile = wanted.profile
        return json(200, { ok: true, profile: wanted.profile, appliesTo: 'next-request' }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/refs',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        try {
          return json(200, await listCandidates(activeRoot, url.searchParams.get('query') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'GET',
      path: '/files',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        try {
          return json(200, await listWorkspace(activeRoot, url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'GET',
      path: '/file',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/file/raw',
      // R6：cookie 或 Bearer **任一**有效（与 /file、/files、/file-version 同族）。
      auth: 'any',
      /**
       * **原始字节读面**（模块 10 P1 图片预览）：`/file` 是文本页——UTF-8 fatal 解码（图片会 415）、
       * 每页 2 MiB（大图会 413）、且按行分页（字节会被换行语义改动）。图片预览要的是**原始字节**，
       * 所以单开这条：不解码、不分页、**超 16 MiB 拒绝（413）而不是截断**（半张图比报错更坏）。
       *
       * content-type 只认图片扩展名（`rawContentType`），其余一律 `application/octet-stream`——
       * 工作区里的 `.html` **绝不**能被当文档解释（存储型 XSS 的经典入口；nosniff 是第二道防线）。
       */
      run: async (request, ctx) => {
        const { url, method } = ctx
        const rel = url.searchParams.get('path') ?? ''
        try {
          const raw = await readWorkspaceBytes(activeRoot, rel)
          return new Response(raw.bytes, {
            status: 200,
            headers: {
              'content-type': rawContentType(rel),
              // 与静态资源同两条纪律：不猜类型、不缓存（预览要看到磁盘上当前那份）
              'x-content-type-options': 'nosniff',
              'cache-control': 'no-store',
              'content-length': String(raw.size),
              // `image/svg+xml` 的脚本在 `<img>` 里不执行，但**直接导航**到这条 URL 时会在同源执行
              // （nosniff 不防这个）。沙箱 CSP 让这条永远只是「资源」：脚本/表单/同源读全关。
              'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            },
          })
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'GET',
      path: '/file-version',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        try {
          return json(200, await statWorkspaceVersion(activeRoot, url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'GET',
      path: '/watch',
      // R6：cookie 或 Bearer **任一**有效（与 /events /live /terminal/events 同族）。
      auth: 'any',
      /**
       * **工作区变更订阅**（spec/file-watch.md；`G2-40`）：把「磁盘变了」这件事推给页面。
       *
       * 为什么它不是 `/events` 的一部分：`/events` 的真相是**会话日志**（append-only + fold），
       * 文件变动**不是**事件、不进日志（用户拍板过的既决）——它是一条**过程态**通道，
       * 与 `/live` 同档：可丢、可重连、不写盘。此前页面只能靠「会话事件来了就探一眼」
       * （`page.js` 的 `scheduleVersionProbe`）⇒ 用户在编辑器里存盘、后台进程写产物、
       * `git checkout` 换分支，页面全都看不见（那是这条通道存在的唯一理由）。
       *
       * 帧：`ready`（水位/监听模式，告诉页面「接到哪儿了、有没有漏看」）→ `change`（一条变更，
       * `id:` 就是 seq）→ `gap`（起点滑出保留窗口，页面该**整块重取**，不许当成「只差这几条」）。
       * 重连靠浏览器的 `Last-Event-ID`：带上就**按 seq 续取**（够得着的补发，够不着的老实报 gap）。
       */
      run: async (request, ctx) => {
        const { url } = ctx
        let 会话名: string
        try {
          // 只用来当隔离键，但仍过同一道路径门（`/events` 同款）：越界/带分隔符的键直接 400，
          // 别让一个 `../x` 变成一条永远不会被认领的订阅。
          会话名 = basename(resolveSessionFile(sessionsDirOf(activeRoot), url.searchParams.get('session') ?? ''))
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        const 订 = watches.订阅({ root: activeRoot, taskId: 会话名 })
        const encoder = new TextEncoder()
        const queue: string[] = []
        const MAX_QUEUE = 1024
        let closed = false
        let target: ReadableStreamDefaultController<Uint8Array> | undefined
        let 丢过 = false
        const flush = (): void => {
          const c = target
          if (c === undefined || closed) return
          while (queue.length > 0 && (c.desiredSize ?? 1) > 0) {
            try { c.enqueue(encoder.encode(queue.shift()!)) } catch { closed = true; return }
          }
        }
        const push = (frame: string): void => {
          if (closed) return
          // 满则丢最旧：变更帧**可丢**（页面下一次会整块重取），但**丢过就要说**
          // ——「少了几条却看着像全都收到了」比丢帧本身更坏（与 /terminal/events 同一处分叉）。
          if (queue.length >= MAX_QUEUE) { queue.shift(); 丢过 = true }
          queue.push(frame)
          flush()
        }
        const 发 = (e: { seq: number; kind: string; path: string }): void => {
          push(`id: ${e.seq}\ndata: ${JSON.stringify({ kind: 'change', event: e })}\n\n`)
        }
        // 续取：`Last-Event-ID`（浏览器重连自带）优先于 `?since=`。够得着就补发，够不着就报 gap。
        const 起点 = Number(request.headers.get('last-event-id') ?? url.searchParams.get('since') ?? '0')
        const 补 = 订.取(Number.isFinite(起点) && 起点 > 0 ? 起点 : 0)
        if (补.断档) push(`data: ${JSON.stringify({ kind: 'gap', seq: 补.seq })}\n\n`)
        for (const e of 补.events) 发(e)
        const 水位 = 订.状态()
        push(`data: ${JSON.stringify({ kind: 'ready', seq: 订.取().seq, taskId: 会话名, mode: 水位.mode, dirs: 水位.dirs, truncated: 水位.truncated, ignores: 缺省忽略 })}\n\n`)
        const off = 订.on(发)
        const beat = setInterval(() => {
          if (丢过) { 丢过 = false; push(`data: ${JSON.stringify({ kind: 'gap', seq: 0 })}\n\n`) }
          push(HEARTBEAT_FRAME)
        }, HEARTBEAT_MS)
        const stop = (): void => {
          if (closed) return
          closed = true
          off()
          clearInterval(beat)
          订.close() // 订阅集里最后一个走的人会把盘面监听一起收掉（不泄漏 watcher/定时器）
          try { target?.close() } catch { /* 已经关了 */ }
        }
        request.signal.addEventListener('abort', stop, { once: true })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { target = controller; flush() },
          pull() { flush() },
          cancel() { stop() },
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
      method: 'GET',
      path: '/tasks',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        // 统一执行态在 core 一处映射（`agent/task-status.ts`）：机器枚举 + 屏上文案都给，页面不再各写词表。
        const tasks = backgroundRegistry().list().map((task) => mapBackgroundTask(task))
        return json(200, { tasks }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/task-stop',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const taskId = typeof body.taskId === 'string' ? body.taskId : ''
        if (taskId === '') return json(400, { error: '缺 taskId', code: 'bad-request' })
        return json(200, backgroundRegistry().stop(taskId))
      },
    },
    // 模块 13（spec/web-ui.md）：团队 / 子智能体 / 后台任务的路由体在 team-panel.ts，这里只注入运行态入口。
    ...teamRoutes({ sessionsDir: () => sessionsDirOf(activeRoot), running: (file) => runningOf(file) || runningLogs.has(file), liveWriterPid, writerBusyMessage, service: (file) => teamServices.get(file), projectDir: () => activeRoot }),
    // 模块 18（spec/web-ui.md）：目标 / 计划模式的用户写入口（spec/goal-ops.md、spec/plan-mode.md）。
    ...goalRoutes({
      resolveSession: (name) => resolveSessionFile(sessionsDirOf(activeRoot), name),
      busyReason: (file) => {
        const 外部队列写者 = runningOf(file) || runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (!(runningOf(file) || runningLogs.has(file) || channels.has(file) || 外部队列写者 !== undefined)) return undefined
        return 外部队列写者 === undefined ? '该会话正在跑' : writerBusyMessage(外部队列写者)
      },
    }),
    {
      method: 'GET',
      path: '/git',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        return json(200, await readGitFacts(activeRoot), NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/git/diff',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const rel = url.searchParams.get('path') ?? ''
        if (rel === '') return json(400, { error: '缺 path', code: 'bad-request' })
        const result = await readGitDiff(activeRoot, rel)
        return json(200, { path: rel, ...result }, NOSNIFF)
      },
    },
    {
      method: 'ANY',
      path: '/provider',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const cfgFile = configFilePath(opts.configHome ?? userConfigDir(process.env))
        const masked = (user: Awaited<ReturnType<typeof loadUserConfig>>) => ({
          providers: (user.providers ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            baseUrl: p.baseUrl,
            model: p.model ?? '',
            contextWindowTokens: p.contextWindowTokens ?? '',
            // 模型清单（决策 64）：**密钥以外全给**——界面上要就地编辑/排序/开关，遮了就没法编辑
            models: (p.models ?? []).map((m) => ({
              name: m.name,
              contextWindowTokens: m.contextWindowTokens ?? '',
              enabled: m.enabled !== false,
            })),
            enabled: p.enabled !== false,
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
          if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'method-not-allowed' })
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
        if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'method-not-allowed' })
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
          models?: unknown; enabled?: unknown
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
            // 关掉的提供方不能被设为当前（决策 64）：开关一关就该真的挡住，否则那个开关只是装饰。
            // 语义与「不许注销当前工作区」同款：**先切到别处再关**，不给「切过去再自动开回来」的魔法。
            if (list[at]!.enabled === false) {
              return json(409, { error: '这个提供方已关闭：先打开它，或切到别的提供方', code: 'disabled' })
            }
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
          // 模型清单（决策 64）：**整表替换**（增/删/改/排序/开关都是同一件事——页面把新的整表发上来）。
          // 服务端只归一化与校验：没有 `models` 键 = 不动它（老客户端/只改地址的调用不该把清单抹了）。
          const models = 'models' in req ? normalizeProviderModels(req.models) : (prev?.models ?? [])
          // 关闭档（决策 64）：只有明确给 false 才关（缺省保持——`enabled: undefined` 不是「关」）
          const enabled = req.enabled === false ? false : (req.enabled === true ? undefined : prev?.enabled)
          // **正在用的那条不许关**（与 activate 那条守卫成对）：关掉当前提供方之后，
          // 「当前是谁」就没有诚实的答案了（回落第一条 = 悄悄替用户改了连接）。先切到别处再关。
          if (enabled === false && prev !== undefined && (user.activeProviderId ?? list[0]?.id) === prev.id) {
            return json(409, { error: '这是当前在用的提供方：先切到别处再关', code: 'busy' })
          }
          const entry = {
            id: prev?.id ?? `pv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name,
            baseUrl,
            ...(apiKey !== undefined ? { apiKey } : {}),
            ...(model !== '' ? { model } : {}),
            ...(win !== '' ? { contextWindowTokens: win } : {}),
            ...(models.length > 0 ? { models } : {}),
            ...(enabled === false ? { enabled: false } : {}),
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
      },
    },
    {
      method: 'ANY',
      path: '/provider/test',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const cfgFile = configFilePath(opts.configHome ?? userConfigDir(process.env))
        const masked = (user: Awaited<ReturnType<typeof loadUserConfig>>) => ({
          providers: (user.providers ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            baseUrl: p.baseUrl,
            model: p.model ?? '',
            contextWindowTokens: p.contextWindowTokens ?? '',
            // 模型清单（决策 64）：**密钥以外全给**——界面上要就地编辑/排序/开关，遮了就没法编辑
            models: (p.models ?? []).map((m) => ({
              name: m.name,
              contextWindowTokens: m.contextWindowTokens ?? '',
              enabled: m.enabled !== false,
            })),
            enabled: p.enabled !== false,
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
        // 测连通 = 接入前探测（spec/provider-probe.md，`G7-10`）：拿**表单里那份**（或指定条目）真打一次。
        // 只列得出模型**不算通**——网关可以公开列模型而 key 可能没额度；还要一次最小补全真出话。
        if (url.pathname === '/provider/test') {
          if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'method-not-allowed' })
          const raw = await request.text()
          let body: unknown
          try {
            body = JSON.parse(raw)
          } catch {
            return json(400, { error: 'body 非 JSON', code: 'bad-request' })
          }
          const req = (typeof body === 'object' && body !== null ? body : {}) as {
            id?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown; vision?: unknown
          }
          const saved = await loadUserConfig(cfgFile)
          const byId = typeof req.id === 'string' ? (saved.providers ?? []).find((p) => p.id === req.id) : undefined
          const baseUrl = typeof req.baseUrl === 'string' && req.baseUrl.trim() !== ''
            ? req.baseUrl.trim()
            : (byId?.baseUrl ?? activeProvider(saved)?.baseUrl ?? llmRef.baseUrl)
          const apiKey = typeof req.apiKey === 'string' && req.apiKey !== ''
            ? req.apiKey
            : (byId?.apiKey ?? activeProvider(saved)?.apiKey)
          if (!/^https?:\/\//.test(baseUrl)) return json(400, { error: 'baseUrl 必须以 http:// 或 https:// 开头', code: 'bad-request' })
          // 探哪个型号：**点名**的 > 这条提供方声明的 > 它清单里第一个启用的（都没有 ⇒ 只探清单，报告里说清原因）
          const 型号 = (typeof req.model === 'string' && req.model.trim() !== '' ? req.model.trim() : undefined)
            ?? (byId?.model !== undefined && byId.model !== '' ? byId.model : (byId?.models ?? []).find((m) => m.enabled !== false)?.name)
          const t0 = Date.now()
          const report = await probeProvider(llmRef, { baseUrl, apiKey, vision: req.vision === true, ...(型号 !== undefined ? { model: 型号 } : {}) })
          return json(200, { ok: report.modelsOk && report.completionOk, baseUrl, ms: Date.now() - t0, ...report }, NOSNIFF)
        }
        if (method === 'GET') return json(200, masked(await loadUserConfig(cfgFile)), NOSNIFF)
        if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'method-not-allowed' })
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
          models?: unknown; enabled?: unknown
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
            // 关掉的提供方不能被设为当前（决策 64）：开关一关就该真的挡住，否则那个开关只是装饰。
            // 语义与「不许注销当前工作区」同款：**先切到别处再关**，不给「切过去再自动开回来」的魔法。
            if (list[at]!.enabled === false) {
              return json(409, { error: '这个提供方已关闭：先打开它，或切到别的提供方', code: 'disabled' })
            }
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
          // 模型清单（决策 64）：**整表替换**（增/删/改/排序/开关都是同一件事——页面把新的整表发上来）。
          // 服务端只归一化与校验：没有 `models` 键 = 不动它（老客户端/只改地址的调用不该把清单抹了）。
          const models = 'models' in req ? normalizeProviderModels(req.models) : (prev?.models ?? [])
          // 关闭档（决策 64）：只有明确给 false 才关（缺省保持——`enabled: undefined` 不是「关」）
          const enabled = req.enabled === false ? false : (req.enabled === true ? undefined : prev?.enabled)
          // **正在用的那条不许关**（与 activate 那条守卫成对）：关掉当前提供方之后，
          // 「当前是谁」就没有诚实的答案了（回落第一条 = 悄悄替用户改了连接）。先切到别处再关。
          if (enabled === false && prev !== undefined && (user.activeProviderId ?? list[0]?.id) === prev.id) {
            return json(409, { error: '这是当前在用的提供方：先切到别处再关', code: 'busy' })
          }
          const entry = {
            id: prev?.id ?? `pv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name,
            baseUrl,
            ...(apiKey !== undefined ? { apiKey } : {}),
            ...(model !== '' ? { model } : {}),
            ...(win !== '' ? { contextWindowTokens: win } : {}),
            ...(models.length > 0 ? { models } : {}),
            ...(enabled === false ? { enabled: false } : {}),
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
      },
    },
    {
      method: 'ANY',
      path: '/feedback',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/running',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 与改动前同口径：按**解析后的日志文件**判（`runningOf` 就是干这个的），而不是按会话名
        return json(200, { running: runningOf(file) })
      },
    },
    /**
     * **run 注册表**（R10；spec/run-registry.md）：三条端点把"哪个 run 在跑、谁启的、什么时候起的、
     * 结果怎样、能不能取消"从**只有服务端内部知道**变成可查询的基座能力。
     *
     * 与 `/running` 的分工：`/running` 是**按会话**的一个布尔（页面用它画"进行中"），
     * 这三条是**按 run** 的全量视图（产品用它做"这条记录的任务在跑吗/进度/结果"）。
     * 进度与结果**仍从会话日志读**（日志是唯一真相）——注册表只提供身份与状态，不复制正文。
     */
    {
      method: 'GET',
      path: '/runs',
      auth: 'any',
      run: async (request, ctx) => {
        const { url } = ctx
        const session = url.searchParams.get('session')
        // `?file=`：**日志文件名**（`s-123.jsonl`）。与 `?session=`（会话 **id**）分开两个参数是**有意**的——
        // 仓里这两样东西在别处都叫 `session`（`/running?session=` 要的是文件名！），同名不同义最容易咬人。
        // 不做"两个都试试"的宽容匹配。
        const file = url.searchParams.get('file')
        const status = url.searchParams.get('status')
        // `?mine=1`：**只回我启的**（R5 principal 的落点——本机那条路恒为 'local'，
        // 产品接了自己的 verifier 之后"我启的 run"才真的有区分度）
        const mine = url.searchParams.get('mine') === '1'
        // R14：**按标签查 run**（`?meta=k=v`，可重复，**全部满足**）。`k=v` 按**第一个** `=` 切分——
        // 值里允许 `=`（URL / base64 填充常带），键里不允许（键是产品自己起的短名字，限制它不痛）。
        // **不做宽容匹配**：没有 `=` / 键为空 / **同一个键给两个值**一律 400。最后一条尤其要紧——
        // 若按"后一个赢"，`?meta=record=42&meta=record=43` 这种拼错会**静默**变成另一个查询（不报错）。
        const metaQuery: Record<string, string> = {}
        for (const pair of url.searchParams.getAll('meta')) {
          const i = pair.indexOf('=')
          if (i <= 0) return json(400, { error: `meta 要写成 k=v（收到 ${JSON.stringify(pair)}）`, code: 'bad-request' })
          const k = pair.slice(0, i)
          if (Object.prototype.hasOwnProperty.call(metaQuery, k)) {
            return json(400, { error: `meta 的同一个键给了两个值：${k}`, code: 'bad-request' })
          }
          metaQuery[k] = pair.slice(i + 1)
        }
        // 查询也走同一套上限（决策 5）：33 对标签的查询与 33 条标签的写入是同一个越界，都该 fail loud。
        if (Object.keys(metaQuery).length > 0) {
          try {
            assertLabelsOk(metaQuery)
          } catch (error) {
            if (error instanceof SessionLabelError) return json(400, { error: error.message, code: 'bad-request' })
            throw error
          }
        }
        const 合法状态 = ['running', 'done', 'failed', 'cancelled'] as const
        if (status !== null && !(合法状态 as readonly string[]).includes(status)) {
          return json(400, { error: `status 只能是 ${合法状态.join(' / ')}`, code: 'bad-request' })
        }
        const list = runs.list({
          ...(session !== null && session !== '' ? { sessionId: session } : {}),
          ...(file !== null && file !== '' ? { logFile: file } : {}),
          ...(status !== null ? { status: status as (typeof 合法状态)[number] } : {}),
          ...(mine ? { principalId: ctx.principal?.id ?? 'local' } : {}),
          ...(Object.keys(metaQuery).length > 0 ? { meta: metaQuery } : {}),
        })
        return json(200, { runs: list, running: list.filter((r) => r.status === 'running').length }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/runs/:id',
      auth: 'any',
      run: async (request, ctx) => {
        const { params, method, url } = ctx
        const run = runs.get(params.id ?? '')
        if (run === undefined) return json(404, { error: `没有这个 run：${params.id}`, code: 'not-found' })
        return json(200, { run }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/runs/:id/cancel',
      auth: 'any',
      run: async (request, ctx) => {
        const { params, method, url } = ctx
        const run = runs.get(params.id ?? '')
        if (run === undefined) return json(404, { error: `没有这个 run：${params.id}`, code: 'not-found' })
        // **幂等**：没在跑就回 `cancelled:false` + 当前状态（"取消失败"与"本来就没跑"是两件事，
        // 但对调用方的含义相同：现在没有在跑的东西了）——不报错，也不假装成功
        const 结果 = runs.cancel(params.id ?? '')
        return json(200, { cancelled: 结果.cancelled, run: runs.get(params.id ?? '') }, NOSNIFF)
      },
    },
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
    {
      method: 'POST',
      path: '/answer',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
            ...(typeof req.optionId === 'string' ? { optionId: req.optionId } : {}),
            ...(req.modifiedInput !== undefined ? { modifiedInput: req.modifiedInput } : {}),
            ...(typeof req.answer === 'string' ? { answer: req.answer } : {}),
            ...(Array.isArray(req.selected) ? { selected: req.selected } : {}),
          })
        } catch (error) {
          // 未知/已应答的 id：409（一条决定只用一次——重复沿用必须看得见地失败）
          return json(409, { error: error instanceof Error ? error.message : String(error) })
        }
        return json(200, { ok: true })
      },
    },
    {
      method: 'GET',
      path: '/grants',
      // 本会话已授予的**工具确认**（`spec/permission-response.md` 决策 3）：**可枚举**——
      // 「撤得掉」的前提是「数得出来」（S-01 立下的两条规矩，这里同样成立）。
      //
      // **读的是 `grantsBySession` 而不是运行中的通道**（2026-09-22 定）：授予的寿命是**会话级**
      // （跨回合、跨 run，进程结束才失效），而通道是**每次 /chat 的临时件**（run 收尾就 delete）。
      // 拿通道当存在性判据会让「这一回合刚批的总是允许，跑完就查不到、也撤不掉」——与那一档
      // 「本会话内不再询问」的语义直接矛盾。
      auth: 'any',
      run: async (request, ctx) => {
        const { url } = ctx
        let sessionFile: string
        try {
          sessionFile = resolveSessionFile(sessionsDirOf(activeRoot), url.searchParams.get('session') ?? '')
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 没授予过 ⇒ 空表（**不是错误**）：问一个没批过的会话本该得到「没有」
        const 账 = grantsBySession.get(sessionFile)
        if (账 === undefined) return json(200, { grants: [] })
        return json(200, {
          // 形状：**账本视图**（撤销过的也带着 `allowed:false` 报出来——那是审计事实）。
          // 呈现侧只画 `allowed` 的那几条（面板写的是「本会话**已允许**」）。
          grants: 账.list().map((row) => ({
            // 键 → 工具名（本端点只说这一个类别的事；未来若列出别的类别再改形状）
            toolName: row.key.startsWith('tool:') ? row.key.slice('tool:'.length) : row.key,
            description: row.description,
            allowed: row.allowed,
            ...(row.at !== undefined ? { at: row.at } : {}),
            ...(row.reason !== undefined ? { reason: row.reason } : {}),
          })),
        })
      },
    },
    {
      method: 'POST',
      path: '/grants/revoke',
      // 撤销一个本会话的工具授予（同 `/answer` 的路径门与 cookie 围栏）。
      //
      // **幂等**：没有账本 / 没授予过 ⇒ `changed: false`（不是错误——撤销一个不存在的东西
      // 不该让人处理失败，也与 `SessionGrants.revoke` 的「撤销从未授予过的 = 空操作」同一口径）。
      // 读的是 `grantsBySession`（见 GET /grants 的注释：授予是会话级、通道是每 run 的临时件）。
      auth: 'any',
      run: async (request, ctx) => {
        let body: unknown
        try {
          body = JSON.parse(await request.text())
        } catch {
          return json(400, { error: 'body 非 JSON' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; toolName?: unknown }
        if (typeof req.session !== 'string' || typeof req.toolName !== 'string') {
          return json(400, { error: '缺 session / toolName' })
        }
        let sessionFile: string
        try {
          sessionFile = resolveSessionFile(sessionsDirOf(activeRoot), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        const 账 = grantsBySession.get(sessionFile)
        if (账 === undefined) return json(200, { ok: true, changed: false })
        return json(200, {
          ok: true,
          changed: 账.revoke(req.toolName, { at: new Date().toISOString(), reason: '用户撤销本会话授予' }),
        })
      },
    },
    {
      method: 'GET',
      path: '/events',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/page',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/settings',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const file = globalSettingsFile(configDir())
        const settings = await loadSettings(file)
        const personaFile = stringSetting(settings, SETTING_AGENT_PERSONA_FILE) ?? null
        return json(200, {
          file,
          // 启动环境那一档（**缺省档**：会话没有 policy/profile 事件时用它）。
          // 会话内可以切（POST /session-profile）——文案与判据在页面侧说清"缺省 vs 会话内"。
          profile: opts.profile ?? null,
          values: {
            theme: normalizeTheme(settings.values[SETTING_UI_THEME]),
            fontSize: clampFontSize(settings.values[SETTING_UI_FONT_SIZE]),
            scale: normalizeUiScale(settings.values[SETTING_UI_SCALE]),
            sendWhileBusy: normalizeSendWhileBusy(settings.values[SETTING_UI_SEND_WHILE_BUSY]),
            processDisplay: normalizeProcessDisplay(settings.values[SETTING_UI_PROCESS_DISPLAY]),
            goalMode: normalizeGoalMode(settings.values[SETTING_UI_GOAL_MODE]),
            modelDefault: stringSetting(settings, SETTING_MODEL_DEFAULT) ?? null,
            // 人格（spec/system-prompt.md 决策 9）：默认人格文件；null = 缺省编程 agent
            personaFile,
          },
          // 已安装的人格预设（用户级 + 项目级；同名用户级胜出）。`current` 按真实路径比对，
          // 不是按 id——同一个人格可能同时存在于两个目录，路径才是「哪一份」。
          personas: listPersonaFiles(activeRoot, configDir()).map((e) => ({
            id: e.id,
            file: e.file,
            scope: e.scope,
            current: personaFile !== null && resolve(activeRoot, personaFile) === resolve(e.file),
          })),
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/settings',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) return json(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）` })
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        const file = globalSettingsFile(configDir())
        let settings = await loadSettings(file)
        // 只认这几个键（**白名单**，不是「有什么写什么」）；值一律归一化，手改坏的值也能读回来
        if ('theme' in patch) settings = setSetting(settings, SETTING_UI_THEME, normalizeTheme(patch.theme))
        if ('fontSize' in patch) settings = setSetting(settings, SETTING_UI_FONT_SIZE, clampFontSize(patch.fontSize))
        if ('scale' in patch) settings = setSetting(settings, SETTING_UI_SCALE, normalizeUiScale(patch.scale))
        if ('sendWhileBusy' in patch) settings = setSetting(settings, SETTING_UI_SEND_WHILE_BUSY, normalizeSendWhileBusy(patch.sendWhileBusy))
        if ('processDisplay' in patch) settings = setSetting(settings, SETTING_UI_PROCESS_DISPLAY, normalizeProcessDisplay(patch.processDisplay))
        if ('goalMode' in patch) settings = setSetting(settings, SETTING_UI_GOAL_MODE, normalizeGoalMode(patch.goalMode))
        // 人格（spec/system-prompt.md 决策 9）：null/'' = 回到缺省编程 agent；字符串 = 设默认（先按
        // 真实可读校验——存一个坏路径会让**下一次启动**失败，且失败点离用户操作很远）。只写**新会话**默认。
        if ('personaFile' in patch) {
          const 值 = patch.personaFile
          if (值 === null || 值 === '') {
            settings = setSetting(settings, SETTING_AGENT_PERSONA_FILE, undefined)
          } else if (typeof 值 === 'string') {
            try {
              readPersonaText(值, activeRoot)
            } catch (error) {
              if (error instanceof PersonaError) return json(400, { error: error.message, code: 'bad-request' })
              throw error
            }
            settings = setSetting(settings, SETTING_AGENT_PERSONA_FILE, 值)
          } else {
            return json(400, { error: 'personaFile 必须是人格文件路径或 null', code: 'bad-request' })
          }
        }
        await saveSettings(file, settings)
        const personaFile = stringSetting(settings, SETTING_AGENT_PERSONA_FILE) ?? null
        return json(200, {
          file,
          values: {
            theme: normalizeTheme(settings.values[SETTING_UI_THEME]),
            fontSize: clampFontSize(settings.values[SETTING_UI_FONT_SIZE]),
            scale: normalizeUiScale(settings.values[SETTING_UI_SCALE]),
            sendWhileBusy: normalizeSendWhileBusy(settings.values[SETTING_UI_SEND_WHILE_BUSY]),
            processDisplay: normalizeProcessDisplay(settings.values[SETTING_UI_PROCESS_DISPLAY]),
            goalMode: normalizeGoalMode(settings.values[SETTING_UI_GOAL_MODE]),
            modelDefault: stringSetting(settings, SETTING_MODEL_DEFAULT) ?? null,
            personaFile,
          },
          personas: listPersonaFiles(activeRoot, configDir()).map((e) => ({
            id: e.id,
            file: e.file,
            scope: e.scope,
            current: personaFile !== null && resolve(activeRoot, personaFile) === resolve(e.file),
          })),
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/personas',
      // 新建人格预设（spec/system-prompt.md 决策 9，Web 设置「新建人格」）：**写文件**，不是改设置。
      // 落点是 `<配置目录>/personas/<id>.md` 或 `<项目>/.daluo/personas/<id>.md`——与 CLI
      // `daluo persona install` 是同一批文件，两条入口不许各存一份。设默认仍走 `POST /settings { personaFile }`。
      auth: 'any',
      run: async (request, ctx) => {
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) return json(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）` })
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        // **id 就是文件名**：只允许小写字母/数字/点/横线/下划线，且必须以字母或数字开头——
        // 挡掉 `..` 与路径分隔符；限定小写还顺带挡住 Windows 上 `Xiaoluo.md` / `xiaoluo.md` 的双份。
        const id = typeof patch.id === 'string' ? patch.id.trim() : ''
        if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(id)) {
          return json(400, { error: '人格 id 只能用小写字母、数字、点、横线、下划线（开头须是字母或数字，≤41 字符）', code: 'bad-request' })
        }
        const content = typeof patch.content === 'string' ? patch.content : ''
        if (content.trim() === '') return json(400, { error: '人格正文不能为空（空人格会让模型失去身份）', code: 'bad-request' })
        if (Buffer.byteLength(content, 'utf8') > MAX_PERSONA_BYTES) return json(400, { error: '人格正文超过 256KB 上限（人格文本会整份进 system 首段）', code: 'bad-request' })
        const scope = patch.scope === 'project' ? 'project' : 'user'
        const dir = scope === 'project' ? projectPersonaDir(activeRoot) : userPersonaDir(configDir())
        const file = join(dir, `${id}.md`)
        // **已存在不覆盖**：页面「新建」是造一个新的。覆盖有另一条明确入口（`persona install --force` /
        // `update`）——静默覆盖会把用户没备份的旧人格冲掉。
        if (existsSync(file)) return json(400, { error: `人格 ${id} 已存在：${file}（换个名字，或先删掉它再建）`, code: 'bad-request' })
        try {
          mkdirSync(dir, { recursive: true })
          writeFileSync(file, content, 'utf8')
        } catch (error) {
          return json(500, { error: `写人格文件失败：${error instanceof Error ? error.message : String(error)}` })
        }
        // 「立即设为默认」是**同一个操作的后半段**：写好文件再写设置；设置写失败时文件已经在了，
        // 如实报错（不回滚——文件本身是有效的，用户可以在列表里手动设默认）。
        if (patch.setDefault === true) {
          const 设置文件 = globalSettingsFile(configDir())
          const 设置 = await loadSettings(设置文件)
          await saveSettings(设置文件, setSetting(设置, SETTING_AGENT_PERSONA_FILE, file))
        }
        return json(200, { id, file, scope })
      },
    },
    {
      method: 'GET',
      path: '/plugin-ui',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const { probe } = await buildTools() // 先建/复用工具装配：诊断 probe 决定了装配里有没有那一条
        const asm = await decisionFor(probe, (await buildTools()).tools)
        try {
          return json(200, { rows: asm.ui.list() }, NOSNIFF)
        } catch (error) {
          return json(500, { error: `插件行读不出来：${error instanceof Error ? error.message : String(error)}` })
        }
      },
    },
    {
      method: 'POST',
      path: '/plugin-ui',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) return json(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）` })
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        if (typeof patch.id !== 'string' || patch.id === '') return json(400, { error: '缺 id', code: 'bad-request' })
        if (!('value' in patch)) return json(400, { error: '缺 value', code: 'bad-request' })
        const { probe } = await buildTools()
        const asm = await decisionFor(probe, (await buildTools()).tools)
        try {
          const value = await asm.ui.set(patch.id, patch.value)
          return json(200, { id: patch.id, value }, NOSNIFF)
        } catch (error) {
          if (error instanceof PluginUiNotFoundError) return json(404, { error: error.message })
          if (error instanceof PluginUiValueError) return json(400, { error: error.message, code: 'bad-request' })
          // 插件自己的 set 抛了：如实转出原因，不当成功（spec/plugin-ui.md 决策 5）
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // 页面侧插件的素材面与数据面（spec/plugin-page.md）：路由与处理器都在 plugin-page.ts，
    // 这里只把「按根缓存的决策点装配」注入进去（它属于载体）。
    ...pluginPageRoutes(pageAssembly),
    // 模块 11「插件」页（spec/web-ui.md）：列表读的是**同一次装配**；启停只写设置 + 弃旧装配
    //（下一条消息重新装配 ⇒ 立即生效，不重启 serve；内置/注册表在服务端 403，不允许停止）。
    ...pluginManagementRoutes({
      assembly: pageAssembly,
      settingsFile: () => globalSettingsFile(configDir()),
      reload: async () => {
        const 旧 = decisionAssembly
        decisionAssembly = undefined
        decisionRoot = undefined
        if (旧 !== undefined) await 旧.then((a) => a.dispose()).catch(() => undefined)
      },
    }),
    // Vite 前端的带 hash 资源（`spec/web-frontend.md` 决策 3）：`/assets/*`，处理器在 `web.ts`。
    // 与内建 UI 走同一条让位规则——`ui: false` 时产品 SPA 占 `/`，不该被内建前端截走
    // （R2「谁占 `/` 由装配方定」）。
    ...(uiEnabled ? webRoutes({ assembly: pageAssembly, themeCss: () => themeStyleTag(homedir()).css, uiCsp, webDir: opts.webDir }) : []),
    {
      method: 'GET',
      path: '/sessions',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
    if (url.searchParams.get('grouped') === '1') {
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
            const 一份 = await sessionSummaries(
              w.root, active ? runningOf : undefined,
              active ? orderOfRoot(await loadSettings(globalSettingsFile(configDir())), w.root) : undefined,
            )
            return {
              name: w.title, root: w.root, active, exists: true,
              // 每个根的派生 revision：**不发给客户端**（内部对账用），只进这次响应的 revision
              revision: 一份.revision,
              sessions: 一份.rows
                .filter((r) => includeArchived || r.archived !== true)
                .map(({ archived, ...rest }) => (includeArchived && archived === true ? { ...rest, archived: true } : rest)),
            }
          } catch (error) {
            return { name: w.title, root: w.root, active, exists: true, sessions: [], error: error instanceof Error ? error.message : String(error) }
          }
        }))
        // 活动工作区排最前（用户在看的是它）
        groups.sort((a, b) => Number(b.active) - Number(a.active))
        /**
         * **响应 revision**（`G10-39`）：把**每个根**的派生 revision + 归档档并起来算。
         *
         * 为什么不只算活动根：这条响应里**还有别的根**（分组视图把全部工作区都画出来）——
         * 只比活动根会在「别处新建/改了会话、换了个工作区」之后错误地回答「没变」，
         * 侧栏就永远看不到那一组。并进来之后，「同一个响应 revision」⟺「同一份响应」。
         */
        const 响应revision = fileHash(JSON.stringify([
          includeArchived, groups.map((g) => [g.root, g.exists, g.revision ?? g.error ?? '']),
        ]))
        if (url.searchParams.get('revision') === 响应revision) {
          return json(200, { unchanged: true, revision: 响应revision }, NOSNIFF)
        }
        return json(200, { groups: groups.map(({ revision: _r, ...g }) => g), active: activeRoot, revision: 响应revision }, NOSNIFF)
    }
        const includeArchived = url.searchParams.get('archived') === '1'
        const 一份 = await sessionSummaries(
          activeRoot, runningOf,
          orderOfRoot(await loadSettings(globalSettingsFile(configDir())), activeRoot),
        )
        // 没变就别再回一份一模一样的大载荷（`G10-39`）：客户端据此跳过重建
        if (url.searchParams.get('revision') === 一份.revision) return json(200, { unchanged: true, revision: 一份.revision }, NOSNIFF)
        return json(200, {
          sessions: 一份.rows
            .filter((r) => includeArchived || r.archived !== true)
            .map(({ archived, ...rest }) => (includeArchived && archived === true ? { ...rest, archived: true } : rest)),
          archivedHidden: includeArchived ? 0 : 一份.rows.filter((r) => r.archived === true).length,
          revision: 一份.revision,
        })
      },
    },
    {
      method: 'ANY',
      path: '/sessions/order',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'GET',
      path: '/sessions/anchors',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
      },
    },
    {
      method: 'POST',
      path: '/sessions/fork',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
        const 外部分支写者 = runningOf(file) || runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (runningOf(file) || runningLogs.has(file) || channels.has(file) || 外部分支写者 !== undefined) {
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
      },
    },
    {
      method: 'POST',
      path: '/sessions/rename',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
        const 外部队列写者 = runningOf(file) || runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (runningOf(file) || runningLogs.has(file) || channels.has(file) || 外部队列写者 !== undefined) {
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
      },
    },
    {
      method: 'POST',
      path: '/sessions/archive',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
        const 外部队列写者 = runningOf(file) || runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (runningOf(file) || runningLogs.has(file) || channels.has(file) || 外部队列写者 !== undefined) {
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
      },
    },
    /**
     * **会话标签**（R25 决策；spec/session-events.md）：给"这次 run 关联哪个业务实体"这类**关联标识**
     * 一个去处，而**不给事件词表开注册口子**。写进日志（`session/labels` 事件，走唯一真相那条路），
     * 但 `fold` 对它显式 no-op ⇒ **不进决策链**；读它走 `/sessions` 返回里的 `labels`（独立投影）。
     *
     * 三道闸与 `/sessions/archive` 同款（凡写日志的端点都该有）：400 形状不对 / 404 没这个会话 /
     * 409 正在跑（日志归那一轮写）。
     */
    {
      method: 'POST',
      path: '/sessions/labels',
      auth: 'any',
      run: async (request) => {
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; labels?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        if (typeof req.labels !== 'object' || req.labels === null || Array.isArray(req.labels)) {
          return json(400, { error: 'labels 要是对象（字符串字典；{} 表示清空）', code: 'bad-request' })
        }
        const labels: Record<string, string> = {}
        for (const [k, v] of Object.entries(req.labels as Record<string, unknown>)) {
          if (typeof v !== 'string') return json(400, { error: `标签值必须是字符串：${k}`, code: 'bad-request' })
          labels[k] = v
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        const 外部队列写者 = runningOf(file) || runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (runningOf(file) || runningLogs.has(file) || channels.has(file) || 外部队列写者 !== undefined) {
          const why = 外部队列写者 === undefined ? '该会话正在跑' : writerBusyMessage(外部队列写者)
          return json(409, { error: `${why}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
        }
        try {
          const log = await EventLog.restore(file, { onTruncated: () => undefined })
          await setLabels(log, labels)
          return json(200, { session: req.session, labels }, NOSNIFF)
        } catch (error) {
          if (error instanceof SessionLabelError) return json(400, { error: error.message, code: 'bad-request' })
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
    {
      method: 'POST',
      path: '/sessions/delete',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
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
        const 外部队列写者 = runningOf(file) || runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (runningOf(file) || runningLogs.has(file) || channels.has(file) || 外部队列写者 !== undefined) {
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
      },
    },
    {
      method: 'GET',
      path: '/sessions/export',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let exportFile: string
        try {
          // **用户输入决定文件路径 ⇒ 必须走同一道门**（basename + isWithinDir + realpath 包含）
          exportFile = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        /**
         * **先预扫体积，再决定读还是拒**（`G2-41`，spec/session-export.md 演进节）。
         *
         * 此前是 `readFile(exportFile)` 一把梭：一份几百 MB 的会话会把**整个文件**拉进内存
         * （并且把事件循环按住），而客户端还在傻等 —— 一次导出不该变成一次内存事故。
         * 现在：`stat` 先看体积，超限直接 **413**（一个字节都不读），并把**原始体积**写进响应头
         * （客户端据此知道「要导出的东西到底多大」，而不是只看到一句「太大了」）。
         */
        let 体积: number
        try {
          体积 = (await stat(exportFile)).size
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        const 上限 = opts.maxExportBytes ?? DEFAULT_MAX_EXPORT_BYTES
        if (体积 > 上限) {
          return json(413, {
            error: `会话文件 ${体积} 字节，超过导出上限 ${上限} 字节`,
            // 413 的**词表码**是 `payload-too-large`（`spec/web-errors.md`；自己另造一个会被漏斗拦成 500）
            code: 'payload-too-large',
            bytes: 体积,
            limit: 上限,
          }, {
            ...NOSNIFF,
            // **原始体积**写进响应头：客户端/运维一眼看得出「有多大」（错误体里也有，头是给脚本的）
            'x-daluo-bytes': String(体积),
            // **排除清单**：单会话导出**没有任何排除项** —— 如实写 `none`，别让客户端去猜
            // 「是没有排除，还是这家店不报排除」（`G2-41` 的原话要求「排除清单写进响应头」；
            // 本仓的导出是**单文件**，没有多文件打包那份排除名单，如实标 `none`）
            'x-daluo-excluded': 'none',
          })
        }
        // 读用**流**（不是 `readFile`）：体积已过门，但仍不该为一次下载把整份塞进内存
        const 流 = createReadStream(exportFile) as unknown as ReadableStream<Uint8Array>
        return new Response(流, {
          status: 200,
          headers: {
            'content-type': 'application/x-ndjson; charset=utf-8',
            // 浏览器有了它才会当下载而不是当页面渲染
            'content-disposition': `attachment; filename="${basename(exportFile)}"`,
            'content-length': String(体积),
            // 这两条在**成功**的时候也要有（脚本两端读同一组头，不必分叉）
            'x-daluo-bytes': String(体积),
            'x-daluo-excluded': 'none',
          },
        })
      },
    },
    {
      method: 'GET',
      path: '/tokens',
      // **排在表末尾**：`/tokens` 与 `/trajectory` 是同类（读侧派生），但插在中间会**位移其后全部
      // `file:line` 引用**——本仓 spec 有十来处引用 `server.ts:NNNN`（web-errors / provider-probe /
      // run-registry / agent-parity…）。追加在末尾 = 那些引用一个都不用动（别把它挪回中间）。
      //
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url } = ctx
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 快照读（与 `/trajectory` 同口径）：文件不存在即 404——**不**照搬 `/events` 的「允许订阅尚未
        // 创建的会话」（那是流，UI 会在会话创建前订阅；快照读拿一个空账只会掩盖拼错的会话名）。
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        let log: EventLog
        try {
          // 容忍末行撕裂（会话可能正在写）：账是读侧派生，不该因为半行而整条不可用
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        // token 计量快照（spec/token-meter.md）：平铺返回（与 `/provider` 给分母对称）。
        // 读侧用**仓库缺省密度**估算（`estimateTokens`）——声明的 `charsPerToken` 接的是会话内的
        // `TokenEstimator`（压缩阈值那条路），读侧没有活会话的自校准状态。
        return json(200, measureSessionTokens(log.snapshot(), estimateTokens))
      },
    },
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

  /**
   * **请求体上限**（R4）：`resolveMaxBodyBytes` 是唯一解析点，两个消费方都走它——
   * 适配器（读 body 前，经 `handle.maxBodyBytesFor`）与处理器（`ctx.maxBodyBytes`）。
   * 这一行同时是**全局值的装配期校验**（不是正整数就抛，不等第一个请求）。
   */
  const maxBodyBytesFor = (method: string, pathname: string): number =>
    resolveMaxBodyBytes(endpointRoutes.match(method, pathname)?.route.maxBodyBytes, opts.maxBodyBytes)
  void resolveMaxBodyBytes(undefined, opts.maxBodyBytes) // 装配期 fail loud（值本身不缓存：路由级可能覆盖它）

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const method = request.method
    try {
      // 关一：信任围栏（每个请求都过；spec/web-transport.md §2）
      const trust = evaluateTrust({
        // 只用 header，**不从 URL 兜底**（2026-09-15 独立自审证伪的旧实现：兜底会把「缺 Host」
        // 变成 loopback 而永远放行——spec §2「缺 Host 直接拒」曾因此不可达）。
        // 载体约定：调用方必须给出 authority（HTTP 适配器传 Host header；自定义载体自行决定）。
        host: request.headers.get('host') ?? undefined,
        origin: request.headers.get('origin') ?? undefined,
        secFetchSite: request.headers.get('sec-fetch-site') ?? undefined,
      }, opts.trust)
      if (!trust.ok) return json(trust.status, { error: trust.reason })

      /**
       * **授权先于"这个路径存不存在"**（spec/web-routing.md；R6 四档 auth）。
       *
       * 顺序是有意的，而且**判据钉着它**（`server.test.ts`「未授权优先于 404（不泄漏有哪些路径）」）：
       * 先查表再验授权的话，未带凭证的探测者拿到的 401/404 之差就暴露了「哪些路径存在」。
       * 所以：①命中且 `public` ⇒ 直接跑；②其余（含**表里没有的路径**）先验凭证，不过就 401；
       * ③验过了再看表：命中就跑、没命中才 404。
       *
       * 四档语义（`public | cookie | bearer | any`）：cookie = 本机 launch token 换来的那枚；
       * bearer = `Authorization: Bearer <launchToken>`（API 调用方）；`any` = 任一有效即可。
       * **"是谁"与"够不够权限"由 `auth.ts` 判**（R5 + R6 后半，spec/auth-principal.md）：
       * 验证器可插拔（`opts.verifier`，缺省 = 本机 launch token 那个，与 R1 落的现状逐字等价），
       * 判定是纯函数 `decideAuth`（没身份 ⇒ 401；有身份但缺角色 ⇒ 403）。
       * 表里没有的路径要求 **`any`**（两条通道任一有效即可）：反泄漏只需要"**没有**有效凭证 ⇒ 401"，
       * 而既然 65 条端点都已认 Bearer（表项 67 − 2 条 public），miss 分支只认 cookie 的话，拿**有效 Bearer** 的 API 调用方
       * 查错了路径会收到 401 + 一句"去换 cookie"，把"路径不存在"报成"没授权"——两条通道对
       * 同一个不存在的路径应当同样回 404（活体实测过这个不一致）。
       *
       * **静态挂载插在这条链的末尾（spec/web-static.md 决策 1/2）**：先表后静态（API 优先——反过来的话
       * 挂在 `/` 的产品 SPA 会把 `/sessions` 全吃掉，页面正常而 API 全 404，是最难查的一类故障），
       * 且**凭证仍先于"路径存不存在"**（未授权探测者拿不到 200/401 之差去枚举文件是否存在）。
       */
      const 命中 = endpointRoutes.match(method, url.pathname)
      // 静态只认 GET/HEAD：其余方法对静态路径就是"没有这条路"（与表同口径——不造 405）
      const 静态 =
        命中 === null && (method === 'GET' || method === 'HEAD') ? matchStaticMount(staticMounts, url.pathname) : undefined
      // 免认证只有两种声明：表里那条路由写了 `public`，或静态挂载写了 `public`（**不默认 public**）
      const 免认证 = 命中 !== null ? 命中.route.auth === 'public' : 静态?.mount.auth === 'public'
      let 身份: Principal | undefined
      if (!免认证) {
        // 走到这里两个来源都不可能是 `public`（那是上面那条分支）——断言给 TS 看，不是兜底
        const 需要: 'cookie' | 'bearer' | 'any' =
          命中 !== null
            ? (命中.route.auth as 'cookie' | 'bearer' | 'any')
            : ((静态?.mount.auth ?? DEFAULT_STATIC_AUTH) as 'cookie' | 'bearer' | 'any')
        // **验证器抛异常按"没认出来"处理**（spec/auth-principal.md 决策 4）：跑在请求路径上的东西
        // 抛出去会把「伪造凭证」变成 500，而 500 比 401 多告诉攻击者一件事。
        let 认过: Verified | undefined
        try {
          认过 = await verifier(request)
        } catch {
          认过 = undefined
        }
        const 判 = decideAuth({ auth: 需要, roles: 命中?.route.roles, verified: 认过 })
        if (!判.ok) return json(判.status, { error: 判.reason, code: 判.status === 403 ? 'forbidden' : 'unauthorized' })
        身份 = 判.principal
      }
      // R4：把**解析好的**上限一并交给处理器（处理器别再引用常量——适配器问的是同一个函数）
      if (命中 !== null) {
        return await 命中.route.run(request, {
          params: 命中.params,
          url,
          method,
          maxBodyBytes: resolveMaxBodyBytes(命中.route.maxBodyBytes, opts.maxBodyBytes),
          ...(身份 === undefined ? {} : { principal: 身份 }),
        })
      }
      if (静态 !== undefined) return await serveStatic(静态.mount, 静态.subPath, method, url.pathname)

      // 表里没有这个 (方法, 路径) —— **404 是表说了算**（不是"没被任何 if 接住"）。
      // 如实写清方法+路径，便于调用方自查（拼错路径/用错方法都会走到这里）。
      return json(404, { error: `not found: ${method} ${url.pathname}`, code: 'not-found' })

    } catch (error) {
      return json(500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  return {
    fetch: handle,
    launchToken,
    // 真实匹配顺序的只读视图（内建 + 注入，已按优先级排好）：装配方能自审"我那条有没有被挡住"
    routes: endpointRoutes.list(),
    // R10：装配方直接查/验注册表（诊断、测试断言、产品自己做进度面板）
    runs,
    // R4：适配器在**读 body 之前**问上限（body 是在派发/匹配之前读进来的）
    maxBodyBytesFor,
    close: async () => {
      // 关闭时释放派生索引的 sqlite 句柄：索引是**进程级复用**的长连接，不释放会在 Windows 上
      // 锁住 .daluo/index/*.sqlite（删目录/重建报 EBUSY；POSIX 因允许 unlink 打开中的文件而掩盖）。
      // 装配失败的 promise 直接吞掉：半路抛错时资源未建成（或已由调用方善后），close 不该再抛。
      const assembly = await toolsAssembly?.catch(() => undefined)
      await assembly?.close()
      const cua = await cuaAssembly?.catch(() => undefined)
      await cua?.close()
      // **插件装配也是进程级资源**（`ctx.effect` 里可能 spawn 子进程、开监听、挂 watcher）：
      // 服务关了不 dispose 就是孤儿进程/泄漏句柄（2026-11-02 由 CodeWave 网关插件真跑暴露：
      // 服务关掉后代理子进程还在 18999 上监听）。按根缓存的决策装配同上，吞掉装配失败。
      const decision = await decisionAssembly?.catch(() => undefined)
      decisionAssembly = undefined
      await decision?.dispose()
      // 终端是本进程起的长驻 shell：**必须一起收**，否则服务关了、shell 还挂着（孤儿进程；
      // 上游 terminal 服务的 dispose 同理是 awaited 收尾）。注册表在这个闭包里，所以收在这里。
      await terminals.closeAll()
      // 变更订阅的盘面监听同样是进程级资源：服务关了还挂着就是泄漏的文件描述符。
      watches.close()
      退订命令流() // 命令流是进程级登记：服务这层只借它的帧，关了就把订阅摘掉（登记本身不归服务）
    },
  }
}

/**
 * IncomingMessage → Fetch `Request`（node:http 适配器的上半）+ 体积是否超限。
 *
 * `maxBodyBytes`（R4）：**调用方先问 `handle.maxBodyBytesFor(method, pathname)` 再传进来**——
 * body 是在派发（含路由匹配）之前读的，所以"上限"必须在这一层就能确定，否则路由级的
 * `maxBodyBytes` 形同虚设。
 *
 * `signal`：客户端断开时中止——`/events` 靠它停止轮询（否则断连后 watcher 一直转）。
 */
async function toRequest(req: IncomingMessage, maxBodyBytes: number): Promise<{ request: Request; tooLarge: boolean }> {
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
  const read = withBody ? await readCappedBytes(req, maxBodyBytes) : undefined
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
 * 从 `req.url`（原始 path+query，可能是 `undefined`）取 pathname。
 * 与派发层的 `new URL(request.url).pathname` **同口径**（host 与 pathname 无关，故占位即可）——
 * R4 要拿它去问"这条路径的上限"，两边不一致就会出现"匹配得到却按别的上限读"。
 */
function urlPathnameOf(rawUrl: string | undefined): string {
  return new URL(rawUrl ?? '/', 'http://localhost').pathname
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

export function createDaluoServer(opts: DaluoServerOptions): Server & { launchToken: string; routes: readonly RouteDef[]; runs: RunRegistry; dispose: () => Promise<void> } {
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
    routes: handle.routes,
    runs: handle.runs,
    // 显式收口入口：`close` 事件里的 `handle.close()` 是 fire-and-forget（浏览器端关闭路径不该等），
    // 而**程序化关闭**（CLI 的 SIGINT、测试、宿主）需要 `await` 到资源真收完。
    dispose: handle.close,
  })
}
