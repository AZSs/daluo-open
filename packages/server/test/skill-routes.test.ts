import { describe, expect, it } from 'vitest'

import { BundledSkillProvider, SkillRegistry } from '@daluo/core'
import { skillRoutes } from '../src/skill-routes.ts'

/**
 * `GET /skills`（`spec/builtin-skills.md` §2）：Web `/` 菜单的补全来源。
 *
 * 判据：只回**可斜杠**的技能（默认全部可斜杠，`user-invocable:false` 才排除——
 * `run-skill-generator` 只是「模型不可见」，斜杠显式触发正是它该用的方式）；
 * 没有技能面时回空数组（不是 404——补全来源空 = 没有可补项）。
 */

function 取路由(注册表: SkillRegistry | undefined) {
  const [route] = skillRoutes({ buildSkills: () => 注册表, root: () => '/ws' })
  if (route === undefined) throw new Error('没注册 /skills')
  return route
}

async function 取列表(注册表: SkillRegistry | undefined): Promise<{ skills: { name: string; description: string }[] }> {
  const route = 取路由(注册表)
  const res = await (route.run as unknown as () => Promise<Response>)()
  return (await res.json()) as { skills: { name: string; description: string }[] }
}

describe('GET /skills', () => {
  it('[AC-12] 列出可斜杠技能（含模型不可见、但可显式触发的 run-skill-generator）', async () => {
    const 注册表 = new SkillRegistry({ warn: () => {} })
    注册表.registerProvider(new BundledSkillProvider())
    const 出 = await 取列表(注册表)
    expect(出.skills.map((s) => s.name)).toContain('code-review')
    expect(出.skills.map((s) => s.name)).toContain('run-skill-generator')
    expect(出.skills.find((s) => s.name === 'verify')?.description).toContain('运行时观察')
  })

  it('[AC-12] 没有技能面 ⇒ 空数组（不是 404）', async () => {
    expect(await 取列表(undefined)).toEqual({ skills: [] })
  })
})
