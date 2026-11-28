import { useCallback, useEffect, useState } from 'react'

import { fetchGitDiff, type GitFacts } from '../../api.ts'
import { 提交提议 } from '../../commitProposal.ts'
import { 改动字母, 切片diff, 解析补丁 } from '../../dock.ts'

interface ChangesTabProps {
  /** 外层读好的 git facts（树也要用它打标，所以提到 Dock 一层）。 */
  readonly facts: GitFacts | null
  readonly factsError: string | null
  /** 外层「刷新」信号。 */
  readonly refreshKey: number
  readonly onRefresh: () => void
}

/** 一个文件的 diff 读取态（懒加载：展开才拉）。 */
interface 文件diff {
  readonly diff: string
  readonly truncated: boolean
}

/**
 * **每段默认显示多少行**（`D-24` 参照设计的「Show more lines」）。
 * 为什么不是全显示：一个 lockfile 的 diff 能有几千行，全渲染会把整个面板卡住；
 * 而**截断必须说出来**（下面有「显示更多行」按钮），不能悄悄只显示前 200 行。
 */
/**
 * 变更 tab（`D-24` 起是**文档阅读器**，不再是「文件列表 + 一个选中文件」）：
 * 顶部 `分支 → 工作树` 方向头，下面是**逐文件可折叠的 diff 段**（懒加载、行号、+/− 着色、
 * 每段各自的增删统计、超过 200 行给「显示更多行」）。
 *
 * 参照设计里所有段默认展开；我们默认**只展开第一个**并懒加载其余 —— 真实仓库里
 * 一次改动几十个文件时，全展开意味着几十个请求。
 */
export function ChangesTab({ facts, factsError, refreshKey, onRefresh }: ChangesTabProps) {
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [展开集, set展开集] = useState<readonly string[]>([])
  const [diffs, setDiffs] = useState<Readonly<Record<string, 文件diff>>>({})
  const [加载中, set加载中] = useState<readonly string[]>([])
  const [全展开段, set全展开段] = useState<readonly string[]>([])
  const [已复制, set已复制] = useState(false)

  const 拉diff = useCallback(async (path: string): Promise<void> => {
    set加载中((当前) => (当前.includes(path) ? 当前 : [...当前, path]))
    try {
      const result = await fetchGitDiff(path)
      setDiffs((当前) => ({ ...当前, [path]: { diff: result.diff, truncated: result.truncated } }))
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      set加载中((当前) => 当前.filter((p) => p !== path))
    }
  }, [])

  // 进 tab 默认展开第一个文件（其余折叠，点开才拉）
  useEffect(() => {
    const 首 = facts?.changed[0]?.path
    if (首 === undefined) return
    set展开集((当前) => (当前.length === 0 ? [首] : 当前))
  }, [facts])

  // 外层刷新：已展开的重拉（facts 由外层负责）
  useEffect(() => {
    for (const path of 展开集) void 拉diff(path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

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

  const 切换 = (path: string): void => {
    const 已开 = 展开集.includes(path)
    if (已开) {
      set展开集(展开集.filter((p) => p !== path))
      return
    }
    set展开集([...展开集, path])
    if (diffs[path] === undefined) void 拉diff(path)
  }

  return (
    <div className="changes reader">
      {/* 方向头：`分支 → 工作树`（参照设计；只说分支会让人分不清在看哪一侧） */}
      <div className="changes-head">
        <span className="branch" title={facts.root}>{facts.branch ?? 'HEAD'}</span>
        <span className="arrow" aria-hidden="true">→</span>
        <span className="sum">工作树 · {facts.changed.length} 个改动</span>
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
      {error === null ? null : <div className="diff-error">读取 diff 失败：{error}</div>}
      {(() => {
        const 提议 = 提交提议(facts)
        if (!提议.显示) return null
        return (
          <div className="commit-proposal">
            <div className="cp-title">改动还没提交</div>
            <div className="cp-body">{提议.现状}</div>
            <code className="cp-cmd">{提议.命令}</code>
            <div className="cp-note">{提议.说明}</div>
            <div className="cp-actions">
              <button
                className="btn"
                onClick={() => {
                  // 只**复制命令**，绝不在界面里执行提交（没有静默提交这回事）
                  void navigator.clipboard?.writeText(提议.命令).then(() => { set已复制(true) }).catch(() => { set已复制(false) })
                }}
              >
                {已复制 ? '已复制' : '复制命令'}
              </button>
              <button
                className="btn ghost"
                onClick={() => {
                  const 首 = facts.changed[0]?.path
                  if (首 === undefined) return
                  if (!展开集.includes(首)) set展开集([...展开集, 首])
                  if (diffs[首] === undefined) void 拉diff(首)
                }}
              >
                先看 diff
              </button>
            </div>
          </div>
        )
      })()}
      <div className="diff-sections">
        {过滤后.map((file) => {
          const 开 = 展开集.includes(file.path)
          const 数据 = diffs[file.path]
          const 解析 = 数据 === undefined ? null : 解析补丁(数据.diff)
          const 行 = 解析?.行 ?? []
          const 已展开全部 = 全展开段.includes(file.path)
          const 片 = 切片diff(行, 已展开全部)
          const 显示 = 片.显示
          const 剩余 = 片.剩余
          const letter = 改动字母(file)
          return (
            <div className={开 ? 'diff-section open' : 'diff-section'} key={file.path}>
              <button className="section-head" onClick={() => { 切换(file.path) }} title={file.path}>
                <span className="chev" aria-hidden="true">{开 ? '▾' : '▸'}</span>
                <span className={`st ${letter}`}>{letter}</span>
                <span className="p">{file.path}</span>
                <span className="grow" />
                {/* 统计只在**读过 diff 之后**才显示：facts 里没有行数，编一个假数字更糟 */}
                {解析 === null ? null : (
                  <span className="stat"><span className="plus">+{解析.增}</span><span className="minus">−{解析.删}</span></span>
                )}
                {加载中.includes(file.path) ? <span className="hunk-note">读取…</span> : null}
              </button>
              {!开 ? null : (
                <div className="diff-body">
                  {数据 === undefined ? <div className="hunk">读取 diff…</div> : null}
                  {数据 !== undefined && 数据.diff === '' ? <div className="hunk">（无 diff 内容）</div> : null}
                  {数据?.truncated === true ? <div className="hunk">（diff 太大，服务端已截断）</div> : null}
                  {显示.map((row, index) => (
                    <div key={index} className={`dl ${row.kind === 'add' ? 'a' : row.kind === 'del' ? 'd' : row.kind === 'hunk' ? 'h' : row.kind === 'meta' ? 'm' : 'x'}`}>
                      <span className="dn">{row.oldLine ?? ''}</span>
                      <span className="dn">{row.newLine ?? ''}</span>
                      <span className="dc">{row.text}</span>
                    </div>
                  ))}
                  {剩余 > 0 ? (
                    <button className="more-lines" onClick={() => { set全展开段([...全展开段, file.path]) }}>
                      显示更多行（还有 {剩余} 行）
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          )
        })}
        {过滤后.length === 0 ? <div className="tree-hint">没有匹配的改动</div> : null}
      </div>
    </div>
  )
}
