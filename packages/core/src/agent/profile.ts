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
 * skills: [analyse-codegen-bug]  # 只按名引用**已发现**的技能（配 `[]` = 这个档没有技能面）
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
 *
 * 这里只管「档文件长什么样、从哪来」；**按档收窄工具面/技能面**（`narrowTools` / `narrowMcpTools` /
 * `narrowSkills`）在 `profile-tools.ts`——那是消费档的一步，与解析/加载是两件事。
 */
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

import { 规范工具名 } from './tools/names.ts'
import type { AgentProfileRoot } from './profile-roots.ts'
import type { SubagentRole } from './tools/subagent.ts'
import { splitFrontmatter, type FrontmatterValue } from '../skill/fs-provider.ts'
import { 诊断单行 } from '../mods/diagnostics.ts'

/** 档文件大小上限（字节）：整份进 system 首段，无上限等于让一个文件把上下文吃满。 */
export const MAX_AGENT_PROFILE_BYTES = 64 * 1024

/** 认识的 frontmatter 键（其余**抛**，见文件头「未知键」注）。 */
const 已知键 = ['description', 'model', 'tools', 'mcp', 'skills', 'subagents', 'disallowedTools'] as const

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
   * 本档**可见的技能**（引用**已发现**的技能名；发现是每 run 一次、跟着工作区走）。
   *
   * 三态与 `subagents` 同形：**省略 = 全量**（逐字等同改动前）；**`[]` = 一个都不要**
   * （skill 工具不注册、listing 不注入——对齐 `mcp: []` 的「资源在、模型面为空」）；
   * **数组 = 只认这几个**。
   *
   * 为什么它属于档：「这个 agent 该知道哪些领域指令」和「它能用哪些工具」是同一层的事。
   * 下游的真实形态就是每档 1–2 个技能（如测试 agent 复用分析 agent 的沙箱脚本），
   * 而发现面是全量 11 个——不收窄就等于把它已有的白名单作废。
   *
   * **点名了不存在的技能 ⇒ 抛**（不静默取交集）：那种情况最常见的原因是「该技能的根这次没读」
   * （`DALUO_SKILL_USER=0` 摘掉了用户级根、`DALUO_SKILL_ROOTS` 没配），静默取交集会让
   * 「档少给了一个技能」永远查不出来。
   */
  skills?: readonly string[]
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
   * 判据与审计据此说「用的是哪份」。
   */
  source?: string
  /** 插件来源（`scope === 'plugin'` 时是 manifest.name；其它来源不填）。 */
  plugin?: string
  /** 插件 agent 被忽略的 frontmatter 键（只对插件来源；项目/用户档仍 fail loud）。 */
  warnings?: readonly string[]
  /** 插件 agent 明确不许用的工具（CC `disallowedTools`；只做减法，不扩大面）。 */
  disallowedTools?: readonly string[]
  /**
   * 这份档来自哪一级目录（只由 `loadAgentProfile` / `loadAgentProfiles` 填，`parseAgentProfile`
   * 不知道目录所以留空）。
   *
   * **由加载循环直接给出，不从 `source` 反推**（`AgentProfileRoot.scope` 的注释里写了为什么）。
   * `/chat` 响应的 `agentProfile.scope` 直接读它。
   */
  scope?: AgentProfileRoot['scope']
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
    // `subagents: []` / `mcp: []` / `skills: []` 与 `tools: []` **不是一回事**：前三者是「显式挑零个」
    // （不继承进程级角色 / 一个 MCP 工具都不挂 / 这个档没有技能面），后者是写错了（空工具面没有意义）。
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
  // 旧名归一（`T-04`）：档是用户手写配置，`tools: [read_file]` 这类旧写法改名后要照旧可用，
  // 否则 `narrowTools` 会抛「装配目录里没有」→ 服务端每个请求 400。
  const tools = listOf(name, 'tools', data.tools)?.map(规范工具名)
  const disallowedTools = listOf(name, 'disallowedTools', data.disallowedTools)?.map(规范工具名)
  const mcp = listOf(name, 'mcp', data.mcp, { 允许空: true })
  const skills = listOf(name, 'skills', data.skills, { 允许空: true })
  const subagents = listOf(name, 'subagents', data.subagents, { 允许空: true })
  return {
    name,
    ...(description !== undefined && description !== '' ? { description } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(disallowedTools !== undefined ? { disallowedTools } : {}),
    ...(mcp !== undefined ? { mcp } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(subagents !== undefined ? { subagents } : {}),
    prompt: body,
    source,
  }
}

/**
 * **插件 agent 的解析**（`spec/plugins-agents-mcp.md`）。
 *
 * 不能复用 `parseAgentProfile`：它对未知键 fail loud，而 CC/Wave 的插件 agent 常带
 * `color/disallowedTools/background/...`；整档报错会让插件 agent 全部不可用。
 *
 * 安全口径（与 CC 一致）：`permissionMode` / `hooks` / `mcpServers` **故意忽略**——插件是第三方
 * 代码，单个 agent 文件不能静默扩权；plugin 级 MCP/hooks 才是安装期信任边界。
 */
export function parsePluginAgentProfile(
  name: string,
  text: string,
  source: string,
  plugin: string,
  pluginRoot: string,
): AgentProfile {
  if (Buffer.byteLength(text, 'utf8') > MAX_AGENT_PROFILE_BYTES) {
    throw new Error(`agent 档超过 ${MAX_AGENT_PROFILE_BYTES} 字节上限：${source}`)
  }
  const { data, body } = splitFrontmatter(text)
  const 支持 = new Set(['description', 'model', 'tools', 'skills', 'subagents', 'disallowedTools', 'disallowed_tools', 'mcp'])
  const 忽略 = new Set([
    'name', 'permissionMode', 'hooks', 'hook', 'mcpServers',
    'color', 'background', 'memory', 'isolation', 'effort', 'maxTurns',
  ])
  const warnings: string[] = []
  for (const key of Object.keys(data)) {
    if (支持.has(key)) continue
    warnings.push(
      忽略.has(key)
        ? `插件 agent ${name} 的 ${key} 已忽略（大罗无对应能力，或按 CC 安全口径不解析）`
        : `插件 agent ${name} 的未知键 ${key} 已忽略`,
    )
  }
  const modelRaw = typeof data.model === 'string' ? data.model.trim() : undefined
  const model = modelRaw === undefined || modelRaw === '' || modelRaw.toLowerCase() === 'inherit'
    ? undefined
    : modelRaw
  const description = typeof data.description === 'string' ? data.description.trim() : undefined
  const 工具映射: Record<string, string> = {
    Read: 'read', Write: 'write', Edit: 'edit', MultiEdit: 'multiedit',
    Grep: 'grep', Glob: 'glob', Bash: 'bash', WebFetch: 'web_fetch', WebSearch: 'web_search',
    TodoWrite: 'todo_write', Task: 'subagent', Skill: 'skill', ExitPlanMode: 'exit_plan_mode',
    EnterPlanMode: 'enter_plan_mode', AskUserQuestion: 'ask_user_question',
  }
  const 映射工具 = (n: string): string | undefined =>
    工具映射[n] ?? (/^[a-z][a-z0-9_]*$/.test(n) || n.startsWith('mcp__') ? n : undefined)
  const rawTools = listOf(name, 'tools', data.tools)
  // CC 的 `tools: "*"` = 不收窄；别把它当字面工具名（否则选中时 400）。
  const tools = rawTools?.includes('*')
    ? undefined
    : rawTools?.flatMap((n) => {
      const 映射 = 映射工具(n)
      if (映射 === undefined) {
        warnings.push(`插件 agent ${name} 的 tools 项 ${n} 没有对应的大罗工具，已忽略`)
        return []
      }
      return [映射]
    })
  const disallowedTools = listOf(name, 'disallowedTools', data.disallowedTools ?? data.disallowed_tools)?.flatMap((n) => {
    const 映射 = 映射工具(n)
    return 映射 === undefined ? [] : [映射]
  })
  const mcp = listOf(name, 'mcp', data.mcp, { 允许空: true })
  const skills = listOf(name, 'skills', data.skills, { 允许空: true })
  const subagents = listOf(name, 'subagents', data.subagents, { 允许空: true })
  // 用拼接构造：本仓工具名结构门会把单引号里的 `${大写常量}` 当成常量插值没生效
  const 根变量 = (名: string): string => '$' + '{' + 名 + '}'
  const prompt = body
    .replaceAll(根变量('CLAUDE_PLUGIN_ROOT'), pluginRoot)
    .replaceAll(根变量('WAVE_PLUGIN_ROOT'), pluginRoot)
  return {
    name,
    ...(description !== undefined && description !== '' ? { description } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(disallowedTools !== undefined && disallowedTools.length > 0 ? { disallowedTools } : {}),
    ...(mcp !== undefined ? { mcp } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(subagents !== undefined ? { subagents } : {}),
    prompt,
    source,
    scope: 'plugin',
    plugin,
    ...(warnings.length > 0 ? { warnings: warnings.map((w) => 诊断单行(w)) } : {}),
  }
}

/** load 前对插件档再复检一次（scan 与 load 之间可能被换软链/硬链/巨型文件）。 */
function 读插件档(root: AgentProfileRoot, path: string): string {
  const 包根 = realpathSync(dirname(root.dir))
  const real = realpathSync(path)
  const rel = relative(包根, real)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`插件 agent 越界：${path}`)
  }
  const st = statSync(real)
  if (!st.isFile() || st.nlink > 1) throw new Error(`插件 agent 不是普通文件/硬链接：${path}`)
  if (st.size > MAX_AGENT_PROFILE_BYTES) throw new Error(`插件 agent 超过 ${MAX_AGENT_PROFILE_BYTES} 字节上限：${path}`)
  return readFileSync(real, 'utf8')
}

/**
 * 扫若干目录（**顺序即优先级，先者胜**——调用方把用户级放前面，与人格「用户级覆盖项目级」一致）。
 *
 * 目录不存在 / 不是目录 ⇒ 跳过（「没有档」是合法状态，与技能根同款）；**单个文件坏 ⇒ 抛**
 * （一个拼错的档不该在别的档都能用的时候被静默忽略）。
 */
export function loadAgentProfiles(roots: readonly AgentProfileRoot[]): Map<string, AgentProfile> {
  const out = new Map<string, AgentProfile>()
  for (const root of roots) {
    const { dir, scope } = root
    let 文件: { name: string; path: string }[]
    try {
      if (root.files !== undefined) {
        文件 = [...root.files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, path]) => ({ name, path }))
      } else {
        if (!statSync(dir).isDirectory()) continue
        文件 = readdirSync(dir)
          .filter((f) => f.toLowerCase().endsWith('.md'))
          .sort()
          .map((f) => ({ name: f.slice(0, -'.md'.length), path: join(dir, f) }))
      }
    } catch {
      continue
    }
    for (const { name, path } of 文件) {
      if (name === '' || out.has(name)) continue
      const text = scope === 'plugin' ? 读插件档(root, path) : readFileSync(path, 'utf8')
      const parsed = scope === 'plugin'
        ? parsePluginAgentProfile(name, text, path, root.plugin ?? '', dirname(dir))
        : parseAgentProfile(name, text, path)
      out.set(name, { ...parsed, scope, ...(root.plugin === undefined ? {} : { plugin: root.plugin }) })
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
export function listAgentProfileNames(roots: readonly AgentProfileRoot[]): string[] {
  const out = new Set<string>()
  for (const root of roots) {
    if (root.files !== undefined) {
      for (const name of root.files.keys()) if (name !== '') out.add(name)
      continue
    }
    try {
      if (!statSync(root.dir).isDirectory()) continue
      for (const file of readdirSync(root.dir)) {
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
 *
 * `scope` 由命中的那一层**直接带上**（不是从 `source` 反推）：循环里本来就知道命中第几个根。
 */
export function loadAgentProfile(name: string, roots: readonly AgentProfileRoot[]): AgentProfile {
  if (name.trim() === '' || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw new Error(`agent 档名不合法：${JSON.stringify(name)}（就是文件名去掉 .md，不许带路径）`)
  }
  for (const root of roots) {
    const path = root.files !== undefined ? root.files.get(name) : join(root.dir, `${name}.md`)
    if (path === undefined) continue
    try {
      const text = root.scope === 'plugin' ? 读插件档(root, path) : readFileSync(path, 'utf8')
      const parsed = root.scope === 'plugin'
        ? parsePluginAgentProfile(name, text, path, root.plugin ?? '', dirname(root.dir))
        : parseAgentProfile(name, text, path)
      return { ...parsed, scope: root.scope, ...(root.plugin === undefined ? {} : { plugin: root.plugin }) }
    } catch (error) {
      // 只有「这一层没有这个文件」才继续找下一层。**文件在、但解析坏了 ⇒ 立刻抛**：
      // 那是请求点名的档，跳过它等于静默换了一套装配。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const 可用 = listAgentProfileNames(roots)
  throw new Error(`未知的 agent 档：${name}（可用：${可用.length === 0 ? '无 —— 先写 .daluo/agents/<name>.md' : 可用.join('、')}）`)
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
    // 身份校验不能只看名字：user/project 里可以有字面 `<plugin>:x` 的文件；
    // 插件名重复时也只能靠 scope+plugin 判断“是不是同一个包”。
    if (profile.scope === 'plugin' && (子.scope !== 'plugin' || 子.plugin !== profile.plugin)) {
      throw new Error(`插件 agent ${profile.name} 的 subagents 只能引用同插件（收到：${name}）`)
    }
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


/**
 * 解析并加载父档声明的子档，产出 `SubagentRole[]`（server 与 CLI 共用）。
 *
 * 插件父档的子档只从同插件 root 取（项目字面 `p:x.md` 不能 shadow）；身份按 `scope+plugin`
 * 由 `profileSubagentRoles` 再校验。缺子档/坏子档照常抛，由调用方按输入错误回。
 */
export function resolveAgentSubagentRoles(
  profile: AgentProfile,
  roots: readonly AgentProfileRoot[],
): SubagentRole[] {
  if (profile.subagents === undefined) return []
  const 表 = new Map<string, AgentProfile>([[profile.name, profile]])
  const 子档目录们 = profile.scope === 'plugin'
    ? roots.filter((r) => r.scope === 'plugin' && r.plugin === profile.plugin)
    : roots
  for (const 子名 of profile.subagents) {
    if (profile.scope === 'plugin' && !子名.startsWith(`${profile.plugin ?? ''}:`)) {
      throw new Error(`插件 agent ${profile.name} 的 subagents 只能引用同插件（收到：${子名}）`)
    }
    if (!表.has(子名)) 表.set(子名, loadAgentProfile(子名, 子档目录们))
  }
  return profileSubagentRoles(profile, 表)
}

export { agentProfileRoots } from './profile-roots.ts'
