import { useCallback, useEffect, useState } from 'react'

import { fetchGitDiff, type GitFacts } from '../../api.ts'
import { 改动字母, 解析补丁 } from '../../dock.ts'

interface ChangesTabProps {
  /** 外层读好的 git facts（树也要用它打标，所以提到 Dock 一层）。 */
  readonly facts: GitFacts | null
  readonly factsError: string | null
  /** 外层「刷新」信号。 */
  readonly refreshKey: number
  readonly onRefresh: () => void
}

/** 改动 tab（P0）：真 git facts + 逐文件真 diff（双列行号、+/− 着色、每文件增删统计）。 */
export function ChangesTab({ facts, factsError, refreshKey, onRefresh }: ChangesTabProps) {
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [diffPath, setDiffPath] = useState<string | null>(null)
  const [diff, setDiff] = useState('')
  const [diffTruncated, setDiffTruncated] = useState(false)
  const [loadingDiff, setLoadingDiff] = useState(false)
  const [expandAll, setExpandAll] = useState(false)

  useEffect(() => {
    // 外层刷新后重新拉当前文件的 diff（facts 由外层负责）
    if (diffPath !== null) void openDiff(diffPath)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  const openDiff = useCallback(async (path: string): Promise<void> => {
    setDiffPath(path)
    setDiff('')
    setLoadingDiff(true)
    try {
      const result = await fetchGitDiff(path)
      setDiff(result.diff)
      setDiffTruncated(result.truncated)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoadingDiff(false)
    }
  }, [])

  // 进 tab 默认展示第一个文件的 diff（与模块 4 定稿一致：默认看 diff，可展开）
  useEffect(() => {
    if (facts === null || facts.changed.length === 0) return
    if (diffPath !== null) return
    void openDiff(facts.changed[0]?.path ?? '')
  }, [facts, diffPath, openDiff])

  if (factsError !== null && facts === null) {
    return <div className="dock-empty">读取 git 状态失败：{factsError}</div>
  }
  if (facts === null) return <div className="dock-empty">读取 git 状态…</div>
  if (!facts.isRepo) return <div className="dock-empty">这个工作区不是 git 仓库（或读不到 git）。</div>
  if (facts.changed.length === 0) {
    return (
      <div className="dock-empty">
        <span className="big">◇</span>
        本轮还没有改动
        <br />
        编辑文件或跑工具后会出现在这里
      </div>
    )
  }

  const 过滤后 = facts.changed.filter((file) => filter.trim() === '' || file.path.toLowerCase().includes(filter.trim().toLowerCase()))
  const parsed = diffPath === null ? null : 解析补丁(diff)
  const 增 = parsed?.增 ?? 0
  const 删 = parsed?.删 ?? 0

  return (
    <div className={expandAll ? 'changes expanded' : 'changes'}>
      <div className="changes-head">
        <span className="branch" title={facts.root}>{facts.branch ?? 'HEAD'}</span>
        <span className="sum">{facts.changed.length} 个改动</span>
        {parsed === null ? null : (
          <span className="stat" title="当前选中文件的增删"><span className="plus">+{增}</span><span className="minus">−{删}</span></span>
        )}
        <span className="grow" />
        <button className="link-btn" onClick={onRefresh}>刷新</button>
      </div>
      <div className="dock-search">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          value={filter}
          placeholder="筛选改动文件…"
          aria-label="筛选改动文件"
          onChange={(event) => { setFilter(event.target.value) }}
          onKeyDown={(event) => { if (event.key === 'Escape') setFilter('') }}
        />
        {filter === '' ? null : <button className="clear" title="清空 (Esc)" onClick={() => { setFilter('') }}>✕</button>}
      </div>
      {expandAll ? null : (
        <div className="changes-list">
          {过滤后.map((file) => {
            const letter = 改动字母(file)
            return (
              <div
                key={file.path}
                className={diffPath === file.path ? 'change sel' : 'change'}
                title={file.path}
                onClick={() => { void openDiff(file.path) }}
              >
                <span className={`st ${letter}`}>{letter}</span>
                <span className="p">{file.path}</span>
              </div>
            )
          })}
          {过滤后.length === 0 ? <div className="tree-hint">没有匹配的改动</div> : null}
        </div>
      )}
      {diffPath === null ? null : (
        <div className={expandAll ? 'diff expanded' : 'diff'}>
          <div className="diff-head">
            <span className="path" title={diffPath}>{diffPath}</span>
            {parsed === null ? null : <span className="stat"><span className="plus">+{parsed.增}</span><span className="minus">−{parsed.删}</span></span>}
            <button className="link-btn" onClick={() => { setExpandAll((value) => !value) }}>{expandAll ? '收起' : '展开'}</button>
          </div>
          {diffTruncated ? <div className="hunk">（diff 太大，已截断）</div> : null}
          {loadingDiff ? <div className="hunk">读取 diff…</div> : null}
          {!loadingDiff && diff === '' ? <div className="hunk">（无 diff 内容）</div> : null}
          {parsed?.行.map((row, index) => (
            <div key={index} className={`dl ${row.kind === 'add' ? 'a' : row.kind === 'del' ? 'd' : row.kind === 'hunk' ? 'h' : row.kind === 'meta' ? 'm' : 'x'}`}>
              <span className="dn">{row.oldLine ?? ''}</span>
              <span className="dn">{row.newLine ?? ''}</span>
              <span className="dc">{row.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
