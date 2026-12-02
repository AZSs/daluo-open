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
import { join } from 'node:path'

import { BundledSkillProvider, FileSystemSkillProvider, PluginSkillProvider, SkillRegistry, 内置技能开着, 技能用户级根开着, 插件技能开着, type SkillRoot } from '@daluo/core'

import { userConfigDir } from './user-config.ts'

export function 技能注册表(
  cwd: string,
  extraRoots: readonly SkillRoot[],
  env: Record<string, string | undefined>,
  /** 用户配置目录（测试/宿主注入；缺省按**进程 env** 的 XDG 规则，与 settings/mods/凭证同一目录）。 */
  configHome?: string,
): SkillRegistry {
  // 只算一次：FS 用户根与插件根必须同一个 <configHome>。
  // 不能用会话 env（含项目 .env）推——否则 mods 从进程 XDG 读、skills 从项目 .env 的 XDG 读。
  const 配置根 = configHome ?? userConfigDir()
  const 注册表 = new SkillRegistry()
  注册表.registerProvider(
    new FileSystemSkillProvider({
      cwd,
      configHome: 配置根,
      ...(extraRoots.length > 0 ? { extraRoots } : {}),
      // 两个用户级根可整块摘掉：`DALUO_SKILL_ROOTS` 只**加**根、挡不住 `~/.claude/skills`，
      // 「本项目独占」需要一个能**减**的口子（判定在 core 的 `skill/roots-knob.ts`）。
      includeUserRoots: 技能用户级根开着(env),
    }),
  )
  /**
   * **插件包内 skills**（`spec/mods-cc.md`）：默认关；开了才注册。
   * 排在 FS provider **之后**——项目/用户技能同名时先者胜，插件不静默覆盖。
   */
  if (插件技能开着(env)) {
    注册表.registerProvider(new PluginSkillProvider({ pluginsDir: join(配置根, 'plugins') }))
  }
  /**
   * **内置技能**（`spec/builtin-skills.md` §1）：注册在**最后**——fs（项目/用户）与插件先注册，
   * first-wins 不变，产品自带的技能永远盖不掉用户自己写的那份。
   * 默认开；`DALUO_BUILTIN_SKILLS=0` 关掉后与未接入时逐字一致；坏值在这里就抛（启动即响）。
   */
  if (内置技能开着(env)) {
    注册表.registerProvider(new BundledSkillProvider())
  }
  return 注册表
}
