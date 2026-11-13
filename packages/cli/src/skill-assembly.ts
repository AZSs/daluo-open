/**
 * 技能注册表装配（run / chat / tui 共用；`spec/skill.md` §5 的发现分层）。
 *
 * **为什么单独一个文件**（2026-11-13）：`cli-shared.ts` 在源码预算账本里（808 行，只降不升），
 * 账本上记的**治本触发条件**正是「下次再往 cli-shared 加装配段」——这一次就要往那里加
 * `DALUO_SKILL_USER` 那道门，所以先把这段装配整块搬出来，再在搬出来的地方改。
 *
 * 分层（与 `spec/skill.md` 一致）：附加根（`DALUO_SKILL_ROOTS`，让「技能随我的代码仓走」不写代码就生效）
 * **排在默认根之前**；`DALUO_SKILL_USER=0` 把两个**用户级**默认根整块摘掉（本项目独占）。
 * 将来加 MCP / 打包来源只需 `registerProvider`，工具与 runner 都不必改。
 */
import { FileSystemSkillProvider, SkillRegistry, 技能用户级根开着, type SkillRoot } from '@daluo/core'

export function 技能注册表(
  cwd: string,
  extraRoots: readonly SkillRoot[],
  env: Record<string, string | undefined>,
): SkillRegistry {
  const 注册表 = new SkillRegistry()
  注册表.registerProvider(
    new FileSystemSkillProvider({
      cwd,
      ...(extraRoots.length > 0 ? { extraRoots } : {}),
      // 两个用户级根可整块摘掉：`DALUO_SKILL_ROOTS` 只**加**根、挡不住 `~/.claude/skills`，
      // 「本项目独占」需要一个能**减**的口子（判定在 core 的 `skill/roots-knob.ts`）。
      includeUserRoots: 技能用户级根开着(env),
    }),
  )
  return 注册表
}
