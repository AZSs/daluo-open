import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach } from 'vitest'
import { vi } from 'vitest'

import {
  MAX_PROJECT_DOC_CHARS, loadProjectDocs, projectDocCandidates, projectDocsDisabled,
} from '../../src/agent/project-docs.ts'
import { assembleSystemPrompt, renderProjectDocsSection } from '../../src/agent/system-prompt.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { Context } from '@daluo/cordis'
import { join, sep } from 'node:path'

/**
 * 项目规范文件（spec/system-prompt.md 决策 6）。
 *
 * 为什么要这条能力：daluo 此前**完全不读** `AGENTS.md` / `CLAUDE.md` ⇒ 在一个有 26KB CLAUDE.md +
 * 多份 design-rule 的仓里，它会按自己的通用习惯改代码，而**项目的闸只查 build/test、不查规范**
 * （违规会静默通过）。上游都读（claudecode `src/utils/claudemd.ts`、codex 读 `AGENTS.md`）。
 *
 * 判据分三层：①纯函数（顺序/缺文件/截断/开关）；②渲染（出处 + 截断如实 + 强制措辞）；
 * ③**端到端**（真发出去的 system 里真的有它的内容——只有这一层能证明「模型真的看得到」）。
 */

const CWD = '/tmp/ws'
const HOME = '/tmp/home'

/** 造一个只认这几条路径的 read（不碰盘）。 */
function readerOf(files: Record<string, string>): (p: string) => string | null {
  return (p) => (p in files ? files[p]! : null)
}

describe('loadProjectDocs（纯函数）', () => {
  it('★ 读五份：用户级 → 团队两份 → 个人两份（越靠后越具体；个人覆盖团队）', () => {
    const read = readerOf({
      [join(HOME, '.claude', 'CLAUDE.md')]: '用户级偏好',
      [join(CWD, 'AGENTS.md')]: '项目 AGENTS 约定',
      [join(CWD, 'CLAUDE.md')]: '项目主规范',
      [join(CWD, 'AGENTS.local.md')]: '我的本机偏好',
      [join(CWD, 'CLAUDE.local.md')]: '我的另一份本机偏好',
    })
    const docs = loadProjectDocs({ cwd: CWD, home: HOME, read })
    expect(docs?.docs.map((d) => d.source))
      .toEqual(['user', 'project-agents', 'project-claude', 'project-agents-local', 'project-claude-local'])
    expect(docs?.docs.map((d) => d.content))
      .toEqual(['用户级偏好', '项目 AGENTS 约定', '项目主规范', '我的本机偏好', '我的另一份本机偏好'])
    // 顺序判据绑在「靠后的更具体」这条口径上：不只是数组顺序，也是注入文案里写明的优先级
    const cands = projectDocCandidates({ cwd: CWD, home: HOME })
    expect(cands.slice(0, 2).map((c) => c.source), 'Managed 恒在最前').toEqual(['managed', 'managed-rules'])
    expect(cands[2]?.source).toBe('user')
    // 同一目录内六处的顺序（只看 cwd 这一组；祖先链上的同名候选另测）
    const under = cands.filter((c) => c.path.startsWith(`${CWD}${sep}`)).map((c) => c.source)
    expect(under).toEqual([
      'project-agents', 'project-claude', 'project-dot-claude', 'project-rules',
      'project-agents-local', 'project-claude-local',
    ])
  })

  /**
   * `M-01`（2026-11-25）：`AGENTS.local.md` / `CLAUDE.local.md` 是**项目级个人规范**
   * （CC 用 `CLAUDE.local.md`、wave 用 `AGENTS.local.md`——真实仓里都可能出现，所以**两份都读**）。
   * 四条要钉住：① 位置在**团队两份之后**（个人覆盖团队：`local` 的语义）；
   * ② 渲染顺序 = 优先级（不只是数组顺序）；③ 注入文案说明它是**本机个人**的；④ 缺了零回归。
   */
  it('★ 只有 AGENTS.local.md / CLAUDE.local.md 时不报错，且标成本机个人规范', () => {
    const a = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({ [join(CWD, 'AGENTS.local.md')]: '我爱用 pnpm' }) })
    expect(a?.docs).toHaveLength(1)
    expect(a?.docs[0]?.source).toBe('project-agents-local')
    expect(renderProjectDocsSection(a!), '文案要说明是本机个人规范').toContain('本机')
    const b = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({ [join(CWD, 'CLAUDE.local.md')]: '别提交我的 TODO' }) })
    expect(b?.docs[0]?.source).toBe('project-claude-local')
  })

  it('★ 个人文件覆盖团队文件：同一件事在两处都写时，后注入的那份在后面（渲染顺序即优先级）', () => {
    const docs = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({
      [join(CWD, 'AGENTS.md')]: '用 npm',
      [join(CWD, 'AGENTS.local.md')]: '我本机用 pnpm',
    }) })
    const 渲染 = renderProjectDocsSection(docs!)
    expect(渲染.indexOf('用 npm')).toBeLessThan(渲染.indexOf('我本机用 pnpm'))
    expect(渲染).toContain('越靠后越具体')
  })

  it('★ 一个都没有 ⇒ undefined（零回归：不开这条就等于从前）', () => {
    expect(loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({}) })).toBeUndefined()
  })

  it('★ 只有项目 CLAUDE.md 时也读得到（单文件仓的常见形态）', () => {
    const docs = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({ [join(CWD, 'CLAUDE.md')]: '只有我' }) })
    expect(docs?.docs).toHaveLength(1)
    expect(docs?.docs[0]?.path).toBe(join(CWD, 'CLAUDE.md'))
  })

  it('空文件跳过（注入一个空节只占 token）', () => {
    const docs = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({ [join(CWD, 'AGENTS.md')]: '   \n\n' }) })
    expect(docs).toBeUndefined()
  })

  it('★ 超限**截断且如实报**（静默截断会让模型以为看全了规范）', () => {
    const huge = 'x'.repeat(MAX_PROJECT_DOC_CHARS + 500)
    const docs = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({ [join(CWD, 'CLAUDE.md')]: huge }) })
    const d = docs?.docs[0]
    expect(d?.truncated).toBe(true)
    expect(d?.content.length).toBe(MAX_PROJECT_DOC_CHARS)
    expect(d?.chars).toBe(MAX_PROJECT_DOC_CHARS + 500) // 原文大小仍如实
  })

  it('正好到上限不算截断（边界不误报）', () => {
    const exact = 'y'.repeat(MAX_PROJECT_DOC_CHARS)
    const d = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({ [join(CWD, 'CLAUDE.md')]: exact }) })?.docs[0]
    expect(d?.truncated).toBe(false)
  })

  it('★ read 抛错/返回 null ⇒ 当没有（一份规范读不了不该让会话起不来）', () => {
    const read = () => { throw new Error('EACCES') }
    expect(() => loadProjectDocs({ cwd: CWD, home: HOME, read })).not.toThrow()
    expect(loadProjectDocs({ cwd: CWD, home: HOME, read })).toBeUndefined()
  })

  it('★ DALUO_PROJECT_DOCS=off 关掉这条（对齐上游 CLAUDE_CODE_DISABLE_CLAUDE_MDS）', () => {
    const read = readerOf({ [join(CWD, 'CLAUDE.md')]: '不该被读到' })
    expect(projectDocsDisabled({ DALUO_PROJECT_DOCS: 'off' })).toBe(true)
    expect(projectDocsDisabled({ DALUO_PROJECT_DOCS: 'OFF' }), '大小写不敏感').toBe(true)
    expect(projectDocsDisabled({ DALUO_PROJECT_DOCS: 'on' })).toBe(false)
    expect(loadProjectDocs({ cwd: CWD, home: HOME, read, env: { DALUO_PROJECT_DOCS: 'off' } })).toBeUndefined()
    // 阴性对照：开关不是「任何值都关」——默认（没设）必须照读
    expect(loadProjectDocs({ cwd: CWD, home: HOME, read, env: {} })?.docs).toHaveLength(1)
  })
})

describe('静态 system 里的项目规范节', () => {
  const docs = {
    docs: [
      { path: join(CWD, 'AGENTS.md'), source: 'project-agents' as const, content: '本仓约定：提交前跑 npm run check', chars: 30, truncated: false },
      { path: join(CWD, 'CLAUDE.md'), source: 'project-claude' as const, content: '主规范', chars: 12, truncated: true },
    ],
  }

  it('★ 带出处（绝对路径）+ 强制措辞 + 优先级口径', () => {
    const s = assembleSystemPrompt({ projectDocs: docs })
    expect(s).toContain('项目规范')
    expect(s, '要说明它优先于通用习惯').toContain('优先于你的通用习惯')
    expect(s, '要说明越靠后越具体（两份并存很常见）').toContain('越靠后越具体')
    expect(s).toContain(join(CWD, 'AGENTS.md'))
    expect(s).toContain('本仓约定：提交前跑 npm run check')
  })

  it('★ 截断的那份要如实说明（并指路去读原文）', () => {
    const s = assembleSystemPrompt({ projectDocs: docs })
    expect(s).toContain('已截断')
    expect(s, '要报**原文**多大（不是截断后多大）').toContain('原文 12 字符')
    expect(s, '要给出继续读的办法').toContain('read')
  })

  it('没传 projectDocs ⇒ 这段不出现（零回归）', () => {
    expect(assembleSystemPrompt({})).not.toContain('项目规范')
  })
})

/**
 * 端到端：**真发出去的那一份请求**里到底有没有规范——只有这一层能证明「模型真的看得到」。
 * 手法同 `git-status-seam.test.ts`（mock LLM 记录真请求体）。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 记录请求里 system 的 mock LLM。 */
function recordingLlm(): { llm: LlmClient; systems: string[] } {
  const systems: string[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    const sys = body.messages.find((m: { role: string }) => m.role === 'system')
    systems.push(sys?.content ?? '')
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), systems }
}

describe('端到端：真发出去的 system 里有项目规范', () => {
  it('★ 传了 projectDocs ⇒ 请求的 system 里带出处与正文', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-pd-'))
    dirs.push(dir)
    const decision = new Context()
    const { llm, systems } = recordingLlm()
    try {
      await new AgentRunner().run({
        prompt: '你好', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
        env: { cwd: dir },
        projectDocs: {
          docs: [{ path: join(dir, 'CLAUDE.md'), source: 'project-claude', content: '本仓铁律：不许 --no-verify', chars: 20, truncated: false }],
        },
      })
      expect(systems[0], '规范必须真发出去').toContain('本仓铁律：不许 --no-verify')
      expect(systems[0]).toContain(join(dir, 'CLAUDE.md'))
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('★ 阴性对照：不传 ⇒ system 里没有（不是「无条件往 system 里塞东西」）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-pd-'))
    dirs.push(dir)
    const decision = new Context()
    const { llm, systems } = recordingLlm()
    try {
      await new AgentRunner().run({ prompt: '你好', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision, env: { cwd: dir } })
      expect(systems[0]).not.toContain('项目规范')
    } finally {
      await decision.fiber.dispose()
    }
  })
})

/**
 * **零回归的准确口径**（2026-11-25 第一轮独立审查抓到 spec 写了反话）：
 * 「零回归」说的是**加载结果**——没有 `.local.md` 时读到的 docs 与从前逐字一样；
 * **不是**渲染文案逐字一样（本次确实多了一句，带项目规范的现存会话静态前缀会变一次）。
 * 这条判据把两者分开钉住，免得下次照着旧 spec 写错判据。
 */
describe('M-01 的零回归口径（加载等价 ≠ 文案不变）', () => {
  it('★ 只有团队两份时，加载结果与三处时代的期望逐字一致', () => {
    const docs = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({
      [join(CWD, 'AGENTS.md')]: '项目 AGENTS 约定',
      [join(CWD, 'CLAUDE.md')]: '项目主规范',
    }) })
    expect(docs?.docs.map((d) => d.source)).toEqual(['project-agents', 'project-claude'])
    expect(docs?.docs.map((d) => d.content)).toEqual(['项目 AGENTS 约定', '项目主规范'])
  })

  it('★ 只有团队文件 ⇒ 渲染文案与从前**逐字一致**（条件渲染：不白让前缀变一次）', () => {
    const docs = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({ [join(CWD, 'AGENTS.md')]: 'x' }) })
    const 渲染 = renderProjectDocsSection(docs!)
    expect(渲染, '没有个人文件时不许出现 .local.md 那句').not.toContain('.local.md')
    expect(渲染).toContain('用户级 → 项目 AGENTS.md → 项目 CLAUDE.md')
  })

  it('★ 有个人文件时，文案给出**完整五步顺序**并说明是本机个人规范', () => {
    const docs = loadProjectDocs({ cwd: CWD, home: HOME, read: readerOf({
      [join(CWD, 'AGENTS.md')]: 'x',
      [join(CWD, 'CLAUDE.local.md')]: '我的偏好',
    }) })
    const 渲染 = renderProjectDocsSection(docs!)
    expect(渲染, '五步顺序要写全（不靠模型猜）').toContain('AGENTS.local.md → 项目 CLAUDE.local.md')
    expect(渲染).toContain('本机')
    expect(渲染).toContain('不进 git')
    expect(渲染).toContain('别在给别人看的产物里引用')
  })
})
