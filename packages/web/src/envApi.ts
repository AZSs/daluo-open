/** 环境条（输入卡下方 `本地 / 工作目录 / 分支`）的数据面：工作区切换 + git 分支（`spec/web-git.md`）。 */
import { JSON_POST, 请求 } from './apiHttp.ts'

export interface WorkspaceInfo {
  readonly root: string
  readonly name: string
  readonly roots: readonly string[]
  readonly lastActive: string | null
  readonly registered: boolean
}

export interface WorkspaceEntry {
  readonly workspaceId: string
  readonly name: string
  readonly root: string
  readonly active: boolean
  readonly exists: boolean
}

export interface WorkspacesInfo {
  readonly active: string
  readonly workspaces: readonly WorkspaceEntry[]
}

export interface GitBranchEntry {
  readonly name: string
  readonly current: boolean
}

export interface GitBranchesInfo {
  readonly isRepo: boolean
  readonly branches: readonly GitBranchEntry[]
  readonly error?: string
}

export function fetchWorkspaceInfo(): Promise<WorkspaceInfo> {
  return 请求('/workspace')
}

export function fetchWorkspaces(): Promise<WorkspacesInfo> {
  return 请求('/workspaces')
}

/** 切根（按路径；服务端会先登记再切，有会话在跑时 409）。 */
export function switchWorkspace(path: string): Promise<unknown> {
  return 请求('/workspace', JSON_POST({ path }))
}

/** 注销一条工作区登记（目录不在的死条目用；当前根会被服务端 409 拒）。 */
export function unregisterWorkspace(workspaceId: string): Promise<unknown> {
  return 请求('/workspaces/unregister', JSON_POST({ workspaceId }))
}

export function fetchGitBranches(): Promise<GitBranchesInfo> {
  return 请求('/git/branches')
}

/** 切分支（只认本地分支；有会话在跑时 409）。 */
export function checkoutBranch(name: string): Promise<unknown> {
  return 请求('/git/branch', JSON_POST({ name }))
}
