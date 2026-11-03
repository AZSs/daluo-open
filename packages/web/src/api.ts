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

async function 请求<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  const text = await response.text()
  const body: unknown = text === '' ? undefined : (JSON.parse(text) as unknown)
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `HTTP ${String(response.status)}`
    throw new Error(message)
  }
  return body as T
}

const JSON_POST = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** 分组列表（目录 = 工作区，活动工作区排最前；`revision` 可用于轮询跳过重建）。 */
export function fetchSessions(): Promise<SessionsResponse> {
  return 请求<SessionsResponse>('/sessions?grouped=1')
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

// ── 会话页 thread（模块 5：呈现投影 `/thread` + 实时跟随 `/events`） ──

export interface ThreadToolCallData {
  readonly toolCallId: string
  readonly toolName: string
  readonly input: unknown
  readonly output?: unknown
  readonly state: 'running' | 'done' | 'error'
}

export interface ThreadTurnData {
  readonly seq: number
  readonly role: 'user' | 'assistant'
  readonly ts?: string
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: readonly ThreadToolCallData[]
  readonly source?: 'context'
}

export interface ThreadGoalData {
  readonly goalId: string
  readonly objective: string
  readonly status: 'active' | 'completed' | 'blocked'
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
}

/** 会话页一份完整投影（`GET /thread`）。404 = 日志不存在（服务端不伪装成空会话）。 */
export function fetchThread(session: string): Promise<ThreadData> {
  return 请求<ThreadData>(`/thread?session=${encodeURIComponent(session)}`)
}

/** `POST /chat` 的响应：`logFile` 是会话文件名（新建会话时就靠它跳过去）。 */
export interface ChatResult {
  readonly logFile: string
  readonly sessionId?: string
}

/** 发一条用户输入。`logFile` 缺省 = 新建会话（响应里的 `logFile` 即新会话名）。 */
export function sendPrompt(prompt: string, logFile?: string, sessionId?: string): Promise<ChatResult> {
  return 请求<ChatResult>('/chat', JSON_POST({
    prompt,
    ...(logFile === undefined || logFile === '' ? {} : { logFile }),
    ...(sessionId === undefined ? {} : { sessionId }),
  }))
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
