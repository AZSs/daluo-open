import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createSkillTool, renderSkillListing, SKILL_TOOL_NAME } from '../../src/agent/tools/skill.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import { FileSystemSkillProvider } from '../../src/skill/fs-provider.ts'
import type { SkillCandidate } from '../../src/skill/provider.ts'

/**
 * skill 工具（spec/skill.md）：只依赖 SkillRegistry——来源（文件系统/远程/MCP）对工具透明。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-st-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function registryWith(cwd: string, name: string, content: string): Promise<SkillRegistry> {
  await mkdir(join(cwd, '.daluo', 'skills', name), { recursive: true })
  await writeFile(join(cwd, '.daluo', 'skills', name, 'SKILL.md'), content, 'utf8')
  const reg = new SkillRegistry({ warn: () => undefined })
  reg.registerProvider(new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') }))
  await reg.list({ cwd })
  return reg
}

function candidate(name: string, description: string): SkillCandidate {
  return { name, description, provider: 'p', source: 's' }
}

describe('renderSkillListing（阶段一）', () => {
  it('列出 name 与 description，不含正文', () => {
    const text = renderSkillListing([candidate('code-review', '代码审查：检查风格与缺陷')])
    expect(text).toContain('code-review')
    expect(text).toContain('检查风格与缺陷')
  })

  it('空列表 → undefined（不注入空块）', () => {
    expect(renderSkillListing([])).toBeUndefined()
  })

  it('长描述截断（防单个技能撑爆 listing 预算）', () => {
    const text = renderSkillListing([candidate('x', 'a'.repeat(500))])!
    expect(text.length).toBeLessThan(400)
    expect(text).toContain('…')
  })
})

describe('skill 工具（阶段二）', () => {
  it('调 skill({name}) → 加载正文（走 registry，工具不知来源）', async () => {
    const cwd = await tempDir()
    const reg = await registryWith(cwd, 'demo', '---\nname: demo\ndescription: 示例\n---\n完整指令正文')
    const tool = createSkillTool({ registry: reg, cwd })

    const out = await tool.run({ name: 'demo' })
    expect(out.kind).toBe('success')
    expect(String(out.kind === 'success' ? out.output : '')).toContain('完整指令正文')
  })

  it('返回值含技能目录（模型据此按相对路径读附带脚本）', async () => {
    const cwd = await tempDir()
    const reg = await registryWith(cwd, 's', '---\nname: s\ndescription: d\n---\n跑 scripts/run.py')
    const tool = createSkillTool({ registry: reg, cwd })

    const output = String((await tool.run({ name: 's' }) as { output: string }).output)
    expect(output).toContain(join(cwd, '.daluo', 'skills', 's')) // resourceBase
    expect(output).toContain('scripts/run.py')
  })

  it('未知技能名 → error（不静默返回空）', async () => {
    const cwd = await tempDir()
    const reg = await registryWith(cwd, 'demo', '---\nname: demo\ndescription: d\n---\n正文')
    const tool = createSkillTool({ registry: reg, cwd })

    const out = await tool.run({ name: 'nope' })
    expect(out.kind).toBe('error')
    expect(String((out as { message: string }).message)).toContain('nope')
  })

  it('缺 name → error', async () => {
    const cwd = await tempDir()
    const reg = await registryWith(cwd, 'demo', '---\nname: demo\ndescription: d\n---\n正文')
    expect(await createSkillTool({ registry: reg, cwd }).run({})).toMatchObject({ kind: 'error' })
  })

  it('工具元数据：只读 + capability=skill（触发行为指引装配）', async () => {
    const cwd = await tempDir()
    const reg = await registryWith(cwd, 'demo', '---\nname: demo\ndescription: d\n---\n正文')
    const tool = createSkillTool({ registry: reg, cwd })
    expect(tool.name).toBe(SKILL_TOOL_NAME)
    expect(tool.readOnly).toBe(true)
    expect(tool.capability).toBe('skill')
  })

  it('description 含可用技能名（模型据此知道能调什么）', async () => {
    const cwd = await tempDir()
    const reg = await registryWith(cwd, 'alpha', '---\nname: alpha\ndescription: a\n---\n正文')
    expect(createSkillTool({ registry: reg, cwd }).description).toContain('alpha')
  })
})
