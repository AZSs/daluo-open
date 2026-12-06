import { JSON_POST, 请求 } from './apiHttp.ts'

/** 会话 API（`daluo serve` 的 `/sessions*` 端点；cookie 同源，见 `packages/server/src/server.ts`）。 */

export interface SessionRow {
  readonly name: string
  readonly title?: string
  readonly createdAtMs: number
  readonly lastActiveMs: number
  readonly archived: boolean
  readonly waiting?: true
  readonly running?: true
  readonly repaired?: true
  /** 标签（`/sessions/labels` 写的自由字典；旧服务端不报 = 没有标签）。 */
  readonly labels?: Readonly<Record<string, string>>
  /** 出生记录（fork 的源文件与切点）；根会话不报。 */
  readonly forkedFrom?: { readonly file: string; readonly seq: number }
}

export interface SessionGroupInfo {
  readonly name: string
  readonly root: string
  readonly active: boolean
  readonly exists: boolean
  readonly sessions: readonly SessionRow[]
  readonly error?: string
}

export interface SessionsResponse {
  readonly groups: readonly SessionGroupInfo[]
  readonly active: string
  readonly revision: string
}

/**
 * 分组列表（目录 = 工作区，活动工作区排最前；`revision` 可用于轮询跳过重建）。
 * `archived: true` 时连归档会话一起取（行上带 `archived: true`），Web 自己分「主列表 / 已归档 N」——
 * 不另要服务端接口，也不靠「先取一次数归档」的第二条真相。
 */
export function fetchSessions(options: { readonly archived?: boolean } = {}): Promise<SessionsResponse> {
  return 请求<SessionsResponse>(`/sessions?grouped=1${options.archived === true ? '&archived=1' : ''}`)
}

export function renameSession(session: string, title: string): Promise<unknown> {
  return 请求('/sessions/rename', JSON_POST({ session, title }))
}

/** 删会话 = **连日志一起删**（不可逆；服务端在跑会 409）。 */
export function deleteSession(session: string): Promise<unknown> {
  return 请求('/sessions/delete', JSON_POST({ session }))
}

/** 置顶：把 `names` 写成手工顺序（第一条在最前）。 */
export function setSessionOrder(names: readonly string[]): Promise<unknown> {
  return 请求('/sessions/order', JSON_POST({ names }))
}

/** 归档 / 取回归档：日志不动，只把「显示不显示在主列表」这个状态位翻过去（可逆）。 */
export function archiveSession(session: string, archived: boolean): Promise<unknown> {
  return 请求('/sessions/archive', JSON_POST({ session, archived }))
}

/** 标签：**整份字典覆盖**（`{}` = 清空）；键和值都是自由字符串，只作关联标识、不进决策链。 */
export function setSessionLabels(session: string, labels: Readonly<Record<string, string>>): Promise<unknown> {
  return 请求('/sessions/labels', JSON_POST({ session, labels }))
}

/** 分叉：`at` = 前缀最后一事件的 seq（必须是服务端认可的自洽边界），新建会话、源日志只读。 */
export interface ForkResult {
  readonly session: string
  readonly forkedFrom: string
  readonly at: number
}

export function forkSession(session: string, at: number): Promise<ForkResult> {
  return 请求<ForkResult>('/sessions/fork', JSON_POST({ session, at }))
}

/** 合法分叉锚点（前缀里每个 tool-call 都有 result 的 seq，升序）。 */
export function fetchForkAnchors(session: string): Promise<{ readonly anchors: readonly number[] }> {
  return 请求<{ readonly anchors: readonly number[] }>(`/sessions/anchors?session=${encodeURIComponent(session)}`)
}

/** 工作区目录（`GET /files`，`packages/server/src/files.ts`）。 */
export interface DirEntry {
  readonly name: string
  readonly type: 'file' | 'directory' | 'other'
  readonly size?: number
}

export interface DirListing {
  readonly path: string
  readonly entries: readonly DirEntry[]
  readonly truncated: boolean
}

export function listDir(path: string): Promise<DirListing> {
  return 请求<DirListing>(`/files?path=${encodeURIComponent(path)}`)
}

/** 文件一页（`GET /file?path=&offset=&limit=`）：文本按行切好给，`eof` 说还有没有下一段。 */
export interface FilePageData {
  readonly path: string
  readonly text: string
  readonly lines: number
  readonly offset: number
  readonly eof: boolean
  readonly bytes?: number
  /** 磁盘版本（服务端 stat 出来的）；undefined = 没报（旧服务端）。 */
  readonly version?: number
}

export function fetchFileText(path: string, options: { offset?: number; limit?: number } = {}): Promise<FilePageData> {
  const offset = options.offset ?? 1
  const limit = options.limit ?? 400
  return 请求<FilePageData>(`/file?path=${encodeURIComponent(path)}&offset=${String(offset)}&limit=${String(limit)}`)
}

/** 文件版本/大小（`GET /file-version`）：用来判断「磁盘上被别的进程改了」。 */
export function fetchFileVersion(path: string): Promise<{ readonly version: number; readonly size: number }> {
  return 请求(`/file-version?path=${encodeURIComponent(path)}`)
}

/**
 * 在系统里打开/选中工作区里的东西（`POST /open-external`）。
 * `path` 是**工作区相对**路径（服务端自己解析成绝对路径并挡越界）；`reveal` 只在 Finder 语义下有意义。
 */
export function openExternal(body: {
  readonly target: 'finder' | 'app'
  readonly app?: string
  readonly path?: string
  readonly reveal?: boolean
}): Promise<{ readonly ok: true }> {
  return 请求('/open-external', JSON_POST(body))
}

export interface GitChangedFile {
  readonly path: string
  readonly index: string
  readonly worktree: string
  readonly orig?: string
}

export interface GitFacts {
  readonly isRepo: boolean
  readonly root?: string
  readonly branch?: string
  readonly detached?: boolean
  readonly upstream?: string
  readonly ahead?: number
  readonly behind?: number
  readonly changed: readonly GitChangedFile[]
  readonly truncated?: boolean
  readonly error?: string
}

export function fetchGitFacts(): Promise<GitFacts> {
  return 请求<GitFacts>('/git')
}

export function fetchGitDiff(path: string): Promise<{ readonly path: string; readonly diff: string; readonly truncated: boolean }> {
  return 请求(`/git/diff?path=${encodeURIComponent(path)}`)
}

export type TerminalStatus = { readonly kind: 'running' } | { readonly kind: 'exited'; readonly exitCode: number | null; readonly signal: string | null }

export interface TerminalInfo {
  readonly id: string
  readonly status: TerminalStatus
  readonly pid?: number
}

export interface TerminalOpened {
  readonly id: string
  readonly motd: string
  readonly status: TerminalStatus
  readonly pid: number | null
  readonly pty: boolean
}

export interface TerminalRead {
  readonly text: string
  readonly totalLines: number
  readonly lineBegin: number
  readonly lineEnd: number
  readonly truncated: boolean
}

export function fetchTerminals(): Promise<{ terminals: readonly TerminalInfo[] }> {
  return 请求('/terminals')
}

export function openTerminal(): Promise<TerminalOpened> {
  return 请求<TerminalOpened>('/terminal', JSON_POST({}))
}

export function sendTerminal(id: string, text: string): Promise<unknown> {
  return 请求('/terminal/send', JSON_POST({ id, text }))
}

export function readTerminal(id: string, count = 400): Promise<TerminalRead> {
  return 请求<TerminalRead>(`/terminal/read?id=${encodeURIComponent(id)}&count=${String(count)}`)
}

export function closeTerminal(id: string): Promise<unknown> {
  return 请求('/terminal/close', JSON_POST({ id }))
}

/** 键盘字节转发（xterm.js 的 onData）：`raw: true` = 一个字节都不加/不改。 */
export function sendTerminalRaw(id: string, data: string): Promise<unknown> {
  return 请求('/terminal/send', JSON_POST({ id, text: data, raw: true }))
}

/** 面板尺寸协商（xterm fit 之后报行列，TUI 据此重排）。 */
export function resizeTerminal(id: string, cols: number, rows: number): Promise<unknown> {
  return 请求('/terminal/resize', JSON_POST({ id, cols, rows }))
}

/** 终端事件流（`/terminal/events`）：`raw` 给 xterm.js 字节流，缺省给净化后的行式文本。 */
export function terminalEventsUrl(id: string, raw: boolean): string {
  return `/terminal/events?id=${encodeURIComponent(id)}${raw ? '&raw=1' : ''}`
}

/** 一条终端事件（服务端 SSE 的 `data:` 层）。 */
export type TerminalEvent =
  | { readonly kind: 'snapshot'; readonly text: string; readonly status: TerminalStatus }
  | { readonly kind: 'chunk'; readonly text: string; readonly prompt?: boolean }
  | { readonly kind: 'status'; readonly status: TerminalStatus }

// ── 会话页 thread（模块 5：呈现投影 `/thread` + 实时跟随 `/events`） ──

export interface ThreadToolCallData {
  readonly toolCallId: string
  readonly toolName: string
  readonly input: unknown
  readonly output?: unknown
  /** 结构化载荷（`X-01`）：给渲染层，不是给模型读的（`spec/tool-result-data.md`）。 */
  readonly data?: unknown
  /** 服务端按 `data` 算好的一行结论（`exit 0 · 12 行输出` 之类）；形状不认识时没有。 */
  readonly 摘要?: string
  readonly state: 'running' | 'done' | 'error'
}

/** 会话里一条用户附图（`message/user.images` 的呈现形态；`path` 是**工作区相对路径**，页面用它取 `/file/raw`）。 */
export interface ThreadImageData {
  readonly path: string
  readonly mediaType: string
  readonly bytes: number
  readonly width?: number
  readonly height?: number
}

export interface ThreadTurnData {
  readonly seq: number
  readonly role: 'user' | 'assistant'
  readonly ts?: string
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: readonly ThreadToolCallData[]
  readonly source?: 'context'
  /** 这条用户消息附的图（模块 17）；`source==='context'` 的注入块没有图。 */
  readonly images?: readonly ThreadImageData[]
}

export interface ThreadGoalData {
  readonly goalId: string
  readonly objective: string
  /** `paused` = 用户挂起（2026-11-05 裁定）：可见但 completion-guard 不再逼表态。 */
  readonly status: 'active' | 'paused' | 'completed' | 'blocked'
  readonly criteria?: string
}


export interface ThreadTodoData {
  readonly id: string
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
}

export interface ThreadInboxData {
  readonly id: string
  readonly content: string
  readonly placement: 'queued' | 'steering'
}

export interface AskOptionData {
  readonly label: string
  readonly description?: string
}

export interface AskPermissionOptionData {
  readonly optionId: 'allow-once' | 'allow-session' | 'allow-persist' | 'modify' | 'deny'
  readonly label: string
  readonly description?: string
  readonly effect: { readonly kind: string; readonly rule?: unknown }
}

/** 待应答的审批 / 提问（`ask/requested` 投影；字段原样来自事件）。 */
export interface AskData {
  readonly id: string
  readonly kind: 'permission' | 'question'
  readonly question: string
  readonly options?: readonly AskOptionData[]
  readonly permissionOptions?: readonly AskPermissionOptionData[]
  readonly allowModify?: boolean
  readonly input?: unknown
  readonly multiSelect?: boolean
  readonly riskLevel?: 'low' | 'medium' | 'high' | 'critical'
  readonly origin?: { readonly kind: string; readonly agentId: string; readonly agentType?: string }
  readonly toolName?: string
  readonly expiresAt?: string
}

export interface ThreadData {
  /** 会话内权限档（`policy/profile`）；undefined = 跟随缺省档。 */
  readonly profile?: 'read-only' | 'workspace' | 'danger-full'
  readonly session: string
  readonly turns: readonly ThreadTurnData[]
  readonly goal?: ThreadGoalData
  readonly planMode: boolean
  readonly todos: readonly ThreadTodoData[]
  readonly inbox: { readonly pending: readonly ThreadInboxData[] }
  readonly asks: { readonly pending: readonly AskData[] }
  readonly sessionId?: string
  readonly title?: string
  readonly model?: string
  readonly total: number
  /**
   * **终止态**（`run/aborted`，`D-24` 选 A）：应用退出时服务端补的终止记录；只在它是日志
   * 最后一条时由服务端交付（之后又落了消息 = 这一轮继续了，不再是当前态）。
   */
  readonly aborted?: { readonly seq: number; readonly ts: string; readonly reason: 'app-exit' }
}

/** 会话页一份完整投影（`GET /thread`）。404 = 日志不存在（服务端不伪装成空会话）。 */
export function fetchThread(session: string): Promise<ThreadData> {
  return 请求<ThreadData>(`/thread?session=${encodeURIComponent(session)}`)
}

/** 回合文件改动卡的一份文件行（服务端 `GET /turn-changes` 的真 diff；服务端算，页面不重算）。 */
export interface TurnChangeFileData {
  readonly path: string
  readonly added: number
  readonly removed: number
  readonly status: 'A' | 'M' | 'D'
  readonly binary?: boolean
}

export interface TurnChangeTurnData {
  /** 与 thread 投影对齐：发起这一轮的用户消息 seq（0 = 会话开头没有用户消息的那一轮）。 */
  readonly key: number
  readonly files: readonly TurnChangeFileData[]
  readonly added: number
  readonly removed: number
  /** 被拒绝/失败的写文件调用数（不并进 +/−，卡上单独一行如实标出）。 */
  readonly denied: number
  /** 允不允许撤销（只允许最后一轮）。 */
  readonly undoable: boolean
}

export interface TurnChangesData {
  readonly ok: boolean
  readonly turns: readonly TurnChangeTurnData[]
  readonly lastKey: number
  readonly checkpointCount: number
  readonly reason?: string
}

/**
 * 提交**本轮**改动（`POST /git/commit`）：只提交显式列出的路径（服务端再过路径门）、
 * 信息由用户填、**不 push**；有会话在跑时服务端 409。
 */
export function commitTurnChanges(paths: readonly string[], message: string): Promise<{ readonly commit: string }> {
  return 请求('/git/commit', JSON_POST({ paths, message }))
}

/** 每一轮改了哪些文件（真快照 diff）；`ok:false` = 快照不可用，页面不显示卡（不编 0）。 */
export function fetchTurnChanges(session: string): Promise<TurnChangesData> {
  return 请求<TurnChangesData>(`/turn-changes?session=${encodeURIComponent(session)}`)
}

/** 撤销最后一轮的文件改动（服务端 409：不是最后一轮 / 会话还在跑 / 没有可撤的改动）。 */
export function undoTurnChanges(session: string, key: number): Promise<{ ok: boolean; restored?: readonly string[]; removed?: readonly string[] }> {
  return 请求('/turn-undo', JSON_POST({ session, key }))
}

/**
 * 这个会话此刻的运行快照（`GET /running?session=`，服务端 run 注册表 + 每调用登记的口径）。
 *
 * `toolCallIds` / `seq`（`D-29` 修正）：页面按 `toolCallId` **逐条**判「进行中 / 中断」，
 * 不再用会话级布尔顶替（旧悬挂调用会被新的一轮复活）。字段可选 ⇒ 兼容还没有它们的老服务端：
 * 缺省按空集合 + 无水位处理（只认集合，不乐观放行）。
 */
export interface RunningState {
  readonly running: boolean
  /** 此刻在跑的 `toolCallId` 集合。 */
  readonly toolCallIds?: readonly string[]
  /** 这份集合对应的日志 seq 水位（缺省 = 服务端没给）。 */
  readonly seq?: number
  /**
   * 运行阶段（`D-24` 第十五刀）：`post` = 主循环已结束、只剩记忆提取/上下文上报。
   * 缺省 = 服务端没给（老服务端）⇒ 页面退回「正文已落」启发式。
   */
  readonly phase?: 'model' | 'tools' | 'post'
}

/** 这个会话此刻是否真在跑（服务端 run 注册表的口径）+ 在跑调用集合。 */
export function fetchRunning(session: string): Promise<RunningState> {
  return 请求<RunningState>(`/running?session=${encodeURIComponent(session)}`)
}

/** 停掉该会话正在跑的回合（`POST /interrupt {session}`）。 */
export function interruptSession(session: string): Promise<unknown> {
  return 请求('/interrupt', JSON_POST({ session }))
}


/** 应答一条审批/提问（`POST /answer`；409 = 来晚了/已被应答——过期证据在响应里）。 */
export interface AnswerBody {
  readonly id: string
  readonly allow?: boolean
  readonly optionId?: string
  readonly modifiedInput?: unknown
  readonly answer?: string
  readonly selected?: readonly string[]
}

export function answerAsk(session: string, body: AnswerBody): Promise<unknown> {
  return 请求('/answer', JSON_POST({ session, ...body }))
}

/* ── 设置 / 提供方 / 模型（模块 7） ───────────────────────── */

export interface SettingsValues {
  readonly theme: string
  readonly fontSize: number
  readonly scale: string
  readonly sendWhileBusy: string
  readonly processDisplay: string
  readonly goalMode: string
  readonly modelDefault: string | null
}

export interface SettingsData {
  readonly file: string
  /** 启动环境那一档（缺省权限档）；null = 没显式声明。 */
  readonly profile: 'read-only' | 'workspace' | 'danger-full' | null
  readonly values: SettingsValues
}

export function fetchSettings(): Promise<SettingsData> {
  return 请求<SettingsData>('/settings')
}

export function saveSettings(patch: Partial<Pick<SettingsValues, 'theme' | 'fontSize' | 'scale' | 'sendWhileBusy' | 'processDisplay' | 'goalMode'>>): Promise<SettingsData> {
  return 请求<SettingsData>('/settings', JSON_POST(patch))
}

/** 模型条目能声明的输入类型（`spec/web-ui.md` 决策 92；与 core 的 `ModelInputType` 同值域）。 */
export type ModelInputType = 'text' | 'image'

export interface ProviderModelData {
  readonly name: string
  readonly contextWindowTokens?: string | number
  readonly enabled?: boolean
  /** 旧位（2026-12-06 前）：`true/false` = 这个模型能不能看图；新写入走 `inputTypes`。 */
  readonly vision?: boolean
  /** 输入类型声明（`text`/`image`，至少一种）；缺省 = 继承提供方。 */
  readonly inputTypes?: readonly ModelInputType[]
  /** token 密度（面板不编辑，但**必须原样回传**——整表替换，少回就丢）。 */
  readonly charsPerToken?: string
}

export interface ProviderData {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
  readonly model?: string
  readonly contextWindowTokens?: string | number
  readonly models: readonly ProviderModelData[]
  readonly enabled: boolean
  /** 提供方级视觉兜底（模型行没显式声明时随它）；缺省不声明 = 不发图。 */
  readonly vision?: boolean
  readonly apiKeySet: boolean
  readonly apiKeyHint: string
}

export interface ProvidersData {
  readonly providers: readonly ProviderData[]
  readonly activeProviderId: string
  readonly configFile: string
  readonly runningBaseUrl: string
  readonly runningModel: string
  readonly envOverride: readonly string[]
  readonly userConfigEmpty: boolean
}

export function fetchProviders(): Promise<ProvidersData> {
  return 请求<ProvidersData>('/provider')
}

export interface ProviderPatch {
  readonly op: 'add' | 'update' | 'remove' | 'activate'
  readonly id?: string
  readonly name?: string
  readonly baseUrl?: string
  readonly apiKey?: string
  readonly clearApiKey?: boolean
  readonly model?: string
  readonly contextWindowTokens?: string
  readonly models?: readonly ProviderModelData[]
  readonly enabled?: boolean
}

export function providerOp(patch: ProviderPatch): Promise<ProvidersData> {
  return 请求<ProvidersData>('/provider', JSON_POST(patch))
}

export interface ProviderTestResult {
  readonly ok: boolean
  readonly ms: number
  readonly baseUrl: string
  /** 拉到的模型清单（`probeProvider` 的 `models`；取不到时为空数组）。 */
  readonly models?: readonly string[]
  readonly modelsOk?: boolean
  readonly completionOk?: boolean
  /** 实际探的型号（补全那一步打的是它；没有型号时缺省、补全跳过）。 */
  readonly probedModel?: string
  /** 首字延迟（ms）。 */
  readonly latencyMs?: number
  /** 逐条人话（列模型/补全哪一步失败）。 */
  readonly errors?: readonly string[]
  readonly error?: string
}

export function testProvider(body: { readonly id?: string; readonly baseUrl?: string; readonly apiKey?: string }): Promise<ProviderTestResult> {
  return 请求<ProviderTestResult>('/provider/test', JSON_POST(body))
}

export interface ModelGroupData {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
  readonly active: boolean
  readonly models: readonly ProviderModelData[]
  readonly failure?: string
}

export interface ModelsData {
  readonly current: string
  readonly currentSource: string
  /** 当前模型声明了图片输入没有（模型级 > 提供方级；未声明 = false）——发送图片前的提示用它。 */
  readonly currentVision: boolean
  readonly default: string
  readonly models: readonly string[]
  readonly groups: readonly ModelGroupData[]
  readonly declared: readonly ProviderModelData[]
}

export function fetchModels(session?: string): Promise<ModelsData> {
  const query = session === undefined ? '' : `?session=${encodeURIComponent(session)}`
  return 请求<ModelsData>(`/models${query}`)
}

/** 切模型：带 session = 只改这个会话；不带 = 改新会话默认（服务端写 `SETTING_MODEL_DEFAULT`）。 */
export function setModel(model: string, session?: string): Promise<unknown> {
  return 请求('/session-model', JSON_POST(session === undefined ? { model } : { session, model }))
}

export function setSessionProfile(session: string, profile: 'read-only' | 'workspace' | 'danger-full'): Promise<unknown> {
  return 请求('/session-profile', JSON_POST({ session, profile }))
}

/** 轨迹投影（`GET /trajectory?session=` → `buildTrajectory`，见 `spec/trajectory.md`）。 */
export type TrajectoryKind =
  | 'user' | 'assistant-text' | 'tool-call' | 'compaction' | 'ask' | 'inbox' | 'feedback'
  | 'goal' | 'todo' | 'subagent' | 'workflow' | 'team' | 'system' | 'context' | 'event'

/** 一次请求的 token 账，原样取自日志（不重算）。 */
export interface TrajectoryUsageData {
  readonly promptTokens: number
  readonly completionTokens: number
  readonly cachedTokens?: number
  readonly reasoningTokens?: number
}

export interface TrajectoryCellData {
  readonly kind: TrajectoryKind
  readonly fromSeq: number
  readonly toSeq: number
  readonly ref?: string
  readonly label?: string
  readonly ts?: string
  readonly durationMs?: number
}

export interface TrajectoryStepData {
  readonly fromSeq: number
  readonly toSeq: number
  readonly cells: readonly TrajectoryCellData[]
  readonly usage?: TrajectoryUsageData
  readonly model?: string
  readonly durationMs?: number
}

export interface TrajectoryTurnData {
  readonly fromSeq: number
  readonly toSeq: number
  readonly cells: readonly TrajectoryCellData[]
  readonly steps: readonly TrajectoryStepData[]
}

export interface TrajectoryData {
  readonly preamble: readonly TrajectoryCellData[]
  readonly turns: readonly TrajectoryTurnData[]
}

export function fetchTrajectory(session: string): Promise<TrajectoryData> {
  return 请求<TrajectoryData>(`/trajectory?session=${encodeURIComponent(session)}`)
}

/** 原始事件分页（`GET /page?session=&from=&limit=`）：检查器按 seq 回查正文用。 */
export interface PageData {
  readonly session: string
  readonly events: readonly unknown[]
  readonly firstSeq: number | null
  readonly lastSeq: number | null
  readonly total: number
  readonly prevFrom: number | null
  readonly nextFrom: number | null
}

export function fetchPage(session: string, from: number, limit: number): Promise<PageData> {
  return 请求<PageData>(`/page?session=${encodeURIComponent(session)}&from=${String(from)}&limit=${String(limit)}`)
}

/* ── 插件页（模块 11） ─────────────────────────────────────── */

export type PluginCardKindData = 'registry' | 'builtin' | 'user'
export type PluginCardStateData = 'active' | 'failed' | 'pending' | 'disabled'

export interface PluginContributionData {
  readonly type: string
  readonly value: string
  readonly note?: string
}

/** 一张插件卡（服务端把「当前这次装配」翻成的可渲染行）。 */
export interface PluginCardData {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly kind: PluginCardKindData
  readonly locked: boolean
  readonly state: PluginCardStateData
  readonly source: string
  readonly order: number
  readonly detail?: string
  readonly log: string
  readonly pageUrl?: string
  readonly contributions: readonly PluginContributionData[]
}

export interface PluginsData {
  readonly ok: boolean
  readonly error?: string
  readonly rows?: readonly { readonly id: string; readonly source: string; readonly state: PluginCardStateData; readonly detail?: string }[]
  readonly sources?: readonly string[]
  readonly disabled?: readonly string[]
  readonly counts?: { readonly active: number; readonly failed: number; readonly pending: number; readonly disabled: number }
  readonly builtin?: readonly PluginCardData[]
  readonly user?: readonly PluginCardData[]
}

/** 当前装配的插件清单（与 agent 吃到的是同一份；`ok:false` 时 `error/rows` 是 loader 原话）。 */
export function fetchPlugins(): Promise<PluginsData> {
  return 请求<PluginsData>('/plugins')
}

/** 启停一个**用户插件**（内置 / 注册表会被服务端 403）。立即生效 = 下一条消息重新装配。 */
export function togglePlugin(id: string, enabled: boolean): Promise<{
  readonly ok: boolean
  readonly id: string
  readonly enabled: boolean
  readonly applied: string
  readonly disabled: readonly string[]
}> {
  return 请求('/plugins/toggle', JSON_POST({ id, enabled }))
}

// ── 模块 13：智能体团队 + 子智能体 + 后台任务（`/team`、`/subagents`、`/tasks`） ──

/** 统一执行态（`agent/task-status.ts` 的四个字面量；服务端把文案也给了，页面不重写）。 */
export type TaskStatusData = 'running' | 'completed' | 'failed' | 'cancelled'

/** 成员编制态（spec 决策 11：`status` 是派生量，`phase` 是落盘事实）。 */
export interface TeamMemberData {
  readonly name: string
  readonly id: string
  readonly description: string
  readonly context: 'fresh' | 'fork'
  readonly kind: 'temp' | 'seat'
  readonly phase: 'provisioning' | 'active' | 'failed' | 'released'
  readonly status: 'running' | 'idle' | 'provisioning' | 'failed' | 'released'
  readonly unread: number
  readonly error?: string
}

export interface TeamTaskData {
  readonly id: string
  readonly subject: string
  readonly description: string
  readonly status: 'pending' | 'in_progress' | 'completed'
  readonly ownerName?: string
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
  readonly obligations: readonly string[]
  readonly revision: number
  /** 读时派生：blockedBy 全 completed（spec 决策 18）。 */
  readonly ready: boolean
}

export interface TeamWarningData {
  readonly taskId: string
  readonly otherTaskId: string
  readonly a: string
  readonly b: string
}

export interface TeamPanelData {
  readonly session: string
  readonly teamId: string
  readonly running: boolean
  readonly members: readonly TeamMemberData[]
  readonly tasks: { readonly tasks: readonly TeamTaskData[]; readonly total: number; readonly hasMore: boolean }
  /** 不受筛选影响的总数（chip 上印「待认领 5」用）。 */
  readonly counts: { readonly pending: number; readonly in_progress: number; readonly completed: number }
  readonly warnings: readonly TeamWarningData[]
  readonly failures: readonly string[]
}

/** 任务板筛选（`/team` 的查询串；筛选规则在服务端一处算）。 */
export interface TeamTaskFilter {
  readonly status?: 'pending' | 'in_progress' | 'completed'
  readonly ready?: boolean
}

/** 团队读面（真相 = fold 的 team 投影；`running` = 本进程此刻在跑）。 */
export function fetchTeam(session: string, filter: TeamTaskFilter = {}): Promise<TeamPanelData> {
  const params = new URLSearchParams({ session })
  if (filter.status !== undefined) params.set('status', filter.status)
  if (filter.ready !== undefined) params.set('ready', filter.ready ? '1' : '0')
  return 请求<TeamPanelData>(`/team?${params.toString()}`)
}

/** 认领一张就绪任务（本模块**唯一**写操作；CAS 带 revision——过期 → 409 `stale`）。 */
/** 切换活动工作区根（`POST /workspace {path}`）：服务端登记 + 写 active root + 切根；成功后页面重载。 */
export interface WorkspaceSwitchData {
  readonly root: string
  readonly name: string
  readonly workspaceId: string
  readonly registered: boolean
}

export function switchWorkspace(path: string): Promise<WorkspaceSwitchData> {
  return 请求<WorkspaceSwitchData>('/workspace', JSON_POST({ path }))
}

export function claimTeamTask(session: string, taskId: string, expectedRevision: number): Promise<{ readonly ok: true; readonly task: TeamTaskData }> {
  return 请求('/team/claim', JSON_POST({ session, taskId, expectedRevision }))
}

export interface SubagentData {
  readonly agentId: string
  /** 屏上标题（派活那句话/角色名）；缺省时页面回落 agentId。 */
  readonly label?: string
  readonly taskStatus: TaskStatusData
  readonly statusText: string
  readonly startedAt: string
  readonly finishedAt?: string
  /** 已运行/总耗时（ms；服务端按 startedAt/finishedAt 算，页面只格式化）。 */
  readonly elapsedMs: number
  /** 最终产出（终态有；有界尾巴）。 */
  readonly replyTail?: string
}

/** 进程内子智能体清单（重启即空，与 `task_list task=subagent` 一致）。 */
export function fetchSubagents(): Promise<{ readonly agents: readonly SubagentData[] }> {
  return 请求('/subagents')
}

/** 停掉一只运行中的子智能体（幂等：终态/未知 → 404 或 `{stopped:false}`）。 */
export function stopSubagent(agentId: string): Promise<{ readonly stopped: boolean }> {
  return 请求('/subagents/stop', JSON_POST({ agentId }))
}

export interface BackgroundTaskData {
  readonly taskId: string
  readonly command: string
  readonly taskStatus: TaskStatusData
  readonly statusText: string
  readonly startedAt: string
  readonly outputTail: string
  readonly outputBytes: number
  readonly exitCode?: number
  readonly exitLabel?: string
  readonly truncated?: true
}

/** 后台任务（bash）清单：进程内运行态（原则①豁免）。 */
export function fetchBackgroundTasks(): Promise<{ readonly tasks: readonly BackgroundTaskData[] }> {
  return 请求('/tasks')
}

export function stopBackgroundTask(taskId: string): Promise<{ readonly stopped: boolean }> {
  return 请求('/task-stop', JSON_POST({ taskId }))
}

/** 清空**已结束**的后台任务（运行中的不动）；返回真删掉的条数。 */
export function clearFinishedTasks(): Promise<{ readonly cleared: number }> {
  return 请求('/tasks/clear', JSON_POST({}))
}

/** 读位（`D-17`）：这条会话上次读到哪儿。`null` = 没记过。 */
export interface ReadPositionData {
  readonly seq: number
  readonly visible: number
  readonly at: string
}

export function fetchReadPosition(session: string): Promise<{ readonly position: ReadPositionData | null }> {
  return 请求(`/read-position?session=${encodeURIComponent(session)}`)
}

export function saveReadPosition(session: string, seq: number, visible: number): Promise<{ readonly ok: boolean }> {
  return 请求('/read-position', JSON_POST({ session, seq, visible }))
}

/** 定时提醒（`D-16`）：到点**只提醒、不自动跑**。 */
export interface ReminderData {
  readonly id: string
  readonly at: string
  readonly text: string
  readonly session?: string
  readonly firedAt?: string
}

export function fetchReminders(): Promise<{ readonly reminders: readonly ReminderData[]; readonly due: readonly ReminderData[] }> {
  return 请求('/reminders')
}

export function ackReminder(id: string): Promise<unknown> {
  return 请求('/reminders/ack', JSON_POST({ id }))
}
