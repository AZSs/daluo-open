import { describe, expect, it } from 'vitest'

import { 提交提议 } from '../src/commitProposal.ts'

/**
 * **[AC-60] 提交提议卡（`D-24`）**：参照设计那张卡背后有**带审批的提交端点**，我们没有。
 * 我们的形态是「说清现状 + 摊开命令 + 让人自己决定」，**没有一个按钮会真的提交**。
 */
describe('[AC-60] 提交提议', () => {
  const facts = (n: number, branch = 'main'): { isRepo: boolean; root: string; branch: string; changed: { path: string; index: string; worktree: string }[] } => ({
    isRepo: true,
    root: '/repo',
    branch,
    changed: Array.from({ length: n }, (_, i) => ({ path: `f${String(i)}.ts`, index: ' ', worktree: 'M' })),
  })

  it('★ 有改动 ⇒ 显示，现状说清「几个、哪条分支」', () => {
    const p = 提交提议(facts(3) as never)
    expect(p.显示).toBe(true)
    expect(p.现状).toBe('3 个改动还没提交（分支 main）')
  })

  it('★ 命令是**摊开**的，不是黑箱', () => {
    const p = 提交提议(facts(1) as never, 'feat: 加页脚')
    expect(p.命令).toBe('git add -A && git commit -m "feat: 加页脚"')
  })

  it('★ 空消息 ⇒ 用一个诚实的占位，不用「update」这种空话', () => {
    const p = 提交提议(facts(1) as never, '   ')
    expect(p.命令).toContain('wip:')
  })

  it('★ 没有改动 / 不是仓库 / 还没读到 ⇒ **不显示**（空工作区里不劝人提交）', () => {
    expect(提交提议(facts(0) as never).显示).toBe(false)
    expect(提交提议({ ...facts(2), isRepo: false } as never).显示).toBe(false)
    expect(提交提议(null).显示).toBe(false)
  })

  it('★ 说明里必须写清「我们不替你提交」（否则会被当成漏做）', () => {
    expect(提交提议(facts(1) as never).说明).toContain('不替你提交')
  })
})
