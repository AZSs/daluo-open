import { describe, expect, it } from 'vitest'

import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { createSubagentTool, resolveSubagentRoles, type EventBody, type SubagentRole } from '../../src/agent/tools/subagent.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * 具名角色子代理（R9；spec/subagent-roles.md）——**DI 层**：直接喂 `createSubagentTool` 的依赖，
 * 断言**真正被消费的那份数据**（传给 runSubagent 的 tools / llm / extraSystem），不是"解析函数返回了什么"。
 */

const 工具 = (name: string, extra: Partial<Tool> = {}): Tool => ({
  name,
  description: `${name} 工具`,
  parameters: { type: 'object', properties: {} },
  readOnly: true,
  run: async () => ({ kind: 'success', output: `${name}-ok` }),
  ...extra,
})

/** 造一套"装配目录"（= RunInput.tools：**工厂工具不在其中**，这是决策 5 的关键）。 */
const 目录 = (...names: string[]): Tool[] => names.map((n) => 工具(n))

function 装配(roles: readonly SubagentRole[], catalog: readonly Tool[]) {
  const registry = new ToolRegistry()
  registry.registerMany(catalog)
  return resolveSubagentRoles({ roles, registry, catalog })
}

describe('resolveSubagentRoles：装配期解析（R9）', () => {
  it('★ 白名单解析成工具集（经 child()+restrict()），只含目录里的那些', () => {
    const resolved = 装配(
      [{ name: 'log-forensics', persona: '只看日志', tools: ['bash', 'read_file', 'grep'] }],
      目录('bash', 'read_file', 'grep', 'glob', 'write_file'),
    )
    expect(resolved).toHaveLength(1)
    expect(resolved[0]!.name).toBe('log-forensics')
    expect(resolved[0]!.tools.map((t) => t.name).sort(), '白名单之外的一个都不给（write_file/glob 被挡）').toEqual([
      'bash', 'grep', 'read_file',
    ])
  })

  it('★ 装配目录里没有的名字 ⇒ **抛**（不静默少给一个工具）', () => {
    expect(() => 装配([{ name: 'x', persona: 'p', tools: ['bash', '不存在的工具'] }], 目录('bash'))).toThrow(/不存在的工具/)
    expect(() => 装配([{ name: 'x', persona: 'p', tools: ['bash', '不存在的工具'] }], 目录('bash'))).toThrow(/可用/)
  })

  it('★ 声明形状不合法一律装配期抛（空名 / 重名 / 空 persona / 空白名单 / 空 model）', () => {
    const 目录1 = 目录('bash')
    expect(() => 装配([{ name: '', persona: 'p', tools: ['bash'] }], 目录1)).toThrow(/name/)
    expect(() => 装配([{ name: 'a', persona: 'p', tools: ['bash'] }, { name: 'a', persona: 'q', tools: ['bash'] }], 目录1)).toThrow(/重复/)
    expect(() => 装配([{ name: 'a', persona: '  ', tools: ['bash'] }], 目录1)).toThrow(/persona/)
    expect(() => 装配([{ name: 'a', persona: 'p', tools: [] }], 目录1)).toThrow(/tools/)
    expect(() => 装配([{ name: 'a', persona: 'p', tools: ['bash'], model: '' }], 目录1)).toThrow(/model/)
  })

  it('★ 决策 5：**工厂工具不在目录里** ⇒ 角色拿不到 subagent（单层防递归不会被角色声明破掉）', () => {
    const subagentTool = 工具('subagent')
    const registry = new ToolRegistry()
    registry.registerMany([...目录('bash'), subagentTool]) // 注册表里有工厂工具
    expect(() =>
      resolveSubagentRoles({
        roles: [{ name: 'x', persona: 'p', tools: ['subagent'] }],
        registry,
        catalog: 目录('bash'), // 但装配目录里没有它
      }),
    ).toThrow(/subagent/)
  })
})

describe('createSubagentTool：角色路径（R9）', () => {
  const 桩 = () => {
    const events: EventBody[] = []
    const 收到: { prompt: string; tools?: readonly Tool[]; extraSystem?: string; model?: string }[] = []
    return {
      events,
      收到,
      deps: {
        annotate: async (e: EventBody) => { events.push(e) },
        runSubagent: async (input: { prompt: string; tools?: readonly Tool[]; extraSystem?: string; roleModel?: string }) => {
          收到.push({ prompt: input.prompt, tools: input.tools, extraSystem: input.extraSystem, model: input.roleModel })
          return { reply: `子:${input.prompt}`, logFile: '/x/sub.jsonl', sessionId: 'x' }
        },
      },
    }
  }

  it('★ 按名选角色：子代理拿到的工具面 = **角色白名单**（模型自己传的 tools 不算数）', async () => {
    const s = 桩()
    const roles = 装配([{ name: 'log-forensics', persona: '你只做日志取证', tools: ['bash', 'read_file'] }], 目录('bash', 'read_file', 'write_file'))
    const tool = createSubagentTool({ ...s.deps, subagentTools: 目录('bash', 'read_file', 'write_file') as never, roles } as never)
    const r = await tool.run({ task: '看看日志', role: 'log-forensics' })
    expect(r.kind).toBe('success')
    expect(s.收到[0]!.tools?.map((t) => t.name).sort(), '**角色说了算**（write_file 不在白名单里）').toEqual(['bash', 'read_file'])
    expect(s.收到[0]!.extraSystem, 'persona 进了子 run 的附加系统指令').toContain('你只做日志取证')
  })

  it('★ 声明了角色 ⇒ 模型再传 `tools` 就 **fail loud**（不静默忽略，否则它永远学不会）', async () => {
    const s = 桩()
    const roles = 装配([{ name: 'reader', persona: 'p', tools: ['read_file'] }], 目录('read_file', 'write_file'))
    const tool = createSubagentTool({ ...s.deps, subagentTools: 目录('read_file', 'write_file') as never, roles } as never)
    const r = await tool.run({ task: 't', role: 'reader', tools: ['write_file'] })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') throw new Error('不可达：上面刚断言过 error')
    expect(r.message).toMatch(/role/)
    expect(s.收到, '被拒的调用**不许**跑子代理').toHaveLength(0)
    expect(s.events.filter((e) => e.type === 'subagent/start'), 'start 也不许落（拒在发起之前）').toHaveLength(0)
  })

  it('★ 模型自造角色名 ⇒ error（列出可用的那些），不跑子代理', async () => {
    const s = 桩()
    const roles = 装配([{ name: 'reader', persona: 'p', tools: ['read_file'] }], 目录('read_file'))
    const tool = createSubagentTool({ ...s.deps, subagentTools: 目录('read_file') as never, roles } as never)
    const r = await tool.run({ task: 't', role: '我自己编的角色' })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') throw new Error('不可达：上面刚断言过 error')
    expect(r.message).toContain('reader')
    expect(s.收到).toHaveLength(0)
  })

  it('★ 角色 model 生效（子代理跑在别的模型上）', async () => {
    const s = 桩()
    const roles = 装配([{ name: 'cheap', persona: 'p', tools: ['bash'], model: 'small-model' }], 目录('bash'))
    const tool = createSubagentTool({ ...s.deps, subagentTools: 目录('bash') as never, roles } as never)
    await tool.run({ task: 't', role: 'cheap' })
    expect(s.收到[0]!.model, '角色声明的 model 真的传给了子 run').toBe('small-model')
  })

  it('★ 决策 7：**没声明角色**时旧行为逐字不变（模型传的 tools 子集仍生效）', async () => {
    const s = 桩()
    const all = 目录('bash', 'read_file', 'write_file')
    const tool = createSubagentTool({ ...s.deps, subagentTools: all })
    await tool.run({ task: 't', tools: ['bash'] })
    expect(s.收到[0]!.tools?.map((t) => t.name), '按名过滤（老路）').toEqual(['bash'])
    await tool.run({ task: 't2' })
    expect(s.收到[1]!.tools?.map((t) => t.name), '不给 tools ⇒ 全集').toEqual(['bash', 'read_file', 'write_file'])
  })

  it('★ 参数的 schema 反映了角色（role 的 enum = 声明名；声明了角色就不给 `tools` 旋钮）', () => {
    const roles = 装配([{ name: 'a', persona: 'pa', tools: ['bash'] }, { name: 'b', persona: 'pb', tools: ['bash'] }], 目录('bash'))
    const 有角色 = createSubagentTool({ annotate: async () => {}, runSubagent: async () => ({ reply: '', logFile: '', sessionId: 'x' }), roles } as never)
    const p = 有角色.parameters.properties as Record<string, { enum?: string[] } | undefined>
    expect(p.role?.enum, 'enum 由声明生成（不是各处写死字符串）').toEqual(['a', 'b'])
    expect(p.tools, '声明了角色就不暴露 tools（不给用不了的旋钮）').toBeUndefined()
    expect(有角色.description).toContain('a')
    const 无角色 = createSubagentTool({ annotate: async () => {}, runSubagent: async () => ({ reply: '', logFile: '', sessionId: 'x' }) } as never)
    const p2 = 无角色.parameters.properties as Record<string, unknown>
    expect(p2.tools, '没声明角色 ⇒ 老参数还在（零改动）').toBeDefined()
    expect(p2.role).toBeUndefined()
  })
})

/** `K-01` 审查 P0：**档的 skills 白名单要认别名**（否则带白名单的档里别名被 400 拦死）。 */
describe('narrowSkills 认别名（K-01）', () => {
  const 候选 = (name: string, aliases: string[]): never => ({
    name, description: name, provider: 'p', source: 's', metadata: { aliases },
  }) as never

  it('★ 档里写别名 ⇒ 保留那个技能（不报「发现不到」）', async () => {
    const { narrowSkills } = await import('../../src/agent/profile-tools.ts')
    const 候选s = [候选('alpha', ['a1']), 候选('beta', [])]
    const 档 = { name: 'x', skills: ['a1'] } as never
    expect(narrowSkills(档, 候选s).map((c) => c.name)).toEqual(['alpha'])
  })

  it('★ 档里写**不存在的**名字 ⇒ 照旧抛（别名不是万能通行证）', async () => {
    const { narrowSkills } = await import('../../src/agent/profile-tools.ts')
    expect(() => narrowSkills({ name: 'x', skills: ['nope'] } as never, [候选('alpha', ['a1'])]))
      .toThrow(/发现不到的技能/)
  })
})
