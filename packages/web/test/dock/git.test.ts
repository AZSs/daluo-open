import { describe, expect, it } from 'vitest'

import {
  DIFF_EMPTY_NOTE,
  GIT_CLEAN_NOTE,
  GIT_NOT_REPO_NOTE,
  GIT_STATUS_LABELS,
  diffCountsOf,
  diffLinesOf,
  diffStatText,
  gitBranchText,
  gitErrorNote,
  gitRows,
  gitStateOf,
  gitStatusLabel,
  gitTrackText,
  gitTruncatedNote,
} from '../../src/dock/git.ts'
import type { DockGitFacts, DockGitFile } from '../../src/dock/types.ts'

/**
 * 变更面板 / 改动页的呈现规则（task-8 要求覆盖「diff 行分类」）：
 * 语义档与行角色委托 `core/git.ts`（已有判据），这里钉**页面侧**的标签、分支/上游拼法、
 * 空/干净/非仓库/截断/读不全的说明，以及 diff 的加/减计数。
 */
describe('变更面板：语义档与行', () => {
  it('★ 两列代码 → 语义档（U/冲突、?/A 新增、D 删除、其余已改）', () => {
    expect(gitStateOf({ path: 'a', index: ' ', worktree: 'M' })).toBe('changed')
    expect(gitStateOf({ path: 'a', index: 'A', worktree: ' ' })).toBe('added')
    expect(gitStateOf({ path: 'a', index: '?', worktree: '?' })).toBe('added')
    expect(gitStateOf({ path: 'a', index: ' ', worktree: 'D' })).toBe('removed')
    expect(gitStateOf({ path: 'a', index: 'U', worktree: 'U' })).toBe('conflict')
    expect(gitStateOf({ path: 'a' }), '两列都缺 ⇒ 已改').toBe('changed')
    expect(GIT_STATUS_LABELS).toEqual({ added: '新增', removed: '删除', conflict: '冲突', changed: '已改' })
    expect(gitStatusLabel('removed')).toBe('删除')
  })

  it('★ 分支行：非仓库 / detached / 缺分支', () => {
    expect(gitBranchText({ isRepo: true, branch: 'main' })).toBe('main')
    expect(gitBranchText({ isRepo: true, branch: 'main', detached: true })).toBe('main（detached）')
    // 缺分支时旧页就写 `(未知)`（page.js:5713 `String(facts.branch || '(未知)')`），不是自拟措辞。
    expect(gitBranchText({ isRepo: true })).toBe('(未知)')
    expect(gitBranchText({ isRepo: false })).toBe('不是 git 仓库')
  })

  it('★ 上游 + ahead/behind：有 upstream 才画上游，有数字才画箭头', () => {
    expect(gitTrackText({ isRepo: true, upstream: 'origin/main', ahead: 1, behind: 2 })).toBe('origin/main · ↑1 ↓2')
    expect(gitTrackText({ isRepo: true, ahead: 0, behind: 0 })).toBe('↑0 ↓0')
    expect(gitTrackText({ isRepo: true, upstream: 'origin/main' })).toBe('origin/main')
    expect(gitTrackText({ isRepo: true })).toBe('')
    expect(gitTrackText({ isRepo: false })).toBe('')
  })

  it('★ 变更清单 → 行：跳过空路径、rename 带原路径、顺序不重排', () => {
    const facts: DockGitFacts = {
      isRepo: true,
      changed: [
        { path: 'b.ts', index: ' ', worktree: 'M' },
        { path: 'a.ts', index: 'A', worktree: ' ' },
        { path: 'c.ts', index: 'R', worktree: ' ', orig: 'old-c.ts' },
        { path: '', index: ' ', worktree: 'M' },
      ],
    }
    const rows = gitRows(facts)
    expect(rows.map((row) => row.path)).toEqual(['b.ts', 'a.ts', 'c.ts'])
    expect(rows[0]).toMatchObject({ state: 'changed', label: '已改', title: 'b.ts' })
    expect(rows[2]).toMatchObject({ state: 'changed', orig: 'old-c.ts', title: 'c.ts（原 old-c.ts）' })
    expect(gitRows({ isRepo: true, changed: [] })).toEqual([])
  })

  it('★ 空/干净/非仓库/截断/读不全各有自己的说明', () => {
    expect(GIT_NOT_REPO_NOTE).toContain('没有 .git')
    expect(GIT_CLEAN_NOTE).toContain('工作区干净')
    expect(gitTruncatedNote(20)).toBe('变更太多：只列了前 20 条')
    expect(gitErrorNote('git 不在 PATH')).toBe('git 读不全：git 不在 PATH')
  })
})

describe('改动页：diff 行分类与统计', () => {
  const sample = [
    'diff --git a/a.ts b/a.ts',
    'index 111..222 100644',
    '--- a/a.ts',
    '+++ b/a.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    ' context',
  ].join('\n')

  it('★ 行 → 角色：meta / hunk / del / add / context（文件头不算增删）', () => {
    expect(diffLinesOf(sample).map((line) => line.role)).toEqual(['meta', 'meta', 'meta', 'meta', 'hunk', 'del', 'add', 'context'])
    expect(diffCountsOf(sample)).toEqual({ add: 1, del: 1 })
    expect(diffLinesOf('')).toEqual([])
    expect(diffCountsOf('')).toEqual({ add: 0, del: 0 })
  })

  it('★ 统计与空 diff：+a −b、截断备注、没有改动的原文说明', () => {
    expect(diffStatText({ add: 2, del: 3 }, false)).toBe('+2 −3')
    expect(diffStatText({ add: 2, del: 3 }, true)).toBe('+2 −3（已截断）')
    expect(DIFF_EMPTY_NOTE).toContain('没有可显示的改动')
    expect(DIFF_EMPTY_NOTE).toContain('二进制')
  })
})
