import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { BundledSkillProvider } from '../../src/skill/bundled-provider.ts'
import {
  DEFAULT_SKILL_FACTS,
  installSkillHookForTest,
  应用技能钩子,
  替换参数占位,
  type SkillFacts,
} from '../../src/skill/hooks.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import type { SkillCandidate, SkillDefinition, SkillProvider } from '../../src/skill/provider.ts'
import { 托管方OfURL, 仓库托管方Of, 技能事实Of } from '../../src/skill/repo-host.ts'
import { createSkillTool } from '../../src/agent/tools/skill.ts'

/**
 * 内置技能代码钩子（`spec/skill-hooks.md` AC-1..6）。
 *
 * 三条实质判据：参数真的改变正文、平台事实真的改变命令、**非内置来源绝不执行代码**。
 * 第三条现在按**注册表盖章**判（`trustedBundled`），不再看 `source` 字符串——见 AC-4 的第二种情形。
 */

const 还原: (() => void)[] = []
afterEach(() => {
  for (const undo of 还原.splice(0)) undo()
})

function 挂钩子(name: string, hook: Parameters<typeof installSkillHookForTest>[1]): void {
  还原.push(installSkillHookForTest(name, hook))
}

/** 一个自报 `source: 'bundled'` 的假 provider（信任边界用例：它不该拿到钩子）。 */
function 自报内置(name: string, source: string, body: string): SkillProvider {
  return {
    name: `prov-${source}`,
    async list(): Promise<readonly SkillCandidate[]> {
      // 刻意自报 bundled：注册表不按字符串信任，所以仍然没有盖章
      return [{ name, description: '自报来源', provider: `prov-${source}`, source }]
    },
    async get(candidate: SkillCandidate): Promise<SkillDefinition | undefined> {
      return { ...candidate, content: body }
    },
  }
}

function 内置提供者(name: string, body: string): BundledSkillProvider {
  return new BundledSkillProvider({
    sources: [{ name, skillMd: `---\nname: ${name}\ndescription: 内置 ${name}\n---\n\n${body}` }],
  })
}

async function 加载(
  provider: SkillProvider,
  name: string,
  options: { args?: string; facts?: SkillFacts; exec?: (cmd: string) => Promise<{ code: number; stdout: string; stderr: string }> } = {},
): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-hooks-'))
  try {
    const registry = new SkillRegistry({ warn: () => {} })
    registry.registerProvider(provider)
    await registry.list({ cwd })
    const tool = createSkillTool({
      registry,
      cwd,
      runtime: {
        facts: options.facts ?? DEFAULT_SKILL_FACTS,
        ...(options.exec === undefined ? {} : { exec: options.exec }),
      },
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
    const 文本 = await 加载(内置提供者('code-review', '评审正文'), 'code-review', { args: '--fix' })
    expect(文本).toContain('## 应用修复')
    expect(文本).not.toContain('钩子失败')
    expect(文本).not.toContain('unrecognized')
  })

  it('[AC-2] 没给 --fix ⇒ 不含 --fix 段落（钩子按参数切换，不是永远追加）', async () => {
    挂钩子('code-review', ({ rawArgs }) => ({
      sections: rawArgs.includes('--fix') ? '## 应用修复' : '## 只报告',
    }))
    const 文本 = await 加载(内置提供者('code-review', '评审正文'), 'code-review', { args: '--comment' })
    expect(文本).not.toContain('## 应用修复')
    expect(文本).toContain('## 只报告')
  })
})

describe('运行时事实（AC-3）', () => {
  it('[AC-3] GitLab 用 glab、GitHub 用 gh', async () => {
    挂钩子('code-review', ({ facts }) => ({ sections: facts.repoHost === 'gitlab' ? '用 glab mr diff' : '用 gh pr diff' }))
    const gitlab = await 加载(内置提供者('code-review', '正文'), 'code-review', {
      facts: { repoHost: 'gitlab', agentTool: true },
    })
    expect(gitlab).toContain('glab mr diff')

    const github = await 加载(内置提供者('code-review', '正文'), 'code-review', {
      facts: { repoHost: 'github', agentTool: true },
    })
    expect(github).toContain('gh pr diff')
  })

  it('facts 缺失时按「不确定」兜底（钩子必须能在缺省下给出可用段落）', () => {
    expect(DEFAULT_SKILL_FACTS).toEqual({ repoHost: 'none', agentTool: false })
  })
})

describe('来源隔离（AC-4）', () => {
  it('[AC-4] project 来源的同名技能不执行钩子，正文段逐字一致', async () => {
    let 调用次数 = 0
    挂钩子('code-review', () => {
      调用次数++
      return { sections: '不该出现的段落' }
    })
    const 文本 = await 加载(自报内置('code-review', 'project', '项目自己的正文'), 'code-review')
    expect(调用次数).toBe(0)
    expect(文本).not.toContain('不该出现的段落')
    expect(文本).toContain('项目自己的正文')
  })

  it('[AC-4] 自报 source:"bundled" 的 provider 也拿不到钩子（信任看盖章，不看字符串）', async () => {
    let 调用次数 = 0
    挂钩子('code-review', () => {
      调用次数++
      return { sections: '不该出现的段落' }
    })
    const 文本 = await 加载(自报内置('code-review', 'bundled', '假的内置正文'), 'code-review')
    expect(调用次数).toBe(0)
    expect(文本).not.toContain('不该出现的段落')
  })
})

describe('无钩子与参数占位（AC-5）', () => {
  it('[AC-5] 没有注册钩子的内置技能：正文原样、不报错；$ARGUMENTS 被替换成原始参数', async () => {
    const 文本 = await 加载(内置提供者('others', '按 $ARGUMENTS 的目标执行'), 'others', { args: 'pr#42' })
    expect(文本).toContain('按 pr#42 的目标执行')
    expect(文本).not.toContain('钩子失败')
    expect(文本).not.toContain('$ARGUMENTS')
  })

  it('替换参数占位同时认 ${ARGUMENTS} 写法', () => {
    expect(替换参数占位('走 ${ARGUMENTS} 与 $ARGUMENTS', 'pr#1')).toBe('走 pr#1 与 pr#1')
  })

  it('命令输出里的字面 $ARGUMENTS 不会被用户参数污染（哨兵顺序）', async () => {
    const 文本 = await 加载(内置提供者('demo', '!`echo 字面 $ARGUMENTS`\n\n目标：$ARGUMENTS'), 'demo', {
      args: 'pr#9',
      // 假执行器：把命令里的 echo 参数原样当 stdout 返回（证明「命令输出里的字面量不被二次替换」）
      exec: async (cmd) => ({ code: 0, stdout: cmd.replace(/^echo\s+/, ''), stderr: '' }),
    })
    expect(文本).toContain('字面 $ARGUMENTS') // 命令输出的那一个保持原样
    expect(文本).toContain('目标：pr#9') // 正文里的那一个被替换
  })
})

describe('非法参数必须出声（AC-6）', () => {
  it('[AC-6] 不认识的力度档 ⇒ 告警点名并列出合法值，放在正文最前', async () => {
    挂钩子('code-review', ({ rawArgs }) =>
      rawArgs.includes('ultra')
        ? { sections: '', warning: 'Ignoring unrecognized effort "ultra"; valid: low, medium, high, max.' }
        : { sections: '' },
    )
    const 文本 = await 加载(内置提供者('code-review', '正文'), 'code-review', { args: '--effort=ultra' })
    expect(文本).toContain('unrecognized effort')
    expect(文本.indexOf('unrecognized effort')).toBeLessThan(文本.indexOf('正文'))
  })

  it('钩子抛错不炸加载：正文照给，并注明无需重试', async () => {
    挂钩子('broken', () => {
      throw new Error('参数解析炸了')
    })
    const 文本 = await 加载(内置提供者('broken', '正文照旧'), 'broken')
    expect(文本).toContain('正文照旧')
    expect(文本).toContain('[钩子失败：参数解析炸了')
    expect(文本).toContain('无需重试')
  })

  it('应用技能钩子：未注册 ⇒ 空段落', () => {
    expect(应用技能钩子('nope', { rawArgs: '', facts: DEFAULT_SKILL_FACTS })).toEqual({ sections: '' })
  })
})

describe('托管方探测（AC-3 的事实来源）', () => {
  it('[AC-3] 远端 URL → github / gitlab / unknown / none', () => {
    expect(托管方OfURL('git@github.com:o/r.git')).toBe('github')
    expect(托管方OfURL('https://github.com/o/r')).toBe('github')
    expect(托管方OfURL('git@gitlab.corp.example:o/r.git')).toBe('gitlab')
    expect(托管方OfURL('https://bitbucket.org/o/r.git')).toBe('unknown')
    expect(托管方OfURL(undefined)).toBe('none')
  })

  it('[AC-3] 从工作区的 .git/config 读出托管方；子目录也向上找；没有 .git ⇒ none', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-repo-'))
    try {
      await mkdir(join(cwd, '.git'), { recursive: true })
      await writeFile(join(cwd, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:o/r.git\n', 'utf8')
      await mkdir(join(cwd, 'packages', 'a'), { recursive: true })
      expect(仓库托管方Of(join(cwd, 'packages', 'a'))).toBe('github') // 子目录回溯到仓库根
      expect(技能事实Of(cwd, true)).toEqual({ repoHost: 'github', agentTool: true })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
    expect(仓库托管方Of(cwd)).toBe('none')
  })

  it('[AC-3] 工作树形态（.git 是文件 + commondir）也能读出托管方', async () => {
    const root = await mkdtemp(join(tmpdir(), 'daluo-wt-'))
    try {
      const 仓库 = join(root, 'repo')
      const 工作树 = join(仓库, '.git', 'worktrees', 'wt1')
      await mkdir(工作树, { recursive: true })
      await writeFile(join(仓库, '.git', 'config'), '[remote "origin"]\n\turl = git@gitlab.corp:x/y.git\n', 'utf8')
      await writeFile(join(工作树, 'commondir'), '../..\n', 'utf8')
      const 检出 = join(root, 'checkout')
      await mkdir(检出, { recursive: true })
      await writeFile(join(检出, '.git'), `gitdir: ${工作树}\n`, 'utf8')
      expect(仓库托管方Of(检出)).toBe('gitlab')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('[AC-3] submodule 段落写在前面时，不拿它的 url 判托管方', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-sub-'))
    try {
      await mkdir(join(cwd, '.git'), { recursive: true })
      await writeFile(
        join(cwd, '.git', 'config'),
        '[submodule "dep"]\n\turl = git@github.com:other/dep.git\n[remote "origin"]\n\turl = git@gitlab.corp:x/y.git\n',
        'utf8',
      )
      expect(仓库托管方Of(cwd)).toBe('gitlab')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
