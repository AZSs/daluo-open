/**
 * 插件包内 skills：**server 装配面**（`spec/mods-cc.md` AC-22/27）。
 *
 * server 与 CLI 共用 core 的 provider，但 `buildSkills` 的口径不同：没有 `skillRoots` 时
 * 现状返回 `undefined`（HTTP 会话没有技能面）。插件技能开关打开后必须**只加插件技能**，
 * 不能顺手把用户级技能也扫进来——那会让「装了一个插件」变成「技能面突然多一截」。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { SkillRegistry } from '@daluo/core'
import { createToolAssembly } from '../src/tool-assembly.ts'

const dirs: string[] = []
async function 临时目录(prefix = 'daluo-server-plugin-skill-'): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 写插件技能(configHome: string, 包名: string, 技能名: string): Promise<void> {
  const 包 = join(configHome, 'plugins', 包名)
  await mkdir(join(包, '.claude-plugin'), { recursive: true })
  await writeFile(join(包, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 包名 }), 'utf8')
  await mkdir(join(包, 'skills', 技能名), { recursive: true })
  await writeFile(join(包, 'skills', 技能名, 'SKILL.md'), `---\nname: ${技能名}\ndescription: 插件技能\n---\n正文\n`, 'utf8')
}

function 装配At(
  root: string,
  configDir: string,
  env: Record<string, string | undefined>,
  extra: Record<string, unknown> = {},
) {
  return createToolAssembly({
    opts: { env, configHome: configDir, ...extra } as never,
    root: () => root,
    configDir: () => configDir,
    llm: () => ({}) as never,
    profile: () => 'danger-full',
    singleActiveChannel: () => undefined,
  })
}

function 装配(configHome: string, env: Record<string, string | undefined>, extra: Record<string, unknown> = {}) {
  // 该组用例测的是**插件来源**的开关语义；内置来源默认开会改变「无 skillRoots ⇒ undefined」的前提，
  // 所以这里显式关掉内置（关掉之后与接入前逐字一致）。
  return 装配At(configHome, configHome, { DALUO_BUILTIN_SKILLS: '0', ...env }, extra)
}

async function 写普通技能(root: string, 名: string, 来源: string): Promise<void> {
  await mkdir(join(root, 名), { recursive: true })
  await writeFile(join(root, 名, 'SKILL.md'), `---\nname: ${名}\ndescription: ${来源}\n---\n正文\n`, 'utf8')
}

describe('插件包内 skills：server 装配（AC-22）', () => {
  it('[AC-22] ★ 开关关 + 无 skillRoots ⇒ 仍是 undefined（内置来源也关掉才测得到这条现状）', async () => {
    const 家 = await 临时目录()
    await 写插件技能(家, 'p', 'from-plugin')
    // 2026-12-02：内置来源默认开（`spec/builtin-skills.md`）——它会在无 skillRoots 时也建注册表，
    // 所以这条「插件关掉 ⇒ undefined」的现状要用 `DALUO_BUILTIN_SKILLS=0` 才是同一个前提。
    const bridge = 装配(家, { DALUO_BUILTIN_SKILLS: '0' })
    expect(bridge.buildSkills()).toBeUndefined()
  })

  it('[AC-22] ★ 开关开 + 无 skillRoots ⇒ 建注册表且**只含插件技能**（用户级/项目级阴性对照）', async () => {
    const 家 = await 临时目录()
    await 写插件技能(家, 'p', 'from-plugin')
    // 阴性对照：若实现顺手注册了 FS provider，这两条会冒出来
    await 写普通技能(join(家, 'skills'), 'user-only', '用户级')
    await 写普通技能(join(家, '.daluo', 'skills'), 'project-only', '项目级')
    const bridge = 装配(家, { DALUO_PLUGIN_SKILLS: '1' })
    const skills = bridge.buildSkills()
    expect(skills).toBeDefined()
    const list = await skills!.list({ cwd: 家 })
    expect(list.map((c) => c.name)).toEqual(['from-plugin'])
    expect(list[0]!.source).toBe('plugin:p')
  })

  it('[AC-22] ★ 插件根走 deps.configDir()，不是 opts.configHome（两者不同时以 configDir 为准）', async () => {
    const 技能家 = await 临时目录()
    const 配置家 = await 临时目录()
    await 写插件技能(技能家, 'p', 'from-config-dir')
    await 写插件技能(配置家, 'p', 'from-opts-config-home')
    const bridge = 装配At(技能家, 技能家, { DALUO_PLUGIN_SKILLS: '1', DALUO_BUILTIN_SKILLS: '0' }, { configHome: 配置家 })
    const list = await bridge.buildSkills()!.list({ cwd: 技能家 })
    expect(list.map((c) => c.name)).toEqual(['from-config-dir'])
  })

  it('[AC-22] ★ 开关关 + 有 skillRoots ⇒ 只装 FS 来源，插件技能不出现', async () => {
    const 家 = await 临时目录()
    await 写插件技能(家, 'p', 'from-plugin')
    const 额外 = join(家, 'extra')
    await mkdir(join(额外, 'from-root'), { recursive: true })
    await writeFile(join(额外, 'from-root', 'SKILL.md'), '---\nname: from-root\n---\n根技能\n', 'utf8')
    const bridge = 装配(家, { DALUO_SKILL_USER: '0' }, { skillRoots: [{ dir: 额外, source: 'test' }] })
    const list = await bridge.buildSkills()!.list({ cwd: 家 })
    expect(list.map((c) => c.name)).toEqual(['from-root'])
  })

  it('[AC-22] ★ 显式 skills 整条接管：即使开关开也不追加插件来源', async () => {
    const 家 = await 临时目录()
    await 写插件技能(家, 'p', 'from-plugin')
    const 接管 = new SkillRegistry({ warn: () => {} })
    const bridge = 装配(家, { DALUO_PLUGIN_SKILLS: '1' }, { skills: 接管 })
    expect(bridge.buildSkills()).toBe(接管)
    expect(await 接管.list({ cwd: 家 })).toEqual([])
  })

  it('[AC-22] ★ 显式 skills 整条接管时，坏开关值也在**装配期** fail loud', async () => {
    const 家 = await 临时目录()
    const 接管 = new SkillRegistry({ warn: () => {} })
    expect(() => 装配(家, { DALUO_PLUGIN_SKILLS: 'abc' }, { skills: 接管 })).toThrow(/DALUO_PLUGIN_SKILLS/)
  })

  it('[AC-22] ★ 坏开关值在 createToolAssembly 构造时就 fail loud（不是第一条 /chat 才 500）', async () => {
    const 家 = await 临时目录()
    expect(() => 装配(家, { DALUO_PLUGIN_SKILLS: 'abc' })).toThrow(/DALUO_PLUGIN_SKILLS/)
  })
})
