/**
 * 变更面板 / 改动页的**呈现侧纯逻辑**：
 *
 * - 变更行的语义档与 diff 行角色来自 `core/git.ts`（`gitRowState` / `diffLineRole`，与旧页同一份），
 *   这里只补「档位 → 中文标签 / 行标题」与「分支 / 上游 / ahead-behind」的拼法；
 * - unified diff 的正文不重排（旧页逐行一个 `.dline` + `data-role`），只做「行 → 角色」与
 *   「加/减行计数」；
 * - 空 diff、非仓库、干净、截断、服务端读不全各有自己的说明文案（旧页逐字）。
 */
import { diffLineRole, gitRowState } from '../core/git.ts'
import type { DockGitFacts, DockGitFile } from './types.ts'

type GitRowState = 'added' | 'removed' | 'conflict' | 'changed'
type DiffLineRole = 'add' | 'del' | 'hunk' | 'meta' | 'context'

const rowStateOf = gitRowState as (file: { index?: string; worktree?: string }) => GitRowState
const lineRoleOf = diffLineRole as (line: string) => DiffLineRole

/** 语义档 → 行首那一个字的标签（旧页 `.gstat`）。 */
export const GIT_STATUS_LABELS: Record<GitRowState, string> = {
  added: '新增',
  removed: '删除',
  conflict: '冲突',
  changed: '已改',
}

export function gitStateOf(file: DockGitFile): GitRowState {
  return rowStateOf({
    ...(file.index === undefined ? {} : { index: file.index }),
    ...(file.worktree === undefined ? {} : { worktree: file.worktree }),
  })
}

export function gitStatusLabel(state: GitRowState): string {
  return GIT_STATUS_LABELS[state]
}

/** 分支行（旧页：detached 标出来，别让调用方猜 `HEAD` 是什么意思）。 */
export function gitBranchText(facts: DockGitFacts): string {
  if (facts.isRepo !== true) return '不是 git 仓库'
  const branch = typeof facts.branch === 'string' && facts.branch !== '' ? facts.branch : '(未知)'
  return facts.detached === true ? `${branch}（detached）` : branch
}

/** 上游 + ahead/behind（旧页 `gtrack`：`origin/main · ↑1 ↓2`，没有 upstream 就不画）。 */
export function gitTrackText(facts: DockGitFacts): string {
  if (facts.isRepo !== true) return ''
  const parts: string[] = []
  if (facts.upstream !== undefined) parts.push(String(facts.upstream))
  if (typeof facts.ahead === 'number' || typeof facts.behind === 'number') {
    parts.push(`↑${facts.ahead ?? 0} ↓${facts.behind ?? 0}`)
  }
  return parts.join(' · ')
}

export interface GitRow {
  path: string
  state: GitRowState
  label: string
  /** rename/copy 的原路径（有就拼进行标题）。 */
  orig?: string
  title: string
}

/** 变更清单 → 显示行（顺序保持服务端 `git status` 的顺序）。 */
export function gitRows(facts: DockGitFacts): GitRow[] {
  const changed = Array.isArray(facts.changed) ? facts.changed : []
  const rows: GitRow[] = []
  for (const file of changed) {
    const path = String(file.path ?? '')
    if (path === '') continue
    const state = gitStateOf(file)
    const orig = typeof file.orig === 'string' && file.orig !== '' ? file.orig : undefined
    rows.push({
      path,
      state,
      label: gitStatusLabel(state),
      ...(orig === undefined ? {} : { orig }),
      title: orig === undefined ? path : `${path}（原 ${orig}）`,
    })
  }
  return rows
}

export const GIT_NOT_REPO_NOTE = '这个工作区里没有 .git——变更面板没什么可看的。'
export const GIT_CLEAN_NOTE = '工作区干净：没有未提交的改动。'

export function gitTruncatedNote(count: number): string {
  return `变更太多：只列了前 ${count} 条`
}

/** 面板级失败（不是仓库本身的问题：git 缺失 / 超时等，服务端 `error` 字段）。 */
export function gitErrorNote(error: string): string {
  return `git 读不全：${error}`
}

export interface DiffLine {
  text: string
  role: DiffLineRole
}

/** unified diff 正文 → 行 + 角色（空 diff 给空数组；不去掉行尾，行内文本原样）。 */
export function diffLinesOf(diff: string): DiffLine[] {
  if (diff === '') return []
  return diff.split('\n').map((line) => ({ text: line, role: lineRoleOf(line) }))
}

/** 加/减行计数（只看角色，`+++`/`---` 文件头是 meta、不算增删）。 */
export function diffCountsOf(diff: string): { add: number; del: number } {
  let add = 0
  let del = 0
  for (const line of diffLinesOf(diff)) {
    if (line.role === 'add') add += 1
    else if (line.role === 'del') del += 1
  }
  return { add, del }
}

/** 改动页头部右侧的统计（旧页 `+a −b`，截断时如实说）。 */
export function diffStatText(counts: { add: number; del: number }, truncated: boolean): string {
  const base = `+${counts.add} −${counts.del}`
  return truncated ? `${base}（已截断）` : base
}

/** 没有差异时的正文说明（旧页逐字）。 */
export const DIFF_EMPTY_NOTE = '（这个文件此刻没有可显示的改动——可能已提交，或它是二进制）'
