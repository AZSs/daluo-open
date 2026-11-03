/**
 * 页面消费的服务端数据形状（`spec/web-frontend.md` 决策 3：**不引第二套契约**）。
 *
 * 这些类型是 `packages/server/src/server.ts` 里既有响应的**手写投影**，不是新契约：
 * 字段名逐字取自服务端（`sessionSummaries` 的 `SessionSummary`、`GET /settings` 的 values、
 * `GET /sessions?grouped=1` 的 groups）。改服务端响应必须同步改这里——判据在
 * `packages/web/test/api-contract.test.ts`（拿真 server 响应逐字段对）。
 */

/** 一条会话（`sessionSummaries()` 的 `SessionSummary`，running 是每次请求的运行态）。 */
export interface SessionRow {
  name: string
  title?: string
  createdAtMs: number
  lastActiveMs: number
  archived?: boolean
  labels?: Record<string, string>
  /** 有在等你拍板的提问（服务端按 `requested − answered` 判）。 */
  waiting?: boolean
  repaired?: boolean
  running?: boolean
}

/** 一个工作区分组（`GET /sessions?grouped=1` 的 groups[i]）。 */
export interface SessionGroup {
  name: string
  root: string
  active?: boolean
  exists?: boolean
  error?: string
  sessions: SessionRow[]
}

export interface SessionsPayload {
  groups?: SessionGroup[]
  /** 服务端说「与上次同一份」——客户端跳过重建。 */
  unchanged?: boolean
  revision?: string
  active?: string
  error?: string
}

/** 一条会话事件（BaseEvent 的最小公共面；具体 type 的字段由消费点就地收窄）。 */
export interface Ev {
  type: string
  seq: number
  ts: string
  [k: string]: unknown
}

/** 界面偏好（`GET/POST /settings` 的 values；白名单见 spec/web-ui.md）。 */
export interface Prefs {
  theme: 'system' | 'light' | 'dark'
  /** 界面字号（整数 px，服务端夹在 12–18）。 */
  fontSize: number
  scale: 'auto' | number
  sendWhileBusy: 'queued' | 'steering'
  processDisplay: 'fold' | 'expand'
  goalMode: boolean
}

export interface SettingsPayload {
  file?: string
  profile?: string | null
  values?: Partial<Prefs>
}

/** `GET /running?session=` */
export interface RunningPayload {
  running?: boolean
}

/** 待发项（`GET /queue?session=`）：只映页面要画的字段。 */
/** 待发队列的一条（= 服务端 `InboxItem`，`core/session/fold.ts` 的投影形状；字段名别自己另起）。 */
export interface QueueItem {
  id: string
  content: string
  placement: 'queued' | 'steering'
}

/** `/commands` 的一条候选（宿主斜杠命令）。 */
export interface CommandInfo {
  name: string
  description?: string
}

/** `GET /models` 的分组（提供方 → 模型清单）。 */
export interface ModelGroup {
  id: string
  name: string
  baseUrl: string
  active: boolean
  models: { name: string; contextWindowTokens: string }[]
  declaredCount: number
  probedCount: number
  failure?: string
}

/** `GET /provider` 的响应（当前生效提供方 / 启动档）。 */
export interface ProviderPayload {
  provider?: { id?: string; name?: string; baseUrl?: string; model?: string } | null
  profile?: string | null
  error?: string
}

/** assistant 消息里的内容分片（`ContentPartSchema`）。 */
export type AssistantPart =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | { type: 'reasoning'; text: string }

/**
 * 审批/提问条（`ask/requested` 事件；选项表由请求方给，页面只负责原样回传）。
 *
 * 两档的字段形状**不同**（`spec/ask-channel.md` 决策 1 + `spec/permission-response.md`）：
 * - `question`：`options` 是候选（label/description），回答走 `answer` + `selected`；
 * - `permission`：`permissionOptions` 是**带效果的按钮**（optionId/effect），回答走 `optionId`。
 */
export interface AskCandidate {
  label: string
  description?: string
}

/** 权限确认的一枚按钮（`ask/requested.permissionOptions`，`optionId` 原样回传）。 */
export interface AskPermissionOption {
  optionId: string
  label: string
  description?: string
  effect?: unknown
}

/** 请求来源（`ask/requested.origin`：子代理 / 工作流节点 / 团队成员发起的确认）。 */
export interface AskOrigin {
  kind: 'subagent' | 'workflow-node' | 'teammate'
  agentId: string
  description?: string
}

export type AskRiskLevel = 'low' | 'medium' | 'high' | 'critical'

export interface PendingAsk {
  id: string
  kind: 'permission' | 'question'
  question: string
  /** kind=question 的候选（label 原样回传成 selected / answer）。 */
  options: AskCandidate[]
  /** kind=permission 的按钮表（为空 ⇒ 回落到允许/拒绝两枚固定按钮）。 */
  permissionOptions: AskPermissionOption[]
  input: unknown
  multiSelect: boolean
  allowModify: boolean
  toolName?: string
  riskLevel?: AskRiskLevel
  origin?: AskOrigin
  expiresAt?: string
}

/** 插件贡献的设置行（`GET /plugin-ui` 的行：数据由插件给、行为在宿主侧；页面只画，不跑插件代码）。 */
export interface PluginUiRow {
  id: string
  label: string
  kind: 'toggle' | 'select' | 'text'
  value?: unknown
  options?: { value: string; label: string }[]
  note?: string
}

/** `GET /refs?query=` 一条命中（@ 引用与文件搜索共用）。 */
/** `GET /refs` 的一条候选（服务端 `refs.ts` 的 `Candidate`：kind 只有 file/directory 两档）。 */
export interface RefHit {
  path: string
  kind: 'file' | 'directory'
}

/** `POST /upload?name=` 的回执。 */
export interface UploadReceipt {
  path: string
  bytes: number
  textLike?: boolean
  note?: string
}

/** `GET /grants?session=` 一条授权账本记录。 */
export interface GrantRow {
  toolName: string
  description?: string
  allowed: boolean
}
