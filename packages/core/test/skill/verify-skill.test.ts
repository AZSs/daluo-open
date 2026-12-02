import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { BundledSkillProvider } from '../../src/skill/bundled-provider.ts'
import { 模型可见的 } from '../../src/skill/invocation-flags.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import { createSkillTool } from '../../src/agent/tools/skill.ts'

/**
 * 内置 `verify` / `run-skill-generator`（`spec/verify.md` AC-1/2/3/5/6）。
 *
 * 判据的实质：验证知识**必须以运行时观察为准**（不是跑测试）、第一次要沉淀项目技能、
 * 生成器默认不对模型可见。
 */

async function 建注册表(): Promise<{ registry: SkillRegistry; cwd: string }> {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-verify-'))
  const registry = new SkillRegistry({ warn: () => {} })
  registry.registerProvider(new BundledSkillProvider())
  await registry.list({ cwd })
  return { registry, cwd }
}

describe('verify 正文（AC-1 / AC-2 / AC-3）', () => {
  it('[AC-1] 默认表含 verify，来源 bundled，正文覆盖终端/浏览器/桌面三类面', async () => {
    const { registry, cwd } = await 建注册表()
    try {
      const 候选 = (await registry.list({ cwd })).find((c) => c.name === 'verify')
      expect(候选?.source).toBe('bundled')
      const def = await registry.get('verify', { cwd })
      expect(def?.content).toContain('终端')
      expect(def?.content).toContain('浏览器')
      expect(def?.content).toContain('桌面')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('[AC-2] 正文明确禁止拿跑测试/类型检查当验证', async () => {
    const { registry, cwd } = await 建注册表()
    try {
      const def = await registry.get('verify', { cwd })
      expect(def?.content).toContain('不要跑测试')
      expect(def?.content).toContain('类型检查')
      expect(def?.content).toContain('证明不了这次改动生效')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('[AC-3] 正文要求第一次验证沉淀 .daluo/skills/verifier-<scope>/SKILL.md', async () => {
    const { registry, cwd } = await 建注册表()
    try {
      const def = await registry.get('verify', { cwd })
      expect(def?.content).toContain('.daluo/skills/verifier-')
      expect(def?.content).toContain('复用')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})

describe('run-skill-generator（AC-5 / AC-6）', () => {
  it('[AC-5] 默认不在模型侧清单，但显式按名仍能加载', async () => {
    const { registry, cwd } = await 建注册表()
    try {
      const 全部 = await registry.list({ cwd })
      expect(全部.map((c) => c.name)).toContain('run-skill-generator')
      expect(模型可见的(全部).map((c) => c.name)).not.toContain('run-skill-generator')

      const tool = createSkillTool({ registry, cwd })
      const 结果 = await tool.run({ name: 'run-skill-generator' })
      expect(结果.kind).toBe('success')
      if (结果.kind === 'success') expect(String(结果.output)).toContain('Run Skill Generator')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('[AC-6] 正文要求 driver 脚本 + 干净机器启动并驱动', async () => {
    const { registry, cwd } = await 建注册表()
    try {
      const def = await registry.get('run-skill-generator', { cwd })
      expect(def?.content).toContain('driver.mjs')
      expect(def?.content).toContain('干净机器')
      expect(def?.content).toContain('驱动')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
