import { describe, expect, it } from 'vitest'

import { 技能提示词Of, 技能命令们, 是技能命令, 改写技能行, 解析技能行 } from '../../src/skill/slash.ts'
import type { SkillCandidate } from '../../src/skill/provider.ts'

/**
 * 技能作为斜杠命令（`spec/builtin-skills.md` §2 的 `user-invocable` 消费者）。
 *
 * 判据的实质：`/code-review` 要**进模型回合**（改写提示词），而宿主命令同名时宿主优先。
 */

const 候选 = (name: string, metadata?: Record<string, string>): SkillCandidate => ({
  name,
  description: `${name} 的说明`,
  provider: 'filesystem',
  source: 'project',
  ...(metadata === undefined ? {} : { metadata }),
})

describe('解析', () => {
  it('`/name args` → name + 原样参数；非斜杠/坏形态 → undefined', () => {
    expect(解析技能行('/code-review --fix pr#42')).toEqual({ name: 'code-review', args: '--fix pr#42' })
    expect(解析技能行('/verify')).toEqual({ name: 'verify', args: '' })
    expect(解析技能行('hello')).toBeUndefined()
    expect(解析技能行('/Bad Name')).toBeUndefined()
  })
})

describe('命令表', () => {
  it('`user-invocable: false` 的技能不进斜杠表，但仍在模型侧', () => {
    const 们 = 技能命令们([候选('a'), 候选('b', { 'user-invocable': 'false' })])
    expect(们.map((c) => c.name)).toEqual(['a'])
  })

  it('描述压成一行并截断（补全表一行一条）', () => {
    const 长 = 候选('x')
    const 们 = 技能命令们([{ ...长, description: `${'很长的说明'.repeat(30)}` }])
    expect(们[0]!.describe.length).toBeLessThanOrEqual(81)
    expect(们[0]!.describe).not.toContain('\n')
  })
})

describe('改写与匹配', () => {
  it('提示词要求模型调用该技能，并原样带上参数', () => {
    expect(技能提示词Of('code-review', '--fix')).toBe('使用 code-review 技能执行这次任务。参数：--fix')
    expect(技能提示词Of('verify', '')).toBe('使用 verify 技能执行这次任务。')
  })

  it('只有表里认识的技能才算；未知/宿主命令形态交给调用方', () => {
    expect(是技能命令([候选('code-review')], '/code-review low')).toEqual({ name: 'code-review', args: 'low' })
    expect(是技能命令([候选('code-review')], '/model')).toBeUndefined()
    expect(是技能命令([候选('x', { 'user-invocable': 'false' })], '/x')).toBeUndefined()
  })
})

describe('四入口共用的改写（server/chat/run/tui）', () => {
  it('命中技能 ⇒ 提示词；未命中/普通输入 ⇒ 原样', () => {
    const 候选s = [候选('code-review')]
    expect(改写技能行('/code-review --fix', 候选s)).toBe('使用 code-review 技能执行这次任务。参数：--fix')
    expect(改写技能行('/model', 候选s)).toBe('/model')
    expect(改写技能行('帮我看看', 候选s)).toBe('帮我看看')
  })
})
