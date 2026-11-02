import { describe, expect, it } from 'vitest'

import { diffLineRole, gitRowState } from '../../src/core/git.ts'

/**
 * 变更面板与改动页的**纯函数判据**（spec/web-git.md）：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `git-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：①变更行的语义档（改 / 增 / 删 / 冲突——一侧 U 就算冲突）；②diff 行角色
 * （`+++`/`---` 是文件头，不是增删行）。
 */
describe('变更面板与改动页：语义档与 diff 角色', () => {
  it('★ 变更行的语义档与 diff 行的角色（纯函数跑真输入）', () => {
    expect(gitRowState({ path: 'a', index: ' ', worktree: 'M' })).toBe('changed')
    expect(gitRowState({ path: 'a', index: 'A', worktree: ' ' })).toBe('added')
    expect(gitRowState({ path: 'a', index: '?', worktree: '?' })).toBe('added')
    expect(gitRowState({ path: 'a', index: ' ', worktree: 'D' })).toBe('removed')
    expect(gitRowState({ path: 'a', index: 'U', worktree: 'U' }), '冲突单独一档（红）').toBe('conflict')
    expect(gitRowState({ path: 'a', index: 'U', worktree: 'M' }), '一侧 U 就算冲突').toBe('conflict')
    // diff 行：真 diff 的行都用得上
    expect(diffLineRole('+added')).toBe('add')
    expect(diffLineRole('-gone')).toBe('del')
    expect(diffLineRole('@@ -1 +1,2 @@')).toBe('hunk')
    expect(diffLineRole('diff --git a/a.txt b/a.txt')).toBe('meta')
    expect(diffLineRole('index 7898192..422c2b7 100644')).toBe('meta')
    expect(diffLineRole('--- a/a.txt')).toBe('meta')
    expect(diffLineRole('+++ b/a.txt')).toBe('meta')
    expect(diffLineRole('new file mode 100644')).toBe('meta')
    expect(diffLineRole(' context')).toBe('context')
  })
})
