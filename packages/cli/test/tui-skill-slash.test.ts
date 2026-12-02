import { describe, expect, it } from 'vitest'

import { 技能斜杠改写 } from '../src/tui/commands.ts'

/**
 * [AC-11] TUI 里的技能斜杠命令（`spec/builtin-skills.md` §2）。
 *
 * 判据：已知技能 → 改写成提示词；宿主命令同名时**让位**（`/model` 仍是换模型，不是加载技能）。
 */
describe('[AC-11] 技能斜杠改写（TUI）', () => {
  it('[AC-11] 已知技能改写为提示词；未知技能与宿主同名都不改写', () => {
    expect(技能斜杠改写('/code-review --fix', ['code-review'])).toBe('使用 code-review 技能执行这次任务。参数：--fix')
    expect(技能斜杠改写('/verify', ['verify'])).toBe('使用 verify 技能执行这次任务。')
    expect(技能斜杠改写('/help', ['help'])).toBeUndefined()
    expect(技能斜杠改写('/unknown', ['code-review'])).toBeUndefined()
  })
})
