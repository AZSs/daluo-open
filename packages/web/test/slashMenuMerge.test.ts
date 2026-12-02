import { describe, expect, it } from 'vitest'

import { 合并斜杠 } from '../src/commands.ts'

/**
 * `/` 菜单合并（`spec/builtin-skills.md` §2）：产品命令优先，技能补位，去重。
 */
describe('合并斜杠', () => {
  it('[AC-12] 技能补进菜单，来源标「技能」', () => {
    const 出 = 合并斜杠([{ name: 'model', desc: '换模型', scope: '本会话' }], [
      { name: 'code-review', description: '评审改动' },
    ])
    expect(出.map((c) => c.name)).toEqual(['model', 'code-review'])
    expect(出[1]).toMatchObject({ desc: '评审改动', scope: '技能' })
  })

  it('[AC-12] 同名以产品命令为准（/model 不会被叫 model 的技能顶掉）', () => {
    const 出 = 合并斜杠([{ name: 'model', desc: '换模型', scope: '本会话' }], [{ name: 'model', description: '技能 model' }])
    expect(出).toHaveLength(1)
    expect(出[0]!.scope).toBe('本会话')
  })
})
