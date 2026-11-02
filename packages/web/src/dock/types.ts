/**
 * 右栏 dock 消费的服务端响应形状（**手写投影**，与 `lib/types.ts` 同一纪律：不引第二套契约）。
 *
 * 字段逐字取自服务端：
 * - `/files` → `DirListing`（`packages/server/src/files.ts` 的 `listWorkspace`）；
 * - `/file` → `FilePage`（同文件 `readWorkspaceText`）；
 * - `/refs` → `CandidateList`（`packages/server/src/refs.ts`）；
 * - `/git` → `GitFacts`（`packages/core/src/git/facts.ts`）；
 * - `/git/diff` → `{ path, diff, truncated }`（同文件 `readGitDiff`）。
 *
 * 只有页面真正用到的字段进这里；响应里多出来的字段不照抄（契约以服务端为准）。
 */

/** 一层目录里的一个条目（`/files` 的 `entries[i]`）。 */
export interface DockDirEntry {
  name: string
  type: 'file' | 'directory' | 'other'
  /** 字节数（只对常规文件给出）。 */
  size?: number
}

/** `/files?path=` 的一页（单层、目录在前由页面排）。 */
export interface DockDirListing {
  path?: string
  entries?: DockDirEntry[]
  truncated?: boolean
}

/** `/file?path=&offset=` 的一页文本（`eof` / `bytes` / `version` 旧页面都读过）。 */
export interface DockFilePage {
  path?: string
  text?: string
  lines?: number
  offset?: number
  eof?: boolean
  bytes?: number
  version?: number
}

/** `/refs?query=` 的一条候选（`@` 引用与文件按名搜索共用同一引擎）。 */
export interface DockRefCandidate {
  path?: string
  kind?: 'file' | 'directory'
}

/** `/refs?query=` 的响应。 */
export interface DockRefList {
  candidates?: DockRefCandidate[]
  truncated?: boolean
}

/** `/git` 的变更清单里的一条（porcelain 的 index/worktree 两列分开给）。 */
export interface DockGitFile {
  path?: string
  index?: string
  worktree?: string
  /** rename/copy 的原路径。 */
  orig?: string
}

/** `/git` 的响应（`GitFacts`）。 */
export interface DockGitFacts {
  isRepo?: boolean
  branch?: string
  detached?: boolean
  upstream?: string
  ahead?: number
  behind?: number
  changed?: DockGitFile[]
  truncated?: boolean
  error?: string
}

/** `/git/diff?path=` 的响应。 */
export interface DockGitDiff {
  path?: string
  diff?: string
  truncated?: boolean
}

/** dock 的页类型（旧页 `DOCK_KINDS` 里 task-8 负责的那几种 + 空栏兜底页）。 */
export type DockKind = 'files' | 'preview' | 'git' | 'diff' | 'terminal' | 'guide'

/** 一枚标签：`address` 是资源地址（文件路径），页类型标签为空串。 */
export interface DockTab {
  id: string
  kind: DockKind
  address: string
  title: string
}
