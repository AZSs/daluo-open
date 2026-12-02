import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { buildContextBlock } from '../../src/agent/context-block.ts'
import { assembleSystemPrompt } from '../../src/agent/system-prompt.ts'
import { 装配技能面, createSkillTool, MAX_SKILL_LISTING_CHARS, renderSkillListing, SKILL_TOOL_NAME } from '../../src/agent/tools/skill.ts'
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

/** 一个根下建多个技能（正文里带各自的名字，判据据此区分加载到的是哪一个）。 */
async function registryWithMany(cwd: string, ...names: string[]): Promise<SkillRegistry> {
  for (const name of names) {
    await mkdir(join(cwd, '.daluo', 'skills', name), { recursive: true })
    await writeFile(
      join(cwd, '.daluo', 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} 的描述\n---\n${name} 的正文\n`,
    )
  }
  const reg = new SkillRegistry({ warn: () => undefined })
  reg.registerProvider(new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') }))
  await reg.list({ cwd })
  return reg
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

  it('★ 超总预算 ⇒ **按行**截断并报出未列条数（半截名字比少列几个更坏）', () => {
    // 30 条 × 约 220 字符 ≫ 3600：真实场景（用户开发机 30 个技能）的最小复现
    const 三十 = Array.from({ length: 30 }, (_, i) => candidate(`sk-${String(i).padStart(2, '0')}`, '描述'.repeat(100)))
    const text = renderSkillListing(三十)!
    expect(text.length).toBeLessThanOrEqual(MAX_SKILL_LISTING_CHARS)
    // 每一行要么是完整的技能行，要么是那句尾巴——不许出现被切掉一半的 `- sk-1`
    for (const line of text.split('\n').slice(1)) {
      expect(line === '…' || line.startsWith('- sk-') || line.startsWith('…另有 '), line).toBe(true)
      if (line.startsWith('- sk-')) expect(line, '技能行必须带完整 name 与冒号').toMatch(/^- sk-\d\d: /)
    }
    // 说清丢了几条（不说 = 模型以为这就是全部）
    const 列出 = text.split('\n').filter((l) => l.startsWith('- sk-')).length
    expect(text).toContain(`…另有 ${30 - 列出} 个技能未列出`)
    expect(列出).toBeGreaterThan(0)
    expect(列出).toBeLessThan(30)
  })

  it('★ 预算够时一个字不多（11 条真实规模不出现「另有」）；块级 4000 兜底不再对技能块生效', () => {
    const 十一 = Array.from({ length: 11 }, (_, i) => candidate(`sk-${i}`, '一句话描述'))
    const text = renderSkillListing(十一)!
    expect(text).not.toContain('另有')
    // 端到端：这份 listing 进 `[context:skill]` 块后**不触发**整块硬切（那是会切在半行上的那层）
    const 块 = buildContextBlock([{ kind: 'skill', text }])!
    expect(块).not.toContain('附加上下文已截断')
    expect(块).toContain('sk-10')
  })
})

describe('装配技能面（发现 + 档白名单 + 造工具，三个出口同源）', () => {
  it('★ `[]` 不扫描：list 都不该调用（插件 200 条 × 256KB 的扫描是白付）', async () => {
    let called = 0
    const 假 = {
      list: async () => { called += 1; return [] },
    } as unknown as SkillRegistry
    const r = await 装配技能面(假, process.cwd(), [])
    expect(r).toEqual({ candidates: [] })
    expect(called).toBe(0)
  })

  it('★ 三态：省略 ⇒ 全量且工具在；`[]` ⇒ 一条候选都没有、**不造工具**；数组 ⇒ 只留名单内', async () => {
    const cwd = await tempDir()
    const reg = await registryWithMany(cwd, 'a', 'b')

    const 省略 = await 装配技能面(reg, cwd, undefined)
    expect(省略.candidates.map((c) => c.name), '省略 = 全量').toEqual(['a', 'b'])
    expect(省略.tool, '有候选 ⇒ 工具在').toBeDefined()
    expect(省略.listing).toContain('- a:')

    // `[]` 与省略必须分开：写成 `allowlist?.length > 0 ? filter : 全量` 就把两者抹平了
    const 清空 = await 装配技能面(reg, cwd, [])
    expect(清空.candidates, '`[]` = 这个档没有技能面').toEqual([])
    expect(清空.tool, '`[]` ⇒ 不注册工具（模型看不到入口）').toBeUndefined()
    expect(清空.listing, 'listing 也不注入').toBeUndefined()

    const 收窄 = await 装配技能面(reg, cwd, ['b'])
    expect(收窄.candidates.map((c) => c.name)).toEqual(['b'])
    expect(收窄.tool?.description, 'description 跟着收（同源于过滤后的候选）').toContain('可用技能：b。')
    expect(收窄.listing, 'listing 跟着收').not.toContain('- a:')
  })

  it('没有注册表 ⇒ 空技能面（不抛；宿主没配技能就是没有技能）', async () => {
    expect(await 装配技能面(undefined, process.cwd(), undefined)).toEqual({ candidates: [] })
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

  it('返回值含技能目录（模型据此读附带脚本）——且**不说**相对路径相对该目录', async () => {
    const cwd = await tempDir()
    const reg = await registryWith(cwd, 's', '---\nname: s\ndescription: d\n---\n跑 scripts/run.py')
    const tool = createSkillTool({ registry: reg, cwd })

    const output = String((await tool.run({ name: 's' }) as { output: string }).output)
    expect(output).toContain(join(cwd, '.daluo', 'skills', 's')) // resourceBase
    expect(output).toContain('scripts/run.py')
    // ★ 头里给的必须是**能用**的指引：本 harness 不复制技能内容，工具的相对路径按工作目录解析
    // （`spec/session-working-directory.md`），所以「正文里的相对路径均相对该目录」是假话——
    // 照抄正文的 `scripts/run.py` 会被解析成 `<cwd>/scripts/run.py`。（真实现场：
    // `analyse-e2e-execution/SKILL.md` 写 `node ../analyse-codegen-bug/download-sandbox-logs.mjs`。）
    const 头 = output.split('\n\n')[0] ?? ''
    expect(头, '阳性前提：头里有技能目录').toContain('技能目录：')
    expect(头, '要点明工具的相对路径按哪解析').toContain('按工作目录解析')
    expect(头, '不许再宣称相对该目录').not.toContain('均相对该目录')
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

  /**
   * 档的技能白名单（`spec/agent-profiles.md` 的 `allowed`）。
   *
   * 技能面有**三个**出口，只收第一个会得到「显示面变了、行为没变」的假绿：模型从 description
   * 或历史里知道名字，照样 `registry.get` 得到正文。所以这里三条一起钉，且**每条都带阳性前提**
   * （该在的那个真的在：不只看「没有幽灵」）。
   */
  it('★ allowed 收 description（只列名单内，且名单内的真在）；不给 allowed 时逐字同改动前', async () => {
    const cwd = await tempDir()
    const reg = await registryWithMany(cwd, 'keep', 'ghost')
    // 阳性前提：不给 allowed 时两个都在（否则下面「ghost 不在」是空判据）
    const 全量 = createSkillTool({ registry: reg, cwd }).description
    expect(全量).toContain('keep')
    expect(全量).toContain('ghost')
    const 收窄 = createSkillTool({ registry: reg, cwd, allowed: ['keep'] }).description
    expect(收窄, '名单内的要真在').toContain('可用技能：keep。')
    expect(收窄, '名单外的不许出现在 description').not.toContain('ghost')
  })

  it('★ allowed 挡加载面：名单外 ⇒ error（不是 success），且「可用：」只列名单内', async () => {
    const cwd = await tempDir()
    const reg = await registryWithMany(cwd, 'keep', 'ghost')
    const tool = createSkillTool({ registry: reg, cwd, allowed: ['keep'] })

    // 阳性前提：名单内真的能加载（否则「名单外被拒」可能只是工具整体坏掉）
    const 内 = await tool.run({ name: 'keep' })
    expect(内.kind).toBe('success')
    expect(String(内.kind === 'success' ? 内.output : '')).toContain('keep 的正文')

    // registry 里**有** ghost（上一步 list 到了）——拒绝必须来自 allowed，不是「本来就没有」
    expect(reg.names()).toContain('ghost')
    const 外 = await tool.run({ name: 'ghost' })
    expect(外.kind, '名单外不许加载成功').toBe('error')
    const 消息 = String((外 as { message: string }).message)
    expect(消息).toContain('不在这个 agent 的可用技能里')
    // 「可用：」之后的清单只列名单内（消息前半句当然会出现被拒的那个名字，那是它在说"拒绝了谁"）
    const 可用段 = 消息.slice(消息.indexOf('（可用：'))
    expect(可用段).toContain('可用：keep')
    expect(可用段, '「可用：」不许把名单外的名字列进去').not.toContain('ghost')
  })
})

/**
 * **两个口必须说同一件事**（2026-11-13，下游从真实请求体里抓出来的）。
 *
 * 静态前缀 `SKILL_PROMPT` 曾写「技能正文里的相对路径相对「技能目录」」，而 660d57ae 之后的返回头
 * 说的是「按工作目录解析，不是按上面这个目录」——同一份上下文里两句话相反。杀伤力不对称：
 * 静态前缀**每轮常驻、位置更靠前**，模型更信它，于是执行裸相对名（`node fetch-e2e-runs.mjs`）→
 * ENOENT → 开始「找脚本」，正是把前端拖到 cancel 的那种死循环形态。
 *
 * 所以这条判据不测「文案好看」，只测**两处给出同一套拼法**；两端都要有阳性前提，
 * 否则「不含某句」在提示词根本没装配时也是绿的（空判据）。
 */
describe('技能路径口径：静态提示与工具返回头一致', () => {
  it('★ 两处都要求「拼成绝对路径」，且都不再说「相对技能目录」', async () => {
    const system = assembleSystemPrompt({ skill: true })
    // 阳性前提：静态提示真的装配进来了（`capability: 'skill'` 的那条路）
    expect(system, '阳性前提：SKILL_PROMPT 已装配').toContain('skill 工具')

    const cwd = await tempDir()
    const reg = await registryWith(cwd, 's', '---\nname: s\ndescription: d\n---\n跑 fetch-e2e-runs.mjs')
    const 头 = String((await createSkillTool({ registry: reg, cwd }).run({ name: 's' }) as { output: string }).output).split('\n\n')[0] ?? ''
    expect(头, '阳性前提：返回头给出了技能目录').toContain('技能目录：')

    for (const [口, 文本] of [['静态提示', system], ['工具返回头', 头]] as const) {
      expect(文本, `${口}：要给出「拼成绝对路径」的办法`).toContain('绝对路径')
      expect(文本, `${口}：相对路径的基点是工作目录`).toContain('按工作目录解析')
      expect(文本, `${口}：不许再说相对「技能目录」`).not.toContain('相对「技能目录」')
    }
  })
})

/** `K-01`：加载结果把**声明面**如实带给模型（不许假装 hooks 生效）。 */
describe('加载结果的声明面（K-01）', () => {
  const 造 = (metadata: Record<string, string | readonly string[]>) => {
    const reg = {
      names: () => ['alpha'],
      resolveName: (n: string) => n,
      aliasesOf: () => [],
      get: async () => ({ name: 'alpha', description: 'A', provider: 'p', source: 's', content: '# 正文', metadata }),
    } as never
    return createSkillTool({ registry: reg, cwd: '/repo' })
  }

  it('★ `disallowed-tools` 渲染成一条**禁令**（不含「policy 不拦」这种反向提示）', async () => {
    const r = await 造({ 'disallowed-tools': ['bash', 'write_file'] }).run({ name: 'alpha' })
    const 文 = r.kind === 'success' ? String(r.output) : ''
    expect(文).toContain('不要使用这些工具')
    expect(文).toContain('bash')
    // **不许**把「policy 不强制」写进模型上下文：那等于教它「可以照用」（第一轮审查）
    expect(文).not.toContain('policy')
  })

  it('★ `hooks` 明说**本版不执行**（不让人以为挂了钩子）', async () => {
    const r = await 造({ hooks: ['pre-commit'] }).run({ name: 'alpha' })
    const 文 = r.kind === 'success' ? String(r.output) : ''
    expect(文).toContain('hooks')
    expect(文).toContain('不执行')
  })

  it('★ 没有声明面 ⇒ 输出里不带这两段（零回归）', async () => {
    const r = await 造({}).run({ name: 'alpha' })
    const 文 = r.kind === 'success' ? String(r.output) : ''
    expect(文).not.toContain('不要使用这些工具')
    expect(文).not.toContain('不执行')
  })
})
