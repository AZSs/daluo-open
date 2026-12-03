/**
 * **按档收窄工具面**（`spec/agent-profiles.md`）：`tools` 白名单与 `mcp` server 子集。
 *
 * 从 `profile.ts` 拆出来的理由：那个文件此前住着四个概念（frontmatter 解析、目录扫描、
 * 单档直读、工具收窄），而「收窄」是**消费档**的一步（依赖装配目录 `Tool[]`），
 * 与「档文件长什么样」不是同一件事。拆开之后两边的判据也各测各的：
 * `profile.test.ts` 测解析与加载、`tool-allowlist.test.ts` 测收窄与两处联动。
 *
 * 收窄本身只做**选择**，不碰装配：`assembleTools` 是进程级一份（MCP 子进程、sqlite 句柄都在里面），
 * 档是对同一份 `Tool[]` 的过滤视图。所以这里两个函数都是**纯函数**（给目录 + 档 ⇒ 返回子集）。
 */
import type { AgentProfile } from './profile.ts'
import { SKILL, SUBAGENT, SUBAGENT_SEND, SUBAGENT_STOP } from './tools/names.ts'
import type { Tool } from './tool.ts'
import { resolveToolName } from './tool-aliases.ts'
import { 别名表Of } from '../skill/provider.ts'
import type { SkillCandidate } from '../skill/provider.ts'

/**
 * 按档收窄**技能发现面**（`skills` 声明）。三态：省略 ⇒ 原样；`[]` ⇒ 空（skill 工具不注册、
 * listing 不注入）；数组 ⇒ 只留这几个。
 *
 * 点名了本次**发现不到**的技能 ⇒ **抛**，与 `narrowTools` / `narrowMcpTools` 同一条纪律。
 * 这里要专门把两种成因说出来，因为它们表现一样、修法完全不同：
 * ①名字写错（拼错/改名）；②**该技能的根这次没读**——`DALUO_SKILL_USER=0` 摘掉了用户级根，
 * 或 `DALUO_SKILL_ROOTS` 没配上那个目录。静默取交集会让这两种都变成「这个档少给了几个技能」，
 * 而那种缺陷没有任何观测面（模型只是不知道那个技能存在）。
 *
 * **只做选择，不重装配**：registry 仍全量发现、根不变、provider 不变——与 `mcp: []` 完全同构。
 */
export function narrowSkills(
  profile: AgentProfile,
  candidates: readonly SkillCandidate[],
): readonly SkillCandidate[] {
  if (profile.skills === undefined) return candidates
  const 有 = new Set(candidates.map((c) => c.name))
  /**
   * **白名单认别名**（`K-01`）：档里写别名（`aliases: [a1]` 的那个 `a1`）也该生效；别名表与注册表
   * **同一份实现**（`别名表Of`）——两处各算一次必然漂（第一轮审查 P0：这条路上别名会被 400 拦死）。
   */
  const 别名表 = 别名表Of(candidates)
  const 正名s = profile.skills.map((n) => 别名表.get(n) ?? n)
  const 缺 = 正名s.filter((n) => !有.has(n))
  if (缺.length > 0) {
    const 可用 = [...有].sort()
    throw new Error(
      `agent 档 ${profile.name} 的 skills 里有本次发现不到的技能：${缺.join('、')}（发现到：${
        可用.length > 0 ? 可用.join('、') : '无 —— 这个服务没有配置任何技能根'
      }）—— 要么名字写错，要么那个技能的根这次没读（DALUO_SKILL_USER=0 会摘掉用户级根）`,
    )
  }
  const 要 = new Set(正名s)
  return candidates.filter((c) => 要.has(c.name))
}

/**
 * 按档收窄工具面。白名单里有装配目录里没有的名字 ⇒ **抛**（与 `resolveSubagentRoles` 同一条纪律：
 * 静默丢一个名字，模型就少一个工具而没人知道为什么）。
 *
 * @param opts.允许点名 **可以点名但不在装配目录里的工具名**：工厂工具（`subagent` 等）由
 *   `AgentRunner` 按开关内部注册，装配方拿不到 —— 档若点不了它们，「声明了子代理角色却没有派活入口」
 *   就成了摆设。这些名字只过校验、不进返回值（真出现与否由 runner 的 `toolAllowlist` 决定）。
 */
export function narrowTools(
  profile: AgentProfile,
  catalog: readonly Tool[],
  opts: { 允许点名?: readonly string[] } = {},
): readonly Tool[] {
  if (profile.tools === undefined) {
    return profile.disallowedTools === undefined
      ? catalog
      : catalog.filter((t) => !profile.disallowedTools!.includes(t.name))
  }
  const 目录 = new Map(catalog.map((t) => [t.name, t]))
  const 可点名 = new Set(opts.允许点名 ?? [])
  // 名字归一（T-05）：`Read`/`Task` 这类跨 harness 拼写先按装配目录归一，再校验/收窄。
  const 名单 = profile.tools.map((n) => resolveToolName(n, [...目录.keys()]) ?? n)
  const 缺 = 名单.filter((n) => !目录.has(n) && !可点名.has(n))
  if (缺.length > 0) {
    throw new Error(
      `agent 档 ${profile.name} 的 tools 白名单里有装配目录里没有的工具：${缺.join('、')}（可用：${[...目录.keys()].sort().join('、')}${可点名.size > 0 ? `；另可点名：${[...可点名].sort().join('、')}` : ''}）`,
    )
  }
  // 归一后的白名单；`disallowedTools` 也按装配目录归一（`T-05`）——否则 `Write`/`write_file` 禁不掉 `write`。
  const 白名单 = new Set(名单)
  const 禁 = new Set((profile.disallowedTools ?? []).map((n) => resolveToolName(n, [...目录.keys()]) ?? n))
  return catalog.filter((t) => 白名单.has(t.name) && !禁.has(t.name))
}

/**
 * **共享 agent 档应用**（CLI 与 server 同一份）：先按 `mcp` 选 server，再按 `tools`/`disallowedTools`
 * 收窄；`allowNames` 是装配目录外、由 runner 内部注册的工厂工具（subagent/skill 等）。
 *
 * 两个入口各自拼 `narrowTools(..., narrowMcpTools(...))` 迟早漂（尤其在“插件 MCP 是否算已声明”这类细节上），
 * 所以把组合收在一处。
 */
/**
 * 档能点名、但不在装配目录里的工厂工具名：有子档才给三个子代理工具，有技能才给 `skill`。
 * 与 `applyAgentProfile` 的 `allowNames` 配对，server / CLI 不再各自推一遍。
 */
export function agentAllowedNames(
  profile: AgentProfile,
  opts: { hasSubagentRoles?: boolean } = {},
): readonly string[] {
  const 有角色 = opts.hasSubagentRoles ?? (profile.subagents?.length ?? 0) > 0
  return [
    ...(有角色 ? [SUBAGENT, SUBAGENT_SEND, SUBAGENT_STOP] : []),
    ...((profile.skills?.length ?? 0) > 0 ? [SKILL] : []),
  ]
}

export function applyAgentProfile(
  profile: AgentProfile,
  input: {
    tools: readonly Tool[]
    mcpServerNames: readonly string[]
    allowNames?: readonly string[]
  },
): readonly Tool[] {
  return narrowTools(profile, narrowMcpTools(profile, input.tools, input.mcpServerNames), {
    ...(input.allowNames === undefined ? {} : { 允许点名: input.allowNames }),
  })
}

/** MCP 工具的命名空间前缀（`mcp__<server>__<tool>`，构造点唯一：`mcp/tools.ts` 的 `mcpTool`）。 */
const MCP_PREFIX = 'mcp__'

/**
 * 这个工具名属于哪个 MCP server（**最长匹配**）：`a` 与 `a__b` 同时声明时，`mcp__a__b__t`
 * 必须归 `a__b` 而不是 `a`——按书写顺序撞运气会在「server 名互为前缀」时把工具挂到错的档上。
 * 非 MCP 工具 → undefined。
 */
function serverOfToolName(name: string, servers: readonly string[]): string | undefined {
  let best: string | undefined
  for (const s of servers) {
    if (s !== '' && name.startsWith(`${MCP_PREFIX}${s}__`) && (best === undefined || s.length > best.length)) best = s
  }
  return best
}

/**
 * 按档收窄 **MCP 工具面**（`mcp` 声明）。只做「选择」——server 的连接配置仍只有 `DALUO_MCP_SERVERS` 一处。
 *
 * 两态：`mcp` 省略 ⇒ 全都留；`mcp: []` ⇒ 一个 `mcp__*` 都不留（内置工具 `所属 === undefined` 保留）。
 *
 * 如实记（v1 边界）：没被选中的 server **仍会被连上**（装配是进程级一份），这里只保证**模型看不见**
 * 它们的工具。按档不连（省进程与握手）要动装配缓存与 close 收口，等有消费方再改——不先铺一层空壳。
 */
export function narrowMcpTools(
  profile: AgentProfile,
  catalog: readonly Tool[],
  serverNames: readonly string[],
): readonly Tool[] {
  if (profile.mcp === undefined) return catalog
  const 要 = new Set(profile.mcp)
  const 已声明 = new Set(serverNames)
  const 缺 = [...要].filter((s) => !已声明.has(s))
  if (缺.length > 0) {
    throw new Error(
      `agent 档 ${profile.name} 的 mcp 里没有在 DALUO_MCP_SERVERS 声明的 server：${缺.join('、')}（已声明：${[...已声明].sort().join('、') || '无'}）`,
    )
  }
  return catalog.filter((t) => {
    const 所属 = serverOfToolName(t.name, serverNames)
    return 所属 === undefined ? true : 要.has(所属)
  })
}
