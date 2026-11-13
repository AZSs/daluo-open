/**
 * **Agent 装配档**（`spec/agent-profiles.md`，2026-11-12）：把「一轮 run 用哪套装配」从**进程级**
 * 变成**请求级**可选的注册表。
 *
 * 要解决什么：`/chat` 的主 agent 装配此前全是进程级的 —— `buildSkills()` 无参、工具面来自全局
 * `assembleTools`、MCP 来自 `DALUO_MCP_SERVERS`、模型走 `/session-model`（会话级）。
 * 于是「主分析 / 取证 / 分类 / 检索 / 修复 / 对话」这类**各有 prompt + 工具白名单 + 模型**的 agent，
 * 只能靠起多个 serve 进程实现。
 *
 * **边界（与 `spec/web-transport.md` §8 的「配置面归属」一致）**：daluo 只提供**机制**
 * （目录扫描 + 校验 + 收窄），档的**内容**由项目提供（`.daluo/agents/<name>.md` 跟仓库走）。
 * 所以这里没有一个「档内容」类的旋钮。唯一的例外是 `DALUO_AGENT_PROFILE_USER`（`profile-roots.ts`）：
 * 它不管档内容，只管**读不读用户级目录**——让「本项目独占这套 agent」成为部署可声明的事实，
 * 而不是靠「家目录恰好干净」。没有它时，家目录里一份同名调试档会**静默**顶掉项目里的那份。
 *
 * **加载策略（`spec/agent-profiles.md` 判据）**：每 run **按名直读**这一档（+ 它声明的子档），
 * 不扫全目录。`loadAgentProfiles` 是「目录里有什么」（能力盘点/报可用清单）用的；
 * 「这一轮要哪个」用 `loadAgentProfile`——目录里任何一个 `.md` 拼错键，都不该让**别的** agent 的
 * 请求 400（9 个 agent 是彼此独立的工作流，一个档写错不该让另外八个拒绝服务）。
 *
 * 文件形态（frontmatter 与技能共用同一份解析，见 `skill/fs-provider.ts` 的 `splitFrontmatter`）：
 *
 * ```md
 * ---
 * description: 从缺陷单做根因分析（只读）
 * model: deepseek-flash
 * tools: [read, grep, bash]      # 或 `[a, b]` / 逗号分隔 / 块式列表
 * mcp: [codegraph]               # 只按名引用 env 里已声明的 server，不内联配置
 * subagents: [evidence-log, evidence-spec]
 * ---
 * 你是根因分析 agent。先取证再下结论……
 * ```
 *
 * 正文（body）进 `RunInput.extraSystem`（会话级附加指令），**不替换** `coreSystem`：
 * 缺省身份「你是编程 agent」里的工具使用纪律对每一档都成立，换掉它等于每个档都要重写一遍。
 *
 * **未知 frontmatter 键一律抛**（与技能那边「未知键忽略」**有意不同**）：档影响工具面，
 * 把 `tools:` 拼成 `tool:` 就会静默地「不收窄」——那是安全面失效，必须响。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import type { Tool } from './tool.ts'
import type { SubagentRole } from './tools/subagent.ts'
import { splitFrontmatter, type FrontmatterValue } from '../skill/fs-provider.ts'

/** 档文件大小上限（字节）：整份进 system 首段，无上限等于让一个文件把上下文吃满。 */
export const MAX_AGENT_PROFILE_BYTES = 64 * 1024

/** 认识的 frontmatter 键（其余**抛**，见文件头「未知键」注）。 */
const 已知键 = ['description', 'model', 'tools', 'mcp', 'subagents'] as const

export interface AgentProfile {
  /** 档名 = 文件名去 `.md`（请求里 `agentProfile` 用的就是它）。 */
  name: string
  description?: string
  /**
   * 这个档固定跑的模型（把 agent 的固有属性——分析用强模型、分类用便宜模型——写进装配里）。
   *
   * 优先级 `会话内显式切换 > 档 > 设置缺省 > 客户端自带`：用户在这一轮里刚切过的模型**压得过档**
   * （那是他对这条会话的当下意图，档一律压回等于让他刚做的操作静默失效）。
   */
  model?: string
  /** 工具白名单（**名字**）。未声明 = 不收窄（整份装配目录）。 */
  tools?: readonly string[]
  /**
   * 要挂的 MCP server 名（**只引用** `DALUO_MCP_SERVERS` 里已声明的，不在这里内联配置）。
   *
   * 两态：**省略 = 全都挂**；**`[]` = 一个都不挂**（显式挑零个——装配仍会连那些 server，
   * 但这个档的模型面里没有任何 `mcp__*` 工具）。「不挂任何 MCP」是最省的一档，不是写错。
   */
  mcp?: readonly string[]
  /**
   * 本档可派的子代理角色（引用**其它档**的名字）：给「5 个取证子 agent」这类形态留的口。
   *
   * 三态：**省略 = 继承**进程级的 `subagentRoles`；**`[]` = 显式清空**（这个档不许派任何角色，
   * 也不给派活入口）；**数组 = 覆盖**。
   */
  subagents?: readonly string[]
  /** 正文：这个档的职责与纪律，进 `extraSystem`。 */
  prompt: string
  /**
   * 档来自哪个文件（绝对路径；`parseAgentProfile` 的 source 参数原样存下）。
   *
   * 为什么要有它：同名档可能在**两个**目录里都有（用户级覆盖项目级），而生效的是哪一个从
   * `name` 上看不出来——「本机能跑、容器里行为不同」这类事故没有这个字段就只能靠猜。
   * 判据与审计据此说「用的是哪份」，`/chat` 响应里的 `agentProfile.scope` 也从它派生。
   */
  source?: string
}

/** frontmatter 值 → 字符串列表（三种写法都认：块式列表 / 内联 `[a, b]` / 逗号分隔标量）。 */
function listOf(
  name: string,
  key: string,
  value: FrontmatterValue | undefined,
  opts: { 允许空?: boolean } = {},
): readonly string[] | undefined {
  if (value === undefined) return undefined
  const 项 = (Array.isArray(value) ? value : String(value).split(','))
    .map((s) => s.trim())
    .filter((s) => s !== '')
  if (项.length === 0) {
    // `subagents: []` / `mcp: []` 与 `tools: []` **不是一回事**：前两者是「显式挑零个」
    // （不继承进程级角色 / 一个 MCP 工具都不挂），后者是写错了（空工具面没有意义）。
    if (opts.允许空 === true) return []
    throw new Error(`agent 档 ${name}：${key} 声明了但没有有效值（空列表等于写错了，不是「没有」）`)
  }
  return 项
}

/**
 * 解析一份档（纯函数，判据直测）。
 * @param source - 报错定位**并写进 `AgentProfile.source`**（真实文件路径或 `<name>.md>`）。
 */
export function parseAgentProfile(name: string, text: string, source = `<${name}.md>`): AgentProfile {
  if (name.trim() === '') throw new Error('agent 档名不得为空（档名就是请求里 agentProfile 的值）')
  if (Buffer.byteLength(text, 'utf8') > MAX_AGENT_PROFILE_BYTES) {
    throw new Error(`agent 档超过 ${MAX_AGENT_PROFILE_BYTES} 字节上限：${source}（正文会整份进 system）`)
  }
  const { data, body } = splitFrontmatter(text)
  const 未知 = Object.keys(data).filter((k) => !(已知键 as readonly string[]).includes(k))
  if (未知.length > 0) {
    throw new Error(`agent 档 ${name} 有不认识的键：${未知.join('、')}（认识：${已知键.join('、')}）—— 拼错会静默失效，所以这里 fail loud`)
  }
  if (body === '' && Object.keys(data).length === 0) throw new Error(`agent 档是空的：${source}`)
  const model = typeof data.model === 'string' ? data.model.trim() : undefined
  if (model !== undefined && model === '') throw new Error(`agent 档 ${name}：model 不得为空串（不要就整行删掉）`)
  const description = typeof data.description === 'string' ? data.description.trim() : undefined
  const tools = listOf(name, 'tools', data.tools)
  const mcp = listOf(name, 'mcp', data.mcp, { 允许空: true })
  const subagents = listOf(name, 'subagents', data.subagents, { 允许空: true })
  return {
    name,
    ...(description !== undefined && description !== '' ? { description } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(mcp !== undefined ? { mcp } : {}),
    ...(subagents !== undefined ? { subagents } : {}),
    prompt: body,
    source,
  }
}

/**
 * 扫若干目录（**顺序即优先级，先者胜**——调用方把用户级放前面，与人格「用户级覆盖项目级」一致）。
 *
 * 目录不存在 / 不是目录 ⇒ 跳过（「没有档」是合法状态，与技能根同款）；**单个文件坏 ⇒ 抛**
 * （一个拼错的档不该在别的档都能用的时候被静默忽略）。
 */
export function loadAgentProfiles(dirs: readonly string[]): Map<string, AgentProfile> {
  const out = new Map<string, AgentProfile>()
  for (const dir of dirs) {
    let 文件: string[]
    try {
      if (!statSync(dir).isDirectory()) continue
      文件 = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md')).sort()
    } catch {
      continue
    }
    for (const file of 文件) {
      const name = file.slice(0, -'.md'.length)
      if (name === '' || out.has(name)) continue
      const path = join(dir, file)
      out.set(name, parseAgentProfile(name, readFileSync(path, 'utf8'), path))
    }
  }
  return out
}

/** 按名取档；查不到时把**可用清单**带上（否则调用方只能去翻目录才知道自己写错了哪个字）。 */
export function resolveAgentProfile(name: string, profiles: ReadonlyMap<string, AgentProfile>): AgentProfile {
  const 档 = profiles.get(name)
  if (档 === undefined) {
    const 可用 = [...profiles.keys()].sort()
    throw new Error(`未知的 agent 档：${name}（可用：${可用.length === 0 ? '无 —— 先写 .daluo/agents/<name>.md' : 可用.join('、')}）`)
  }
  return 档
}

/**
 * 目录里有哪些档名——**只 `readdir`、不 parse**。
 *
 * 这是 `loadAgentProfile` 失败路径与能力盘点用的：报「可用：…」时不该因为**别的**档写坏了而拿不到清单
 * （那会把「档名写错」和「另一个档有语法错」混成同一条错误）。
 */
export function listAgentProfileNames(dirs: readonly string[]): string[] {
  const out = new Set<string>()
  for (const dir of dirs) {
    try {
      if (!statSync(dir).isDirectory()) continue
      for (const file of readdirSync(dir)) {
        if (!file.toLowerCase().endsWith('.md')) continue
        const name = file.slice(0, -'.md'.length)
        if (name !== '') out.add(name)
      }
    } catch {
      continue
    }
  }
  return [...out].sort()
}

/**
 * 按名取**这一个**档（每 run 只读它，不扫全目录）。
 *
 * 与 `loadAgentProfiles` 的分工：「目录里有什么」（能力盘点）vs「这一轮要哪个」（请求点名的）。
 * 分成两个入口的直接原因是**爆炸半径**：全量扫会 parse 目录里每一个 `.md`，而「单个文件坏 ⇒ 抛」
 * ⇒ 别的 agent 的档拼错一个键，这个 agent 的请求也 400。9 个 agent 是彼此独立的工作流，
 * 不该互相拒绝服务。
 *
 * 顺序即优先级（先者胜，与 `loadAgentProfiles` 同口径由调用方给目录顺序）。
 * 找不到时才回头用 `listAgentProfileNames` 报「可用：…」——那一步只读文件名，便宜且不会因坏档失败。
 */
export function loadAgentProfile(name: string, dirs: readonly string[]): AgentProfile {
  if (name.trim() === '' || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw new Error(`agent 档名不合法：${JSON.stringify(name)}（就是文件名去掉 .md，不许带路径）`)
  }
  for (const dir of dirs) {
    const path = join(dir, `${name}.md`)
    try {
      return parseAgentProfile(name, readFileSync(path, 'utf8'), path)
    } catch (error) {
      // 只有「这一层没有这个文件」才继续找下一层。**文件在、但解析坏了 ⇒ 立刻抛**：
      // 那是请求点名的档，跳过它等于静默换了一套装配。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const 可用 = listAgentProfileNames(dirs)
  throw new Error(`未知的 agent 档：${name}（可用：${可用.length === 0 ? '无 —— 先写 .daluo/agents/<name>.md' : 可用.join('、')}）`)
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
  if (profile.tools === undefined) return catalog
  const 目录 = new Map(catalog.map((t) => [t.name, t]))
  const 可点名 = new Set(opts.允许点名 ?? [])
  const 缺 = profile.tools.filter((n) => !目录.has(n) && !可点名.has(n))
  if (缺.length > 0) {
    throw new Error(
      `agent 档 ${profile.name} 的 tools 白名单里有装配目录里没有的工具：${缺.join('、')}（可用：${[...目录.keys()].sort().join('、')}${可点名.size > 0 ? `；另可点名：${[...可点名].sort().join('、')}` : ''}）`,
    )
  }
  const 白名单 = new Set(profile.tools)
  return catalog.filter((t) => 白名单.has(t.name))
}

/**
 * 把档声明的 `subagents` 转成 `SubagentRole[]`（**同一个注册表，两种用途**：主 agent 用 frontmatter，
 * 子代理用这里）。被引用的档必须声明 `tools`——子代理角色不带工具面就没法办事
 * （`resolveSubagentRoles` 同样会抛，这里提前给出更可读的原因）。
 */
export function profileSubagentRoles(
  profile: AgentProfile,
  profiles: ReadonlyMap<string, AgentProfile>,
): SubagentRole[] {
  if (profile.subagents === undefined) return []
  return profile.subagents.map((name) => {
    const 子 = resolveAgentProfile(name, profiles)
    if (子.tools === undefined || 子.tools.length === 0) {
      throw new Error(`agent 档 ${profile.name} 引用的子档 ${name} 没有声明 tools —— 子代理角色必须给工具白名单`)
    }
    return {
      name: 子.name,
      persona: 子.prompt,
      tools: 子.tools,
      ...(子.model !== undefined ? { model: 子.model } : {}),
    }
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
