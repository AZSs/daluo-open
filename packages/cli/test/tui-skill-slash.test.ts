import { describe, expect, it } from 'vitest'

import { filterCommands, 技能斜杠改写 } from '../src/tui/commands.ts'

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

describe('[AC-11] 技能进 TUI 的 / 补全候选', () => {
  it('[AC-11] 敲 /co 能补到 code-review；同名宿主命令不重复', () => {
    const 技能 = [{ name: 'code-review', args: '[参数…]', describe: '评审改动' }]
    // 宿主命令（compact/context/copy/cost）排在前面是既有顺序；技能只要在候选里
    expect(filterCommands('/co', 技能).map((c) => c.name)).toContain('code-review')
    // 宿主已有 model：技能也叫 model 时不产生第二条
    const 撞名 = filterCommands('/model', [{ name: 'model', args: '', describe: '技能 model' }])
    expect(撞名.filter((c) => c.name === 'model')).toHaveLength(1)
    expect(撞名[0]!.describe).not.toBe('技能 model')
  })
})
