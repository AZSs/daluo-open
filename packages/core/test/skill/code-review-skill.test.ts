import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { BUNDLED_SKILLS, BundledSkillProvider } from '../../src/skill/bundled-provider.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import { 解析codeReview参数 } from '../../src/skill/hooks.ts'
import { createSkillTool } from '../../src/agent/tools/skill.ts'
import type { SkillFacts } from '../../src/skill/hooks.ts'

/**
 * 内置 `code-review`（`spec/code-review.md` AC-5..8）：正文有判据、参数段落由钩子拼。
 *
 * 这一组用例是**生产真实路径**：用默认 `BUNDLED_SKILLS` 加载，不往钩子表里塞测试钩子。
 */

async function 加载(args: string | undefined, facts: SkillFacts = { repoHost: 'github', agentTool: true }): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-cr-'))
  try {
    const registry = new SkillRegistry({ warn: () => {} })
    registry.registerProvider(new BundledSkillProvider())
    await registry.list({ cwd })
    const tool = createSkillTool({ registry, cwd, runtime: { facts } })
    const 结果 = await tool.run({ name: 'code-review', ...(args === undefined ? {} : { args }) })
    return JSON.stringify(结果)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

describe('内置正文（AC-5）', () => {
  it('[AC-5] 默认表含 code-review，正文带「能指明触发条件」的判据与 report_findings 要求', async () => {
    expect(BUNDLED_SKILLS.map((s) => s.name)).toContain('code-review')
    const 文本 = await 加载(undefined)
    expect(文本).toContain('哪个输入')
    expect(文本).toContain('report_findings')
    expect(文本).toContain('不要凑数')
  })
})

describe('--fix（AC-6）', () => {
  it('[AC-6] 给 --fix 出现「应用修复」段；不给则没有', async () => {
    const 有 = await 加载('--fix')
    expect(有).toContain('## 应用修复')
    const 无 = await 加载('')
    expect(无).not.toContain('## 应用修复')
  })
})

describe('托管方（AC-7）', () => {
  it('[AC-7] gitlab 用 glab、github 用 gh、unknown 要求先确认', async () => {
    const gitlab = await 加载('--comment', { repoHost: 'gitlab', agentTool: true })
    expect(gitlab).toContain('glab mr note')

    const github = await 加载('--comment', { repoHost: 'github', agentTool: true })
    expect(github).toContain('gh pr comment')

    const unknown = await 加载('--comment', { repoHost: 'unknown', agentTool: true })
    expect(unknown).toContain('无法从本地判断')
    expect(unknown).toContain('不要默认')
  })
})

describe('力度档（AC-8）', () => {
  it('[AC-8] 非法档点名告警并列出合法值，合法档只改段落', async () => {
    const 坏 = await 加载('--effort=ultra')
    expect(坏).toContain('unrecognized effort')
    expect(坏).toContain('low, medium, high, max')

    const 好 = await 加载('high')
    expect(好).toContain('力度档：**high**')
    expect(好).not.toContain('unrecognized')
  })

  it('解析：默认 medium；目标串保留；--fix/--comment 分开', () => {
    expect(解析codeReview参数('')).toMatchObject({ effort: 'medium', fix: false, comment: false })
    expect(解析codeReview参数('low --fix pr#42')).toMatchObject({ effort: 'low', fix: true, target: 'pr#42' })
    expect(解析codeReview参数('max --comment')).toMatchObject({ effort: 'max', comment: true })
  })
})
