import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import type { Tool } from '../../src/agent/tool.ts'
import {
  listAgentProfileNames,
  loadAgentProfile,
  loadAgentProfiles,
  parseAgentProfile,
  profileSubagentRoles,
  resolveAgentProfile,
} from '../../src/agent/profile.ts'
import { agentAllowedNames, applyAgentProfile, narrowMcpTools, narrowSkills, narrowTools } from '../../src/agent/profile-tools.ts'
import type { SkillCandidate } from '../../src/skill/provider.ts'
import { agentProfileRoots, 用户级档目录开着, type AgentProfileRoot } from '../../src/agent/profile-roots.ts'

/**
 * Agent 装配档（`spec/agent-profiles.md`）。
 *
 * 要钉的三类：①**解析与 fail loud**（拼错的键、空列表、超长都不许静默）；
 * ②**收窄语义**（工具白名单、MCP 最长前缀匹配）；③**一个注册表两种用途**（主 agent 的装配 + 子代理角色）。
 */

const 工具 = (name: string): Tool => ({ name }) as unknown as Tool

/** 目录 + 它属于哪一级（`scope` 由 `agentProfileRoots` 给出，加载时随结果带回）。 */
const 用户级根 = (dir: string): AgentProfileRoot => ({ dir, scope: 'user' })
const 项目级根 = (dir: string): AgentProfileRoot => ({ dir, scope: 'project' })

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 档文本 = (frontmatter: string, body = '你是根因分析 agent。'): string =>
  `---\n${frontmatter}\n---\n${body}\n`

describe('parseAgentProfile（纯函数）', () => {
  it('三种列表写法都认；正文进 prompt；没声明的字段**不出现**（不是 undefined 键）', () => {
    const a = parseAgentProfile('bug-fix', 档文本('tools: [read, grep]\nmodel: m-small'))
    expect(a).toEqual({
      name: 'bug-fix',
      tools: ['read', 'grep'],
      model: 'm-small',
      prompt: '你是根因分析 agent。',
      // `source` 缺省是 `<name>.md`（真实加载时会被换成绝对路径，见 loadAgentProfile 那条判据）
      source: '<bug-fix.md>',
    })
    const b = parseAgentProfile('x', 档文本('tools: read, grep'))
    expect(b.tools).toEqual(['read', 'grep'])
    const c = parseAgentProfile('y', 档文本('tools:\n  - read\n  - grep'))
    expect(c.tools).toEqual(['read', 'grep'])
    expect('model' in c, '没声明就不该有这个键').toBe(false)
    expect('mcp' in c).toBe(false)

    // 旧名归一（T-04）：用户手写的 `read_file` 不能因为改名变成「装配目录里没有的工具」（服务端会 400）。
    expect(parseAgentProfile('z', 档文本('tools: read_file, write_file')).tools).toEqual(['read', 'write'])
  })

  it('★ 不认识的键一律抛（把 tools 拼成 tool 会静默「不收窄」——那是安全面失效）', () => {
    expect(() => parseAgentProfile('x', 档文本('tool: [read]'))).toThrow(/不认识的键：tool/)
  })

  it('空列表 / 空 model / 空档 / 超长，全部点名原因（不宽容解析成「没声明」）', () => {
    expect(() => parseAgentProfile('x', 档文本('tools: []'))).toThrow(/tools 声明了但没有有效值/)
    expect(() => parseAgentProfile('x', 档文本('model: ""'))).toThrow(/model 不得为空串/)
    expect(() => parseAgentProfile('x', '')).toThrow(/是空的/)
    expect(() => parseAgentProfile('x', 档文本('', 'x'.repeat(70 * 1024)))).toThrow(/字节上限/)
  })

  it('★ `subagents: []` / `mcp: []` / `skills: []` 是**合法**的「显式挑零个」（与 `tools: []` 不同：后者是写错）', () => {
    // 省略 ⇒ 字段不存在（调用方继承进程级 / 全挂 / 全量技能）
    const 省略 = parseAgentProfile('x', 档文本('tools: [read]', 'x'))
    expect(省略.subagents).toBeUndefined()
    expect(省略.mcp).toBeUndefined()
    expect('skills' in 省略, '技能面：省略 = 不收窄').toBe(false)
    // [] ⇒ 字段存在且为空（调用方按「清空」处理；不许被当成「没声明」而回落）
    const 清空 = parseAgentProfile('x', 档文本('tools: [read]\nsubagents: []\nmcp: []\nskills: []', 'x'))
    expect(清空.subagents).toEqual([])
    expect(清空.mcp, '「一个 MCP 工具都不挂」是最省的一档，不是写错').toEqual([])
    expect(清空.skills, '「这个档没有技能面」同理').toEqual([])
    // tools 的 [] 仍然是错：空工具面对一个 agent 没有意义
    expect(() => parseAgentProfile('x', 档文本('tools: []'))).toThrow(/tools 声明了但没有有效值/)
  })
})

describe('loadAgentProfiles / resolveAgentProfile（目录）', () => {
  it('★ 先者胜（用户级在前就用户级赢）、缺目录跳过、坏文件抛（不静默跳过坏档）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-agents-'))
    dirs.push(dir)
    const 用户级 = join(dir, 'user')
    const 项目级 = join(dir, 'proj')
    await mkdir(用户级, { recursive: true })
    await mkdir(项目级, { recursive: true })
    await writeFile(join(用户级, 'analyst.md'), 档文本('description: 用户级那份', '用户级的正文'))
    await writeFile(join(项目级, 'analyst.md'), 档文本('description: 项目级那份', '项目级的正文'))
    await writeFile(join(项目级, 'coder.md'), 档文本('tools: [read]', '编码'))

    const 表 = loadAgentProfiles([用户级根(用户级), 项目级根(项目级), 项目级根(join(dir, '不存在的目录'))])
    expect([...表.keys()].sort()).toEqual(['analyst', 'coder'])
    expect(表.get('analyst')?.prompt, '先者胜').toBe('用户级的正文')

    await writeFile(join(项目级, 'broken.md'), 档文本('tool: [read]'))
    expect(() => loadAgentProfiles([用户级根(用户级), 项目级根(项目级)]), '一个坏档不该被静默忽略').toThrow(/不认识的键：tool/)
  })

  it('未知档名 ⇒ 抛，且带上可用清单（否则只能翻目录猜自己写错了哪个字）', () => {
    const 表 = new Map([['a', parseAgentProfile('a', 档文本('', 'A'))], ['b', parseAgentProfile('b', 档文本('', 'B'))]])
    expect(resolveAgentProfile('a', 表).prompt).toBe('A')
    expect(() => resolveAgentProfile('nope', 表)).toThrow(/未知的 agent 档：nope（可用：a、b）/)
    expect(() => resolveAgentProfile('nope', new Map())).toThrow(/先写 \.daluo\/agents\/<name>\.md/)
  })
})

describe('loadAgentProfile（每 run 按名直读，不扫全目录）', () => {
  async function 造目录(): Promise<{ 用户级: string; 项目级: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-agent-one-'))
    dirs.push(dir)
    const 用户级 = join(dir, 'user')
    const 项目级 = join(dir, 'proj')
    await mkdir(用户级, { recursive: true })
    await mkdir(项目级, { recursive: true })
    return { 用户级, 项目级 }
  }

  it('★ 别的档写坏了，这一档照旧能读（9 个 agent 是独立工作流，不许互相拒绝服务）', async () => {
    const { 项目级 } = await 造目录()
    await writeFile(join(项目级, 'bug-fix.md'), 档文本('tools: [read]', '根因分析'))
    await writeFile(join(项目级, 'broken.md'), 档文本('tool: [read]')) // 拼错的键

    // 对照：全量扫会炸（这就是改成按名直读的原因）
    expect(() => loadAgentProfiles([项目级根(项目级)]), '全量扫被坏档拖死').toThrow(/不认识的键：tool/)
    // 按名直读不受影响，且 source 是**真实文件路径**（能说清「用了哪一份」）
    const 档 = loadAgentProfile('bug-fix', [项目级根(项目级)])
    expect(档.prompt).toBe('根因分析')
    expect(档.scope, '命中的是哪一级由加载循环给出，不靠路径反推').toBe('project')
    expect(档.source).toBe(join(项目级, 'bug-fix.md'))
  })

  it('★ 先者胜：两层都有同名档 ⇒ 用用户级那份（source 指过去）', async () => {
    const { 用户级, 项目级 } = await 造目录()
    await writeFile(join(用户级, 'bug-fix.md'), 档文本('', '用户级那份'))
    await writeFile(join(项目级, 'bug-fix.md'), 档文本('', '项目级那份'))
    const 档 = loadAgentProfile('bug-fix', [用户级根(用户级), 项目级根(项目级)])
    expect(档.prompt).toBe('用户级那份')
    expect(档.source).toBe(join(用户级, 'bug-fix.md'))
    expect(档.scope, '来源层级跟着命中的那一层').toBe('user')
    // 不读用户级 ⇒ 项目级生效（`DALUO_AGENT_PROFILE_USER=0` 走的就是这条，见 agentProfileRoots）
    const 项目档 = loadAgentProfile('bug-fix', [项目级根(项目级)])
    expect(项目档.prompt).toBe('项目级那份')
    expect(项目档.scope).toBe('project')
  })

  it('找不到 ⇒ 抛且带可用清单；清单**不受坏档影响**（报错不该被第二个错误盖掉）', async () => {
    const { 项目级 } = await 造目录()
    await writeFile(join(项目级, 'good.md'), 档文本('', 'ok'))
    await writeFile(join(项目级, 'broken.md'), 档文本('tool: [read]'))
    expect(() => loadAgentProfile('nope', [项目级根(项目级)])).toThrow(/未知的 agent 档：nope（可用：broken、good）/)
    expect(listAgentProfileNames([项目级根(项目级), 项目级根(join(项目级, '缺'))]), '只 readdir，不 parse').toEqual(['broken', 'good'])
  })

  it('档名带路径 ⇒ 抛（名字就是文件名，不许拿 `../` 去读别的文件）', async () => {
    const { 项目级 } = await 造目录()
    for (const 坏名 of ['../evil', 'a/b', '', '  ']) {
      expect(() => loadAgentProfile(坏名, [项目级根(项目级)]), 坏名).toThrow(/档名不合法/)
    }
  })
})

describe('agentProfileRoots（用户级目录要不要读）', () => {
  it('缺省读两级（用户级在前 = 先者胜）；`DALUO_AGENT_PROFILE_USER=0` ⇒ 只读项目级', () => {
    expect(agentProfileRoots('/w', '/cfg', {})).toEqual([
      { dir: join('/cfg', 'agents'), scope: 'user' },
      { dir: join('/w', '.daluo', 'agents'), scope: 'project' },
    ])
    expect(agentProfileRoots('/w', '/cfg', { DALUO_AGENT_PROFILE_USER: '0' }), '项目独占：只剩一条且 scope 仍是 project').toEqual([
      { dir: join('/w', '.daluo', 'agents'), scope: 'project' },
    ])
    expect(用户级档目录开着({ DALUO_AGENT_PROFILE_USER: 'off' })).toBe(false)
    expect(用户级档目录开着({})).toBe(true)
  })

  it('★ 坏值 fail loud（写成 abc 却当开，运维会以为已经项目独占）', () => {
    expect(() => 用户级档目录开着({ DALUO_AGENT_PROFILE_USER: 'abc' })).toThrow(/DALUO_AGENT_PROFILE_USER=abc 不认识/)
  })
})

describe('narrowTools（工具白名单）', () => {
  it('★ 声明了就只留名单内的；没声明就原样（不收窄）', () => {
    const 目录 = [工具('read'), 工具('grep'), 工具('bash')]
    expect(narrowTools(parseAgentProfile('x', 档文本('tools: [read, bash]')), 目录).map((t) => t.name))
      .toEqual(['read', 'bash'])
    expect(narrowTools(parseAgentProfile('y', 档文本('', 'y')), 目录).map((t) => t.name))
      .toEqual(['read', 'grep', 'bash'])
  })

  it('白名单里有点不着的名字 ⇒ 抛（静默少一个工具没人知道为什么）', () => {
    const 目录 = [工具('read')]
    expect(() => narrowTools(parseAgentProfile('x', 档文本('tools: [read, web_search]')), 目录))
      .toThrow(/没有的工具：web_search（可用：read）/)
  })

  it('白名单里的别名/大小写按装配目录归一（T-05）', () => {
    const 目录 = [工具('read'), 工具('subagent'), 工具('bash')]
    expect(narrowTools(parseAgentProfile('x', 档文本('tools: [Read, Task]')), 目录).map((t) => t.name))
      .toEqual(['read', 'subagent'])
  })

  it('disallowedTools 也按装配目录归一（T-05）：写 Write 能禁掉 write', () => {
    const 目录 = [工具('read'), 工具('write')]
    // `disallowedTools` 是插件 agent 的键（用户档 `parseAgentProfile` 不收它），这里直接构造档对象。
    const 档 = { ...parseAgentProfile('x', 档文本('tools: [read, write]')), disallowedTools: ['Write'] }
    expect(narrowTools(档, 目录).map((t) => t.name)).toEqual(['read'])
  })
})

describe('applyAgentProfile（共享组合：MCP 选择 + 工具白名单/减法）', () => {
  it('[AC-5] ★ 一次调用同时应用 mcp 与 tools；allowNames 只过校验不返回', () => {
    const 目录 = [工具('read'), 工具('bash'), 工具('mcp__a__q'), 工具('subagent')]
    const 档 = { ...parseAgentProfile('x', 档文本('tools: [read, subagent, mcp__a__q]\nmcp: [a]')), disallowedTools: ['bash'] }
    const out = applyAgentProfile(档, { tools: 目录, mcpServerNames: ['a'], allowNames: ['skill'] })
    expect(out.map((t) => t.name)).toEqual(['read', 'mcp__a__q', 'subagent'])
  })
})

describe('applyAgentProfile 的顺序/allowNames', () => {
  it('allowNames 只过校验不返回（skill 不在目录也不在白名单也不报错）', () => {
    const 目录 = [工具('read')]
    const 档 = parseAgentProfile('x', 档文本('tools: [read, skill]'))
    expect(applyAgentProfile(档, { tools: 目录, mcpServerNames: [], allowNames: ['skill'] }).map((t) => t.name))
      .toEqual(['read'])
  })

  it('★ 先 mcp 后 tools：tools 点名了未选 server 的工具 ⇒ 抛（不许反序静默裁掉）', () => {
    const 目录 = [工具('mcp__a__t'), 工具('mcp__b__t')]
    const 档 = parseAgentProfile('x', 档文本('tools: [mcp__b__t]\nmcp: [a]'))
    expect(() => applyAgentProfile(档, { tools: 目录, mcpServerNames: ['a', 'b'] }))
      .toThrow(/没有的工具：mcp__b__t/)
  })

  it('agentAllowedNames：有子档给 subagent 三件、有技能给 skill', () => {
    const 有 = { ...parseAgentProfile('x', 档文本('subagents: [y]\nskills: [s]')), subagents: ['y'] }
    expect(agentAllowedNames(有)).toEqual(['subagent', 'subagent_send', 'subagent_stop', 'skill'])
    expect(agentAllowedNames(parseAgentProfile('z', 档文本('', 'z')))).toEqual([])
  })
})

describe('applyAgentProfile：插件 MCP 的 mcp: [] 选择', () => {
  it('[AC-5] ★ mcp: [] 连插件 server 一起收掉；mcp: [plugin] 只留它', () => {
    const 目录 = [工具('read'), 工具('mcp__plugin__echo')]
    const 全收 = parseAgentProfile('x', 档文本('mcp: []'))
    expect(applyAgentProfile(全收, { tools: 目录, mcpServerNames: ['plugin'] }).map((t) => t.name)).toEqual(['read'])
    const 只插件 = parseAgentProfile('y', 档文本('mcp: [plugin]'))
    expect(applyAgentProfile(只插件, { tools: 目录, mcpServerNames: ['plugin'] }).map((t) => t.name))
      .toEqual(['read', 'mcp__plugin__echo'])
  })
})

describe('narrowMcpTools（MCP server 子集）', () => {
  const 目录 = [
    工具('read'),
    工具('mcp__a__q'),
    工具('mcp__a__b__deep'),
    工具('mcp__c__q'),
  ]
  const serverNames = ['a', 'a__b', 'c']

  it('★ 最长前缀匹配：mcp__a__b__deep 归 a__b 而不是 a（server 名互为前缀时不能撞运气）', () => {
    const 只a = narrowMcpTools(parseAgentProfile('x', 档文本('mcp: [a]')), 目录, serverNames)
    expect(只a.map((t) => t.name), 'a 的工具在、a__b 与 c 的不在、非 MCP 工具保留')
      .toEqual(['read', 'mcp__a__q'])
    const 只a__b = narrowMcpTools(parseAgentProfile('y', 档文本('mcp: [a__b]')), 目录, serverNames)
    expect(只a__b.map((t) => t.name)).toEqual(['read', 'mcp__a__b__deep'])
  })

  it('没声明 mcp ⇒ 原样（一个 MCP 工具都不筛，逐字同改动前）', () => {
    expect(narrowMcpTools(parseAgentProfile('x', 档文本('', 'x')), 目录, serverNames).map((t) => t.name))
      .toEqual(['read', 'mcp__a__q', 'mcp__a__b__deep', 'mcp__c__q'])
  })

  it('要的 server 没在 env 声明 ⇒ 抛（并列出已声明的）', () => {
    expect(() => narrowMcpTools(parseAgentProfile('x', 档文本('mcp: [ghost]')), 目录, serverNames))
      .toThrow(/没有在 DALUO_MCP_SERVERS 声明的 server：ghost（已声明：a、a__b、c）/)
  })
})

describe('narrowSkills（技能发现面）', () => {
  const 候选 = (...names: string[]): SkillCandidate[] =>
    names.map((name) => ({ name, description: `${name} 的描述`, provider: 'p', source: 's' }))

  it('[AC-6] ★ 三态：省略 ⇒ 原样；`[]` ⇒ 空（这个档没有技能面）；数组 ⇒ 只留名单内（顺序按发现结果，不按档里写的顺序）', () => {
    const 全部 = 候选('a', 'b', 'c')
    expect(narrowSkills(parseAgentProfile('x', 档文本('tools: [read]')), 全部).map((c) => c.name))
      .toEqual(['a', 'b', 'c'])
    expect(narrowSkills(parseAgentProfile('x', 档文本('skills: []')), 全部)).toEqual([])
    expect(narrowSkills(parseAgentProfile('x', 档文本('skills: [c, a]')), 全部).map((c) => c.name))
      .toEqual(['a', 'c'])
  })

  it('★ 点名了发现不到的技能 ⇒ 抛，且把**两种成因**都说出来（名字写错 / 那个根这次没读）', () => {
    expect(() => narrowSkills(parseAgentProfile('triage', 档文本('skills: [a, ghost]')), 候选('a', 'b')))
      .toThrow(/agent 档 triage 的 skills 里有本次发现不到的技能：ghost（发现到：a、b）/)
    expect(() => narrowSkills(parseAgentProfile('triage', 档文本('skills: [a, ghost]')), 候选('a', 'b')))
      .toThrow(/DALUO_SKILL_USER=0/)
  })

  it('一个技能都没发现时：点名与 `[]` 是两件事（前者是配置矛盾，后者是「就是不要」）', () => {
    expect(() => narrowSkills(parseAgentProfile('triage', 档文本('skills: [a]')), []))
      .toThrow(/发现到：无 —— 这个服务没有配置任何技能根/)
    expect(narrowSkills(parseAgentProfile('triage', 档文本('skills: []')), []), '显式挑零个不算错').toEqual([])
    expect(narrowSkills(parseAgentProfile('triage', 档文本('tools: [read]')), []), '省略也不报错').toEqual([])
  })
})

describe('profileSubagentRoles（同一注册表，两种用途）', () => {
  const 表 = new Map([
    ['main', parseAgentProfile('main', 档文本('subagents: [log, spec]', '主分析'))],
    ['log', parseAgentProfile('log', 档文本('tools: [grep]\nmodel: m-cheap', '看日志的取证 agent'))],
    ['spec', parseAgentProfile('spec', 档文本('tools: [read]', '读规格的取证 agent'))],
    ['no-tools', parseAgentProfile('no-tools', 档文本('', '没声明工具的档'))],
  ])

  it('★ 引用同名的其它档 ⇒ SubagentRole（persona = 那个档的正文，tools/model 照抄）', () => {
    expect(profileSubagentRoles(表.get('main')!, 表)).toEqual([
      { name: 'log', persona: '看日志的取证 agent', tools: ['grep'], model: 'm-cheap' },
      { name: 'spec', persona: '读规格的取证 agent', tools: ['read'] },
    ])
    expect(profileSubagentRoles(表.get('log')!, 表), '没声明 subagents ⇒ 空数组').toEqual([])
  })

  it('被引用的档没声明 tools ⇒ 抛（子代理角色不带工具面没法办事）', () => {
    const 坏 = new Map([
      ['main', parseAgentProfile('main', 档文本('subagents: [no-tools]', '主分析'))],
      ['no-tools', 表.get('no-tools')!],
    ])
    expect(() => profileSubagentRoles(坏.get('main')!, 坏)).toThrow(/没有声明 tools/)
  })
})
