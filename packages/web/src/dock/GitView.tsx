/**
 * 变更面板的纯呈现（旧页 `makeGitPage` / `tpl-git`）：分支行（分支 · 上游 · ahead/behind · 刷新）
 * + 变更清单（`.grow`，`data-state` 决定配色）+ 空/干净/非仓库/截断/读不全的说明行。
 */
import type { ReactElement } from 'react'

import {
  GIT_CLEAN_NOTE,
  GIT_NOT_REPO_NOTE,
  gitBranchText,
  gitErrorNote,
  gitRows,
  gitTrackText,
  gitTruncatedNote,
} from './git.ts'
import type { DockGitFacts } from './types.ts'

export function GitView({
  facts,
  failure,
  onRefresh,
  onOpenDiff,
}: {
  /** null = 首屏还在读（旧页分支行显示「读取中…」）。 */
  facts: DockGitFacts | null
  /** 请求本身失败（git 缺失 / 超时等由服务端 `error` 给的另一种情况不在这里）。 */
  failure: string | null
  onRefresh: () => void
  onOpenDiff: (path: string) => void
}): ReactElement {
  const branch = failure !== null ? '读不到' : facts === null ? '读取中…' : gitBranchText(facts)
  const track = failure !== null || facts === null ? '' : gitTrackText(facts)
  const rows = facts === null ? [] : gitRows(facts)
  return (
    <div className="gitwrap">
      <div className="ghead">
        <span className="gbranch">{branch}</span>
        <span className="gtrack">{track}</span>
        <button className="btn grefresh" type="button" title="重新读一次 git 状态" onClick={onRefresh}>
          刷新
        </button>
      </div>
      <div className="gchanges" role="list">
        {failure !== null ? <div className="ferr">{failure}</div> : null}
        {failure === null && facts !== null && facts.isRepo !== true ? (
          <div className="fnote">{GIT_NOT_REPO_NOTE}</div>
        ) : null}
        {failure === null && facts !== null && facts.isRepo === true && rows.length === 0 ? (
          <div className="fnote">{GIT_CLEAN_NOTE}</div>
        ) : null}
        {rows.map((row) => (
          <button
            key={row.path}
            className="grow"
            type="button"
            data-state={row.state}
            title={row.title}
            onClick={() => onOpenDiff(row.path)}
          >
            <span className="gstat">{row.label}</span>
            <span className="gpath">{row.path}</span>
          </button>
        ))}
        {failure === null && facts !== null && facts.truncated === true ? (
          <div className="fnote">{gitTruncatedNote(rows.length)}</div>
        ) : null}
        {failure === null && facts !== null && typeof facts.error === 'string' && facts.error !== '' ? (
          <div className="ferr">{gitErrorNote(facts.error)}</div>
        ) : null}
      </div>
    </div>
  )
}
