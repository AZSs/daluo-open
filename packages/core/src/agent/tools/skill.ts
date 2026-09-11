/**
 * skill 工具（spec/skill.md）：两阶段渐进披露的**第二阶段**——模型选中技能后加载正文。
 *
 * 阶段一（listing：仅 name + description）由装配方产出、经动态 context 块注入
 * （**不进静态 system** —— 静态前缀须字节稳定，见 system-prompt.ts 的稳定化原则）。
 *
 * **本工具只依赖 SkillRegistry**，不知道技能来自文件系统还是远程/MCP——这是分层的意义：
 * 加新来源只需实现 Provider 并注册，工具层不必改（对齐 dsh `dsh-tool-skill` 只依赖 `ctx.skills`）。
 *
 * 正文渲染带 **base dir**（对齐 claudecode `Base directory for this skill: <dir>`）——
 * 模型据此按相对路径读技能目录里的脚本/模板。
 */
import type { Tool } from '../tool.ts'
import type { SkillRegistry } from '../../skill/registry.ts'
import type { SkillCandidate } from '../../skill/provider.ts'
import { SKILL } from './names.ts'

export const SKILL_TOOL_NAME = SKILL

/** listing 单条描述上限（防单个技能撑爆 listing 预算；对齐 claudecode 250 字符量级）。 */
const MAX_LISTING_DESC_CHARS = 200

/**
 * 渲染技能目录（listing；阶段一）。返回 undefined = 无技能可列（不注入空块）。
 * **只含 name + description**——正文不进 listing（省上下文，用时才加载）。
 */
export function renderSkillListing(candidates: readonly SkillCandidate[]): string | undefined {
  if (candidates.length === 0) return undefined
  const lines = candidates.map((s) => {
    const d = s.description.length > MAX_LISTING_DESC_CHARS
      ? `${s.description.slice(0, MAX_LISTING_DESC_CHARS)}…`
      : s.description
    return `- ${s.name}: ${d}`
  })
  return `可用技能（用 skill 工具按名调用，加载其完整指令）：\n${lines.join('\n')}`
}

export interface SkillToolOptions {
  /** 技能注册表（唯一依赖——来源对工具透明）。 */
  registry: SkillRegistry
  /** 当前查询上下文（传给 registry.get）。 */
  cwd: string
}

export function createSkillTool(opts: SkillToolOptions): Tool {
  const names = opts.registry.names()
  return {
    name: SKILL,
    readOnly: true, // 只读：加载技能正文到上下文，无外部世界副作用
    capability: 'skill', // 装配行为指引（SKILL_PROMPT）
    description:
      '加载并执行一个技能（skill）——技能是预写的领域指令集，加载后按其中步骤行事。' +
      (names.length > 0 ? `可用技能：${names.join(', ')}。` : '当前无可用技能。') +
      '仅当任务与某技能描述匹配时调用；不要猜测技能名。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '技能名（须是列出的可用技能之一）' },
      },
      required: ['name'],
    },
    maxResultSizeChars: 60_000, // 技能正文可能较长（步骤/规范），给足预算
    async run(input) {
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!name) return { kind: 'error', message: 'skill: 缺 name' }
      const def = await opts.registry.get(name, { cwd: opts.cwd })
      if (!def) {
        const known = opts.registry.names()
        return {
          kind: 'error',
          message: `skill: 未知技能 '${name}'（可用：${known.length > 0 ? known.join(', ') : '无'}）`,
        }
      }
      // base dir 头：让模型能按相对路径 Read 技能目录里的脚本/模板（对齐 claudecode）
      const dirNote = def.resourceBase ? `技能目录：${def.resourceBase}\n（正文中出现的相对路径均相对该目录）\n` : ''
      return { kind: 'success', output: `[技能：${def.name}]\n${dirNote}\n${def.content}` }
    },
  }
}
