import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { BundledSkillProvider } from '../../src/skill/bundled-provider.ts'
import {
  BUILTIN_SKILL_HOOKS,
  DEFAULT_SKILL_FACTS,
  应用技能钩子,
  替换参数占位,
  type SkillFacts,
} from '../../src/skill/hooks.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import { 托管方OfURL, 仓库托管方Of, 技能事实Of } from '../../src/skill/repo-host.ts'
import type { SkillCandidate, SkillDefinition, SkillProvider } from '../../src/skill/provider.ts'
import { createSkillTool } from '../../src/agent/tools/skill.ts'

/**
 * 内置技能代码钩子（`spec/skill-hooks.md` AC-1..6）。
 *
 * 三条实质判据：参数真的改变正文、平台事实真的改变命令、**非内置来源绝不执行代码**。
 */

const 临时钩子: string[] = []
afterEach(() => {
  for (const name of 临时钩子.splice(0)) delete BUILTIN_SKILL_HOOKS[name]
})

function 挂钩子(name: string, hook: (typeof BUILTIN_SKILL_HOOKS)[string]): void {
  BUILTIN_SKILL_HOOKS[name] = hook
  临时钩子.push(name)
}

/** 一个最小 provider：可控 source（测「只有 bundled 才执行钩子」）。 */
function 固定来源(name: string, source: string, body: string): SkillProvider {
  return {
    name: `prov-${source}`,
    async list(): Promise<readonly SkillCandidate[]> {
      return [{ name, description: `${source} 的技能`, provider: `prov-${source}`, source }]
    },
    async get(candidate: SkillCandidate): Promise<SkillDefinition | undefined> {
      return { ...candidate, content: body }
    },
  }
}

async function 加载(
  provider: SkillProvider,
  name: string,
  options: { args?: string; facts?: SkillFacts } = {},
): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-hooks-'))
  try {
    const registry = new SkillRegistry({ warn: () => {} })
    registry.registerProvider(provider)
    await registry.list({ cwd })
    const tool = createSkillTool({
      registry,
      cwd,
      ...(options.facts === undefined ? {} : { runtime: { facts: options.facts } }),
    })
    const 结果 = await tool.run({ name, ...(options.args === undefined ? {} : { args: options.args }) })
    return JSON.stringify(结果)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

describe('参数分支（AC-1 / AC-2）', () => {
  it('[AC-1] 给了 --fix ⇒ 正文追加钩子的 --fix 段落，且没有告警', async () => {
    挂钩子('code-review', ({ rawArgs }) => ({
      sections: rawArgs.includes('--fix') ? '## 应用修复\n改完再报告。' : '## 只报告',
    }))
    const 文本 = await 加载(固定来源('code-review', 'bundled', '评审正文'), 'code-review', { args: '--fix' })
    expect(文本).toContain('## 应用修复')
    expect(文本).not.toContain('钩子失败')
  })

  it('[AC-2] 没给 --fix ⇒ 不含 --fix 段落（钩子按参数切换，不是永远追加）', async () => {
    挂钩子('code-review', ({ rawArgs }) => ({
      sections: rawArgs.includes('--fix') ? '## 应用修复' : '## 只报告',
    }))
    const 文本 = await 加载(固定来源('code-review', 'bundled', '评审正文'), 'code-review', { args: '--comment' })
    expect(文本).not.toContain('## 应用修复')
    expect(文本).toContain('## 只报告')
  })
})

describe('运行时事实（AC-3）', () => {
  it('[AC-3] GitLab 用 glab、GitHub 用 gh', async () => {
    挂钩子('code-review', ({ facts }) => ({ sections: facts.repoHost === 'gitlab' ? '用 glab mr diff' : '用 gh pr diff' }))
    const gitlab = await 加载(固定来源('code-review', 'bundled', '正文'), 'code-review', { facts: { repoHost: 'gitlab', agentTool: true } })
    expect(gitlab).toContain('glab mr diff')

    const github = await 加载(固定来源('code-review', 'bundled', '正文'), 'code-review', { facts: { repoHost: 'github', agentTool: true } })
    expect(github).toContain('gh pr diff')
  })

  it('facts 缺失时按「不确定」兜底（钩子必须能在缺省下给出可用段落）', () => {
    expect(DEFAULT_SKILL_FACTS).toEqual({ repoHost: 'none', agentTool: false })
  })
})

describe('来源隔离（AC-4）', () => {
  it('[AC-4] project 来源的同名技能不执行钩子，输出与正文逐字一致', async () => {
    let 调用次数 = 0
    挂钩子('code-review', () => {
      调用次数++
      return { sections: '不该出现的段落' }
    })
    const 文本 = await 加载(固定来源('code-review', 'project', '项目自己的正文'), 'code-review')
    expect(调用次数).toBe(0)
    expect(文本).not.toContain('不该出现的段落')
    expect(文本).toContain('项目自己的正文')
  })
})

describe('无钩子与参数占位（AC-5）', () => {
  it('[AC-5] 没有注册钩子的内置技能：正文原样、不报错；$ARGUMENTS 被替换成原始参数', async () => {
    const 文本 = await 加载(固定来源('others', 'bundled', '按 $ARGUMENTS 的目标执行'), 'others', { args: 'pr#42' })
    expect(文本).toContain('按 pr#42 的目标执行')
    expect(文本).not.toContain('钩子失败')
    expect(文本).not.toContain('$ARGUMENTS')
  })

  it('替换参数占位同时认 ${ARGUMENTS} 写法', () => {
    expect(替换参数占位('走 ${ARGUMENTS} 与 $ARGUMENTS', 'pr#1')).toBe('走 pr#1 与 pr#1')
  })
})

describe('非法参数必须出声（AC-6）', () => {
  it('[AC-6] 不认识的力度档 ⇒ 告警点名并列出合法值，放在正文最前', async () => {
    挂钩子('code-review', ({ rawArgs }) =>
      rawArgs.includes('ultra')
        ? { sections: '', warning: 'Ignoring unrecognized effort "ultra"; valid: low, medium, high, max.' }
        : { sections: '' },
    )
    const 文本 = await 加载(固定来源('code-review', 'bundled', '正文'), 'code-review', { args: '--effort=ultra' })
    expect(文本).toContain('unrecognized effort')
    expect(文本.indexOf('unrecognized effort')).toBeLessThan(文本.indexOf('正文'))
  })

  it('钩子抛错不炸加载：正文照给并附 [钩子失败：…]', async () => {
    挂钩子('broken', () => {
      throw new Error('参数解析炸了')
    })
    const 文本 = await 加载(固定来源('broken', 'bundled', '正文照旧'), 'broken')
    expect(文本).toContain('正文照旧')
    expect(文本).toContain('[钩子失败：参数解析炸了]')
  })

  it('应用技能钩子：未注册 ⇒ 空段落', () => {
    expect(应用技能钩子('nope', { rawArgs: '', facts: DEFAULT_SKILL_FACTS })).toEqual({ sections: '' })
  })
})

describe('托管方探测（AC-3 的事实来源）', () => {
  it('[AC-3] 远端 URL → github / gitlab / none', () => {
    expect(托管方OfURL('git@github.com:o/r.git')).toBe('github')
    expect(托管方OfURL('https://github.com/o/r')).toBe('github')
    expect(托管方OfURL('git@gitlab.corp.example:o/r.git')).toBe('gitlab')
    expect(托管方OfURL('https://gitlab.com/o/r.git')).toBe('gitlab')
    expect(托管方OfURL(undefined)).toBe('none')
  })

  it('[AC-3] 从工作区的 .git/config 读出托管方；没有 .git ⇒ none', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-repo-'))
    try {
      await mkdir(join(cwd, '.git'), { recursive: true })
      await writeFile(
        join(cwd, '.git', 'config'),
        '[remote "origin"]\n\turl = git@github.com:o/r.git\n',
        'utf8',
      )
      expect(仓库托管方Of(cwd)).toBe('github')
      expect(技能事实Of(cwd, true)).toEqual({ repoHost: 'github', agentTool: true })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
    expect(仓库托管方Of(cwd)).toBe('none') // 目录已删 = 没仓库
  })
})
