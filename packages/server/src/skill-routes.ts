/**
 * 技能清单（`GET /skills`）：给 Web 输入框的 `/` 菜单用。
 *
 * 只回**可斜杠触发**的技能（`user-invocable`），且只给名字与一行描述——菜单是补全，不是能力面；
 * 正文与 `allowed-tools` 不出这个接口（那属于模型侧，按需加载）。
 *
 * **无技能面时回空数组而不是 404**：/skills 是补全来源，空目录 = 没有可补全项，不是错误
 * （与 `/sessions` 的空列表同口径）。
 */
import { 斜杠可见的 } from '@daluo/core/internal'
import { json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import type { SkillRegistry } from '@daluo/core'

export interface SkillRoutesDeps {
  /** 与 `/chat` 同一份按根装配（每 run 建一次，见 chat-routes 的注释）。 */
  readonly buildSkills: () => SkillRegistry | undefined
  readonly root: () => string
}

export function skillRoutes(deps: SkillRoutesDeps): RouteDef[] {
  return [
    {
      method: 'GET',
      path: '/skills',
      auth: 'any', // 与 /sessions、/models 同一条会话认证（cookie 或 bearer）
      run: async () => {
        const 注册表 = deps.buildSkills()
        if (注册表 === undefined) return json(200, { skills: [] })
        const 候选 = await 注册表.list({ cwd: deps.root() })
        return json(200, {
          skills: 斜杠可见的(候选).map((c) => ({
            name: c.name,
            description: c.description.replace(/\s+/g, ' ').trim(),
          })),
        })
      },
    },
  ]
}
