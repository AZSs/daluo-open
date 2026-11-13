import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import type { Tool } from '../../src/agent/tool.ts'
import {
  loadAgentProfiles,
  narrowMcpTools,
  narrowTools,
  parseAgentProfile,
  profileSubagentRoles,
  resolveAgentProfile,
} from '../../src/agent/profile.ts'

/**
 * Agent 装配档（`spec/agent-profiles.md`）。
 *
 * 要钉的三类：①**解析与 fail loud**（拼错的键、空列表、超长都不许静默）；
 * ②**收窄语义**（工具白名单、MCP 最长前缀匹配）；③**一个注册表两种用途**（主 agent 的装配 + 子代理角色）。
 */

const 工具 = (name: string): Tool => ({ name }) as unknown as Tool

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
    expect(a).toEqual({ name: 'bug-fix', tools: ['read', 'grep'], model: 'm-small', prompt: '你是根因分析 agent。' })
    const b = parseAgentProfile('x', 档文本('tools: read, grep'))
    expect(b.tools).toEqual(['read', 'grep'])
    const c = parseAgentProfile('y', 档文本('tools:\n  - read\n  - grep'))
    expect(c.tools).toEqual(['read', 'grep'])
    expect('model' in c, '没声明就不该有这个键').toBe(false)
    expect('mcp' in c).toBe(false)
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

  it('★ `subagents: []` 是**合法**的「显式清空」（与 `tools: []` 不同：前者有三态语义，后者是写错）', () => {
    // 省略 ⇒ 字段不存在（调用方继承进程级）
    expect(parseAgentProfile('x', 档文本('tools: [read]', 'x')).subagents).toBeUndefined()
    // [] ⇒ 字段存在且为空（调用方按「清空」处理；不许被当成「没声明」而回落继承）
    expect(parseAgentProfile('x', 档文本('tools: [read]\nsubagents: []', 'x')).subagents).toEqual([])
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

    const 表 = loadAgentProfiles([用户级, 项目级, join(dir, '不存在的目录')])
    expect([...表.keys()].sort()).toEqual(['analyst', 'coder'])
    expect(表.get('analyst')?.prompt, '先者胜').toBe('用户级的正文')

    await writeFile(join(项目级, 'broken.md'), 档文本('tool: [read]'))
    expect(() => loadAgentProfiles([用户级, 项目级]), '一个坏档不该被静默忽略').toThrow(/不认识的键：tool/)
  })

  it('未知档名 ⇒ 抛，且带上可用清单（否则只能翻目录猜自己写错了哪个字）', () => {
    const 表 = new Map([['a', parseAgentProfile('a', 档文本('', 'A'))], ['b', parseAgentProfile('b', 档文本('', 'B'))]])
    expect(resolveAgentProfile('a', 表).prompt).toBe('A')
    expect(() => resolveAgentProfile('nope', 表)).toThrow(/未知的 agent 档：nope（可用：a、b）/)
    expect(() => resolveAgentProfile('nope', new Map())).toThrow(/先写 \.daluo\/agents\/<name>\.md/)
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
