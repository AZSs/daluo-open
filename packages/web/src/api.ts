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
