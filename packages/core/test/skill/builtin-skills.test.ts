import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { BUNDLED_SKILLS, BundledSkillProvider, 内置技能开着 } from '../../src/skill/bundled-provider.ts'
import { FileSystemSkillProvider } from '../../src/skill/fs-provider.ts'
import { skillInvocationFlagsOf, 模型可见的 } from '../../src/skill/invocation-flags.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import { renderSkillListing, 装配技能面 } from '../../src/agent/tools/skill.ts'

/**
 * 内置技能来源与调用面开关（`spec/builtin-skills.md` 目标一）。
 *
 * 判据的口径：内置是**第三种来源**，注册在最后；调用面开关只裁「谁看得见」，不裁「能不能加载」。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-bs-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 写技能(root: string, name: string, content: string): Promise<void> {
  await mkdir(join(root, name), { recursive: true })
  await writeFile(join(root, name, 'SKILL.md'), content, 'utf8')
}

function 内置(name: string, frontmatter: string, body: string): { name: string; skillMd: string } {
  return { name, skillMd: `---\nname: ${name}\ndescription: ${name} 的描述\n${frontmatter}---\n\n${body}` }
}

/** 建一个只含项目根的 FS provider（不读用户级根，测试隔离）。 */
function fsProvider(cwd: string): FileSystemSkillProvider {
  return new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') })
}

describe('内置来源（AC-1 / AC-2）', () => {
  it('[AC-1] 内置 provider 注册后，技能列表出现该技能且来源标注 bundled', async () => {
    const cwd = await tempDir()
    const registry = new SkillRegistry({ warn: () => {} })
    registry.registerProvider(fsProvider(cwd))
    registry.registerProvider(new BundledSkillProvider({ sources: [内置('code-review', '', '评审正文')] }))

    const candidates = await registry.list({ cwd })
    const cr = candidates.find((c) => c.name === 'code-review')
    expect(cr).toMatchObject({ source: 'bundled', description: 'code-review 的描述' })
    expect(cr?.resourceBase).toBeUndefined() // 没有资源目录就不编一个
  })

  it('[AC-2] 项目里有同名技能时项目那份胜出，内置不覆盖也不报错', async () => {
    const cwd = await tempDir()
    await 写技能(join(cwd, '.daluo', 'skills'), 'code-review', '---\nname: code-review\ndescription: 项目自己的\n---\n\n项目正文')

    const registry = new SkillRegistry({ warn: () => {} })
    registry.registerProvider(fsProvider(cwd)) // 先注册 = 高优先
    registry.registerProvider(new BundledSkillProvider({ sources: [内置('code-review', '', '内置正文')] }))

    const candidates = await registry.list({ cwd })
    expect(candidates.filter((c) => c.name === 'code-review')).toHaveLength(1)
    const def = await registry.get('code-review', { cwd })
    expect(def?.description).toBe('项目自己的')
    expect(def?.content).toBe('项目正文')
    expect(def?.resourceBase).toContain('code-review')
  })
})

describe('调用面开关（AC-3）', () => {
  it('[AC-3] 工具说明与 listing 都不含隐藏技能，但显式按名调用仍成功', async () => {
    const cwd = await tempDir()
    const registry = new SkillRegistry({ warn: () => {} })
    registry.registerProvider(
      new BundledSkillProvider({
        sources: [
          内置('visible', '', '看得见'),
          内置('hidden-gen', 'disable-model-invocation: true\n', '生成器正文'),
        ],
      }),
    )
    const 面 = await 装配技能面(registry, cwd, undefined)
    expect(面.listing).toContain('visible')
    expect(面.listing).not.toContain('hidden-gen')
    expect(面.tool?.description).not.toContain('hidden-gen')

    const 结果 = await 面.tool!.run({ name: 'hidden-gen' })
    expect(结果.kind).toBe('success')
    expect(JSON.stringify(结果)).toContain('生成器正文')
  })

  it('[AC-3] disable-model-invocation: true 不进模型侧清单，显式按名仍能加载', async () => {
    const cwd = await tempDir()
    const registry = new SkillRegistry({ warn: () => {} })
    registry.registerProvider(
      new BundledSkillProvider({
        sources: [内置('run-skill-generator', 'disable-model-invocation: true\n', '生成 run 技能')],
      }),
    )

    const candidates = await registry.list({ cwd })
    expect(candidates.map((c) => c.name)).toContain('run-skill-generator') // 注册表不裁
    expect(模型可见的(candidates)).toHaveLength(0) // 模型侧清单裁掉
    expect(renderSkillListing(模型可见的(candidates))).toBeUndefined()

    const def = await registry.get('run-skill-generator', { cwd }) // 显式按名仍可加载
    expect(def?.content).toBe('生成 run 技能')
  })

})

describe('声明解析与开关取值', () => {
  it('缺省：模型可见 + 可斜杠', () => {
    expect(skillInvocationFlagsOf(undefined)).toEqual({ modelVisible: true, userInvocable: true })
  })

  it('坏值回落缺省（声明面按「坏形状当没写」）', () => {
    expect(skillInvocationFlagsOf({ 'disable-model-invocation': 'maybe' })).toEqual({
      modelVisible: true,
      userInvocable: true,
    })
  })

  it('DALUO_BUILTIN_SKILLS 关闭口径；内置表含 code-review（默认来源）', () => {
    // 关掉开关时装配方不会注册 provider，于是列表与未接入内置来源时逐字一致（装配侧判据在 cli/server 测试）。
    expect(内置技能开着({ DALUO_BUILTIN_SKILLS: '0' })).toBe(false)
    expect(内置技能开着({ DALUO_BUILTIN_SKILLS: 'off' })).toBe(false)
    expect(内置技能开着({})).toBe(true)
    expect(BUNDLED_SKILLS.map((s) => s.name)).toContain('code-review')
  })

  it('DALUO_BUILTIN_SKILLS 坏值 fail loud（不退化成「当没设」）', () => {
    expect(() => 内置技能开着({ DALUO_BUILTIN_SKILLS: 'maybe' })).toThrow(/非法/)
  })
})
