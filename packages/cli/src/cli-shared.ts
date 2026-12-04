/** CLI 共享 helper（run/chat 共用）：极简 .env 读取 + session 目录构造 + 默认安全装配。 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'

import { confirmChannelsOf, policyKnobsOf } from './permission-mode.ts'
import { CliUsageError } from './errors.ts'

import {
  assembleDecisionContext, goalModeFromEnv, mergeTools,
  daluoTools,
  LlmClient, loadLlmConfig, SkillRegistry, skillRootsFromEnv,
  // 项目布局约定 + MCP 装配已移入 core：这里 import 供本文件内部使用，并在下方转出
  daluoDirOf, sessionsDirOf, sessionIndexFileOf, resolveSessionIndex, makeNewSessionLogFile,
  projectMemoryFile, globalMemoryFile, toolResultsDirOf, mcpAssemblyFromEnv,
  agentAllowedNames, agentProfileRoots, applyAgentProfile, narrowSkills, parseMcpServersEnv, resolveAgentSubagentRoles,
  assembleTools, pluginMcpServers, sessionBudgetFromEnv, sessionCompactBudget, smallEditLinesFromEnv, verifyBudgetFromEnv, parsePlanModeEnv,
  loadSettingsForProject, loadSettingsSync, SETTING_AGENT_PERSONA_FILE, SETTING_PERMISSION_READ_ROOTS, SETTING_PERMISSION_RULES,
  SETTING_PERMISSION_READ_ONLY_PROGRAMS, 外部Hook配置, SETTING_PLUGINS_DISABLED,
} from '@daluo/core'
// 内部实现面：项目规范的读取是**管道件**（不是 SDK 契约），故走 internal（spec/sdk-surface.md）
import type { SessionCompactBudget } from '@daluo/core'
import { loadProjectDocs, projectDocsDisabled, projectDocsOptions } from '@daluo/core/internal'
import type { PricingTable, ProjectDocs } from '@daluo/core/internal'
// 内部实现面（管道件）——不是 SDK 契约，故走 `@daluo/core/internal`（spec/sdk-surface.md）
import {
  createEscalationTool,
  createSessionSearchTool, ProfileEscalation, escalationTtlMsFromEnv, globalSettingsFile,
  // `/allow-dir`（刀64）要持久化只读根：读写设置是**管道件**，故走 internal（同 `auth.ts` 的 `authorizations`）
  saveSettings, setSetting, stringListSetting, 顶层错位提示,
  // 会话授权账本（刀67）：`allow-session` 的写门（读门在 dispatch，两处指向同一实例）
  createSessionGrants, type SessionGrants,
  // 用户权限规则表（刀66）：设置里的 `permission.rules` 解析成匹配器，装配时交给 policy
   解析权限规则, type PermissionRule,
  建技能命令执行器, dispatchPreExecute,
  SkillGrants,
  // 规则自证（P1-04）：样例真跑一遍匹配器 —— 装配层提供「工具名 → 声明」与基点，判定本身在 core
  校验规则自证, toolMetaOf, 遮蔽检测, type 规则自证, type 遮蔽,
} from '@daluo/core/internal'
import { resolveLlmEnv, userConfigDir } from './user-config.ts'
import { resolvePersona } from './persona.ts'
import { 技能注册表 } from './skill-assembly.ts'
// 可读根的**来源**（刀71）：装配层只产出数据，文案在 `read-roots.ts`（面板与回执共用一份）
import type { ReadRootEntry, ReadRootSource, RemoveReadRootResult } from './read-roots.ts'
import { Context } from '@daluo/cordis'
import { 收孤儿 } from '@daluo/core/internal'
import type {
  Tool, McpEnvServer, McpServerHandle, PolicyProfile, ToolAssembly, RunBudget, LlmConfig,
} from '@daluo/core'
// computer use 能力包（2026-11-05 拆出 core）：CUA 工具 + 同意对象由载体（这里与 server / mcp）装配。
import { createComputerUseForWorkspace, type CuaConsent } from '@daluo/computer-use'
// terminal 能力包（2026-11-05 拆出 core，第 3 刀）：模型侧常驻 shell 工具由载体装配。
import { createTerminalTool } from '@daluo/terminal'
// memory 能力包（2026-11-05 拆出 core，第 5 刀）：三工具由载体装配（引擎与 SDK 记忆面都在能力包）。
import { forgetTool, recallTool, rememberTool, restoreMemoryStores, type MemoryStores } from '@daluo/memory'
import { createLspAssemblyForEnv } from '@daluo/lsp'

import { 读项目env } from './project-env.ts'

// `loadDotEnv` 已搬到 `project-env.ts`（与「项目 .env 的信任边界」同一模块）：这里 re-export
// 保持既有调用方（user-config / serve 的 LLM 链）一处不动。
export { loadDotEnv } from './project-env.ts'

/**
 * 项目布局约定（`.daluo/` 路径、记忆/索引装配）**已移入 core**（单一来源）——这里转出以兼容
 * 既有调用方。为什么搬：HTTP/MCP 入口要按同一约定读写，否则「HTTP 与 CLI 共享同一份项目记忆」
 * 这类承诺会悄悄失效（真实漂移：server 曾漏 restore `global`、且不认 `DALUO_SEARCH_INDEX`）。
 */
export {
  daluoDirOf, sessionsDirOf, sessionIndexFileOf, resolveSessionIndex, makeNewSessionLogFile,
  projectMemoryFile, globalMemoryFile, toolResultsDirOf,
}
// 记忆引擎（2026-11-05 拆出 core，第 5 刀）：restoreMemoryStores 转出改从能力包来——
// 路径约定仍在 core（上面那行），引擎对象（MemoryStores/MemoryLog）在 @daluo/memory。
export { restoreMemoryStores } from '@daluo/memory'

/**
 * 插件加载超时（`G9-07`）：`DALUO_PLUGIN_LOAD_TIMEOUT_MS` —— 缺省 10s、上限 300s、`0` = 关闭。
 * **坏值 fail loud**（与 env 旋钮既有纪律一致）：写错了要当场知道，而不是悄悄落回缺省。
 */
export function pluginLoadDeadlineMsFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.DALUO_PLUGIN_LOAD_TIMEOUT_MS
  if (raw === undefined || raw.trim() === '') return 10_000
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) throw new Error(`DALUO_PLUGIN_LOAD_TIMEOUT_MS 非法：'${raw}' —— 须为 ≥0 的整数（毫秒；0 = 关闭超时）`)
  if (n > 300_000) throw new Error(`DALUO_PLUGIN_LOAD_TIMEOUT_MS 超上限：${n} > 300000（上限 5 分钟）`)
  return n
}

/** 解析 DALUO_PROFILE env（缺省 danger-full；低档 = escalation 起步档）。 */
export function parseProfileEnv(env: Record<string, string | undefined>): PolicyProfile {
  const p = env.DALUO_PROFILE
  return p === 'read-only' || p === 'workspace' || p === 'danger-full' ? p : 'danger-full'
}

/**
 * 危险模式（`DALUO_DANGER=1`，缺省关）：**不挂 Guardian 审查 + 权限档固定 danger-full**。
 *
 * 为什么要这个开关：Guardian 是**执行前的一次 LLM 审查**（`core/src/agent/guardian.ts`），它把
 * `review` 这一态实现成「直接回一条 error 给模型」——于是模型被告知「需人工 review」却没有人可问，
 * 只能自己绕路；误报（例如只读命令里出现 `.env` 字样）在会话里表现为**反复卡住**。
 * 用户要的是一条「我信这个仓库，别再问我」的路。
 *
 * **它不是「不设防」**：policy 仍在的 deny（跨根写、`.git` 写、凭据短名单、逃逸）、工具参数校验、
 * `--trust` 的目录边界全都照旧，少掉的**只有执行前那一次 LLM 审查**。
 *
 * 与既有先例同款（`DALUO_SESSION_AUTO_TITLE` / `DALUO_PLUGINS` / `DALUO_INVARIANTS`）：
 * **显式 env、缺省关**，且开启时**出声**（`spec/plugin-system.md` 决策 7：装了什么要看得见）。
 */
export function dangerModeFromEnv(env: Record<string, string | undefined>): boolean {
  const v = (env.DALUO_DANGER ?? '').trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'on' || v === 'yes'
}

/**
 * escalation 装配：DALUO_PROFILE 为低档（read-only/workspace）时，创建会话级 ProfileEscalation，
 * 返回 { profile, escalation }（getProfile 喂 policy + escalation 工具）。缺省 danger-full 返回 undefined（无需升级）。
 */
export function setupEscalation(profile: PolicyProfile): { escalation: ProfileEscalation } | undefined {
  if (profile === 'danger-full') return undefined
  return { escalation: new ProfileEscalation(profile) }
}

/**
 * 终端确认通道（spec/agent-complete.md G4）：有 tty 才可用，无 tty 返回 undefined——
 * 保持 fail-safe（无通道 → policy ask 拒绝、escalate 不暴露给模型）。
 * 问答语义同 chat：y/yes 放行，空/n/no 拒，无法识别则重问；EOF/中断 → 拒（不炸）。
 * readline 惰性创建：只在真要确认时占用 stdin（run 单发场景不需要常驻）。
 */
export function createConfirmChannel(opts: {
  isTTY: boolean
  /** 注入问答（测试）；缺省用真 readline。 */
  question?: (prompt: string) => Promise<string>
}): ((question: string) => Promise<boolean>) | undefined {
  if (!opts.isTTY) return undefined
  return async (question: string): Promise<boolean> => {
    let ask = opts.question
    let close: (() => void) | undefined
    if (!ask) {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      ask = (p: string) => rl.question(p)
      close = () => rl.close()
    }
    try {
      for (;;) {
        const line = await ask(`${question} [y/N] `)
        const t = line.trim().toLowerCase()
        if (t === 'y' || t === 'yes') return true
        if (t === '' || t === 'n' || t === 'no') return false
      }
    } catch {
      return false // EOF/中断 → 拒（fail-safe 偏拒）
    } finally {
      close?.()
    }
  }
}

export interface SessionSetup {
  llm: LlmClient
  /**
   * 装配用的 LLM 配置（`spec/token-meter.md` §Solution 3）：CLI 入口据此给 `TokenEstimator` 设初始密度
   * （`charsPerTokenOf`）。**暴露它而不是给 `LlmClient` 加 getter**：`client.ts` 满篇 `file:line` 引用，
   * 加一个 getter 会把它们全部位移。
   */
  llmConfig: LlmConfig
  decision: Context
  /**
   * 目标模式（`spec/a2-plan-goal.md` 演进）：**用户显式开启**（`DALUO_GOAL=1`），缺省关。
   * 开启后才有 `goal` 工具与"有活跃目标必须显式表态"那条契约。
   */
  goalMode: boolean
  /**
   * 本会话的工具表 = 内置 + **插件贡献的**（`spec/plugin-tools.md` 决策 4）。
   * 调用方**一律用它**，别再用 `assembly.tools`——那只是内置那一半，漏了插件工具。
   */
  tools: readonly Tool[]
  profile: PolicyProfile
  /** 低档起步的运行时升级器（danger-full 时 undefined——无需升级）。 */
  escalation?: ProfileEscalation
  /** policy 消费的可变 profile 读取器（escalation 提升后反映新档）。 */
  getProfile: () => PolicyProfile
  /**
   * `--permission-mode dontAsk`：**只拒不问**。入口据此**不把确认通道递给 runner**——
   * policy 之外的路径（用户插件的 `tools/pre-execute` 可以直接返回 ask）也只有这样才真不弹。
   */
  permissionModeAutoDeny: boolean
  memory: MemoryStores
  /**
   * 本次会话的人格（`spec/system-prompt.md` 决策 9）：`--persona` 或设置 `agent.personaFile`
   * 解析出的身份文本 + 记忆归属 id。缺省 undefined = 缺省编程 agent（入口不再各自读人格文件）。
   */
  persona?: { id: string; text: string }
  /** `--agent` 应用结果：给 entry 递 runner 的字段。 */
  agentPrompt?: string
  agentToolAllowlist?: readonly string[]
  agentSkillAllowlist?: readonly string[]
  agentSubagentRoles?: readonly import('@daluo/core').SubagentRole[]
  /** 内核装配 + CUA 扩层（cuaConsent 由 CLI 侧装配补上——core 的 ToolAssembly 已无此字段）。 */
  assembly: ToolAssembly & { cuaConsent?: CuaConsent }
  logFile: string
  sessionId: string
  /** 确认通道（无 tty 时 undefined）。调用方传给 runner 的 askUser。 */
  confirm?: (question: string) => Promise<boolean>
  /** 技能注册表（spec/skill.md）：调用方传给 runner，由 runner 列候选 + 装配 skill 工具。 */
  skills: SkillRegistry
  /**
   * 本次会话的技能运行时（`spec/builtin-skills.md` §3/§4）：授权集合随技能加载累积，run 开始清空。
   * 调用方交给 runner 的 `skillRuntime`，**同一个对象**也是 policy `rules` 取值函数的来源。
   */
  skillGrants: SkillGrants
  /** 技能正文插值的执行器（policy 判 allow 才跑；低档不跑）。 */
  skillExec: import('@daluo/core').SkillCommandExecutor
  /** 当前 run 的会话事实（sessionId / plan 档）：入口开跑前写入，执行器判定用。 */
  skillRunContext: { sessionId?: string; mode?: 'plan' | 'normal' }
  /**
   * 工作区自带的规范（`AGENTS.md` / `CLAUDE.md` / 用户级 `~/.claude/CLAUDE.md`）——
   * 会话建立时读一次，**每个 runner.run 都要带上它**（`spec/system-prompt.md` 决策 6：
   * 规范要进静态 system，否则 agent 会按自己的通用习惯改这个仓的代码）。
   * 三份都没有 ⇒ undefined（零回归）。
   */
  projectDocs?: ProjectDocs
  /** `DALUO_PROJECT_DOCS=off` 的生效值（入口按它递给 runner，让子目录懒注入同开同关）。 */
  projectDocsDisabled: boolean
  /**
   * 运行预算（spec/budget.md「产品入口缺省」）：产品主会话缺省 `maxTurns: 200`
   * （`DALUO_SESSION_MAX_TURNS` 可覆盖）。**每个 runner.run 都要带上它**——
   * 不带的打转会话只能撞 Scheduler 步数护栏（抛异常，用户看不到原因）。
   */
  budget: RunBudget
  /**
   * 定价表（`spec/pricing.md`，`G7-31`）：`pricing.models` 配了才有——`budget.maxCost` 要用它计价。
   * 坏配置 ⇒ 这里**出声并置空**（随后 runner 若发现「设了 maxCost 却无定价」会明确报错，
   * 那才是用户该看到的答案，而不是成本恒 0 的静默失效）。
   */
  pricing?: PricingTable
  /**
   * 验证者预算（spec/a2-plan-goal.md A2b-6）：缺省 60 轮 / 10 分钟，
   * `DALUO_VERIFY_MAX_TURNS` / `DALUO_VERIFY_MAX_MINUTES` 可放宽。
   * **验证者是阻塞式调用**（父级全程等），所以它的上限直接等于用户要等的墙钟——不当成可选项。
   */
  verifyBudget: RunBudget
  /**
   * **小改动豁免阈值**（行，2026-11-27）：单文件 + 改动 ≤ N 行 + 跑过成功验证 ⇒ 不另起验证者会话。
   * `DALUO_VERIFY_SMALL_EDIT_LINES`（`0` = 关闭分级）。
   */
  smallEditLines: number
  /**
   * 长会话压缩预算（spec/compaction.md 演进节）：**窗口取客户声明的 provider 值**（`DALUO_LLM_CONTEXT_WINDOW_TOKENS`），未声明则按保守兜底 128k；保留条数缺省 40、`DALUO_SESSION_KEEP_MESSAGES` 可覆盖。
   * **五个产品入口共用这一份**——先前 chat/server 各写一份字面量，run/tui/mcp 三处一个都没有。
   * `keepTokens`（保留窗口的 token 上限）是 `sessionCompactBudget` **一直就返回**的第三个字段，
   * 此前这个类型只声明了两个 ⇒ 壳侧读不到它（刀17e `/compact` 要与自动压缩用同一个窗口才发现）。
   * `enableLlmSummary`（`DALUO_SESSION_LLM_SUMMARY`，刀28）同理：它是**自动压缩**的摘要来源，
   * 缺省规则摘要；不声明它就又变成「函数返回了、类型看不见、消费者读不到」。
   *
   * **手抄表已删**（`P1-29` 第二批）：上面那两句话说完之后**又漂了一次**——`reserveOutputTokens` /
   * `bufferTokens` 加进返回值时这两个手抄声明没跟上。现在直接用 `SessionCompactBudget`
   * （= `ReturnType<typeof sessionCompactBudget>`），结构上不可能再漂。
   */
  compact: SessionCompactBudget
  /**
   * 项目级设置里**被忽略**的键（`spec/settings.md` 作用域缺口段）。
   *
   * `<cwd>/.daluo/settings.json` 是**仓库带进来的内容**，只有 `可项目级键` 白名单里的键生效；
   * 其余（`permission.*` / `llm.*` / 拼错的键名 …）一律忽略，但**必须如实告知**——
   * 静默忽略正是这个仓一直在防的那类失败（用户以为设上了，实际读的是缺省）。
   */
  projectSettings: { 被忽略: string[] }
  /**
   * 计划模式档（spec/plan-mode.md 演进节「auto 档」）：由 env `DALUO_PLAN_MODE` 定，
   * 缺省 `auto`（改动意图 + 大工作区 → 启动即进计划模式）。`--plan` / `--no-plan` 可按次覆盖。
   */
  planMode: import('@daluo/core').PlanModeChoice
  /**
   * **请求不变式检查**（spec/llm-transport.md 演进3）：`DALUO_INVARIANTS=1` 开，**缺省关**。
   * 开了之后每次请求都会 `EventLog.restore` 全量重放一遍会话日志再与真发出去的消息比对
   * （一次检查 = 一次全量 JSONL IO）⇒ 只当 dev/测试用的诊断开关，不做产品缺省。
   * 三个 CLI 入口同源取它（与 budget/compact 同款：不再各写一份「漏了就不生效」的读取）。
   */
  /**
   * 危险模式（`DALUO_DANGER=1`，见 `dangerModeFromEnv`）：不挂 Guardian + 权限档固定 danger-full。
   * 壳层用它决定要不要在状态栏/启动行提醒（**安全面被改动这件事要看得到**）。
   */
  danger: boolean
  /** **运行中**开关危险模式（刀62）：TUI 的 `/danger` 用它——改的是本进程的档位与 Guardian 的审查开关，不写设置。 */
  setDanger: (on: boolean) => void
  /** 当下是不是危险模式（`setDanger` 之后**立刻**反映；`danger` 那个字段只是装配时的快照）。 */
  isDanger: () => boolean
  /**
   * 当下**可读的根**（刀64）：`cwd` 之外的那几份——技能根（`DALUO_SKILL_ROOTS`）+ 设置里的
   * `permission.readRoots` + 本会话用 `/allow-dir` 加进来的。`/allow-dir` 无参时列它。
   */
  readRoots: () => string[]
  /**
   * **可读根 + 来源**（刀71）：面板要标「这条是哪来的」，`rm` 也要按来源分句说后果。
   * 顺序与 `readRoots()` **完全一致**（同一个数组派生，1-based 序号两边对得上）。
   */
  readRootsWithSource: () => ReadRootEntry[]
  /**
   * 显式加一个**只读**根（刀64，对应 claudecode 的 `/add-dir`、opencode 的 `external_directory`）：
   * 加完 `read`/`grep`/`glob` 就能读它，**`write`/`edit` 仍旧拒**（policy 的双根只在只读工具上生效）。
   *
   * `保存: true` ⇒ 一并写进设置 `permission.readRoots`（跨项目、跨会话）；否则只在本会话生效。
   * 失败（路径不存在/不是目录）**抛错**，由壳如实回执——静默成功是这里最坏的结果。
   */
  allowReadRoot: (dir: string, opts?: { 保存?: boolean }) => Promise<{ dir: string; 已在列: boolean; 保存: boolean; 文件?: string }>
  /**
   * 撤掉一个可读根（刀71，`/allow-dir rm <序号>`）：**内存立刻生效**（policy 读的同一数组），
   * 来自设置的连盘一起删（按内容删，手改过盘也对得上）。
   *
   * **删不掉的来源要说出来**：技能根来自 env，内存删了下次启动还会回来——回执必须点明
   * （见 `read-roots.ts` 的 `可读根删除回执`）。越界/非整数**抛错**，不静默。
   */
  removeReadRoot: (序号: number) => Promise<RemoveReadRootResult>
  /**
   * **本会话的授权账本**（刀67）：`allow-session`（「本会话总是允许」）的**写门**。
   *
   * 读门在 dispatch（`RunInput.sessionGrants`，命中就免这道确认），写门在**拿到答案的那一侧**——
   * server 是 `ask-channel`，TUI 是 `buildSession` 里包了一层 `askPermission`。
   * 两处指向**同一个实例**（宿主注入），所以「批了就生效」不需要额外同步。
   * 纯内存、绝不落盘（`scope: 'session'` 的全部意义就是进程结束即失效）。
   */
  sessionGrants: SessionGrants
  /**
   * **把一条规则写进用户设置**（刀67b）：确认条上「总是允许（写进设置）」的落盘口。
   *
   * 两件事一次做完，缺一件那个按钮就是假的：
   * ① **内存那份立刻生效**——`权限规则` 与交给 policy 的是**同一个数组**（policy 每次 dispatch 现读），
   *    所以推进去之后**本轮里的下一次调用**就免问了（不用重启、不用重装配）；
   * ② **落盘**——去重后写进 `permission.rules`，返回**写到哪个文件**（持久化必须可追溯）。
   *
   * 抛错 = 写不进去（权限/磁盘/格式）。调用方（`tui/session.ts`）要把它**变成给用户看的一句话**，
   * 不许静默降级成「只放这一次」（那与按钮上写的字不符）。
   */
  persistPermissionRule: (rule: PermissionRule) => Promise<{ 文件: string; 已在: boolean }>
  /**
   * **当下生效的权限规则**（刀69 `/permissions`）：内存那份的**副本**——调用方拿去排版，
   * 拿到活引用就会在下一帧印出与刚才不一致的表（同 `readRoots` 的理由）。
   *
   * 它与盘上那份可能不同步：`persistPermissionRule` 推的是内存，用户手改的是盘。
   * 这条命令看的是**真正在生效的那份**（policy 每次 dispatch 现读它），不是设置文件的快照。
   */
  permissionRules: () => PermissionRule[]
  /**
   * **每条规则的自证结果**（`P1-04`）：拿规则自带的 `examples` 真跑一遍匹配器。
   *
   * 为什么放在装配层：自证需要「工具名 → 声明（shell / 路径类）」与**执行基点**——这两样只有这里
   * 同时握着；判定本身在 core 的 `校验规则自证`（纯函数，不碰 IO）。算一遍很便宜（一次匹配/样例），
   * 故不缓存：每次问都按**当下**的规则表算，删完一条就跟着变。
   */
  permissionProofs: () => 规则自证[]
  /**
   * **规则遮蔽报告**（`P1-08`）：哪几条规则被别的规则整个/部分覆盖 ⇒「你写的这条 allow 永远不会生效」。
   *
   * 与自证同源同口径（工具表 + 基点都只有这里握着）；判定是 core 的 `遮蔽检测`（纯函数）。
   * 同样**不缓存**：删一条规则之后「原来被它遮蔽的那条」立刻不遮蔽了，缓存会让面板说谎。
   */
  permissionShadows: () => 遮蔽[]
  /**
   * **删掉一条权限规则**（刀69 `/permissions rm <n>`）：内存与盘上一起删。
   *
   * 缺任何一半都会说谎：只删盘 ⇒ 本会话还在按旧规则免问（用户以为删掉了）；只删内存 ⇒
   * 重启后它又回来了（用户以为永远删掉了）。
   *
   * `序号` 是 `permissionRules()` 那份的**下标**（面板负责把用户看到的 1-based 号换算过来）。
   * 越界 ⇒ 抛错（装配层也挡一道：越界静默不动会让回执说「删了」而实际没删）。
   * 盘上按**内容**删（不是按同一个下标）：用户手改过的文件里，条目的顺序/条数可能已经与内存不同。
   */
  removePermissionRule: (序号: number) => Promise<{ 移除: PermissionRule; 文件: string }>
  invariants: boolean
  /**
   * **显式缓存断点**（`spec/llm-transport.md` 演进「显式断点」，`G1-03`）：`DALUO_LLM_CACHE_BREAKPOINTS=1` 开，
   * **缺省关**。它只对**要断点的路线**（Anthropic 系：不标点就是 0 命中，实测 11k tokens 也一条不给）有收益；
   * 对自动前缀缓存的几家（DeepSeek / OpenAI）插它纯属多余字段。三个 CLI 入口同源取它。
   */
  cacheBreakpoints: boolean
  /**
   * **自动标题**（`G3-41`）：`DALUO_SESSION_AUTO_TITLE=1` 开，**缺省关** —— 它多一次 LLM 调用。
   * 开了之后：一次性 `run` / 交互 `chat` 在会话**跑完**时（若还没落过任何标题事件）生成一个标题；
   * 用户起的名字与已生成的标题**一个都不覆盖**。
   */
  autoTitle: boolean
}

/**
 * 会话装配（run/tui 共用，spec/agent-complete.md G4）：policy + guardian + escalation + 工具一处收口。
 *
 * 此前三入口（chat/run/tui）各自内联装配而漂移——`escalate` 工具只在 chat 注册，
 * run/tui 在低档 profile 下 ask 类动作**永远无法升级、直接拒**。收口后不可能再漏。
 *
 * escalate 注册条件：低档 profile **且有确认通道**——无通道等于无人可审批，暴露给模型只会空转
 * （对齐 ask_user_question 的「无通道=模型不可见」先例）。
 */
/**
 * 产品工具装配（第 6 刀）：内核 `assembleTools` + LSP 注入——env 解析/探测/单 manager 在
 * @daluo/lsp（`createLspAssemblyForEnv`），内核管合并与 close 收口。MCP 面与判据共用这一份
 * （暴露面同源：agent 面有 LSP 工具，MCP 面就也有）；chat/tui 走 setupSession（内部同款）。
 */
export async function assembleProductTools(input: {
  cwd: string
  env: Record<string, string | undefined>
  /** 用户配置目录（测试/宿主注入；缺省按进程 env）。 */
  configHome?: string
}): Promise<ToolAssembly> {
  const 配置根 = input.configHome ?? userConfigDir()
  const 插件Mcp = pluginMcpServers(配置根, { env: input.env, warn: (m) => console.warn(m) })
  return assembleTools({
    cwd: input.cwd,
    env: input.env,
    lsp: createLspAssemblyForEnv(input.cwd, input.env),
    ...(插件Mcp.servers.length === 0 ? {} : { mcpServers: 插件Mcp.servers }),
  })
}

export async function setupSession(input: {
  cwd: string
  /** 额外环境（覆盖 .env 与 process.env；测试注入用）。 */
  env?: Record<string, string | undefined>
  sessionId: string
  confirm?: (question: string) => Promise<boolean>
  /** computer use 的应用同意问答通道（chat/TUI 有；run/server 缺省没有）。 */
  cuaAsk?: import('@daluo/core').AskQuestion
  /**
   * **人格文件**（`--persona <file>`；`spec/system-prompt.md` 决策 9）：这里只收**显式指定的文件**，
   * 缺省读设置 `agent.personaFile`（用户级）。解析出的 id（basename 去 `.md`）同时进
   * `MemoryStores.persona`（`spec/a4-memory.md` 人格记忆隔离）。缺省且设置里也没有 ⇒ 缺省编程 agent。
   */
  personaFile?: string
  /** 已加载的 agent 档（`--agent`；入口负责把加载错误映射成 exit 42）。 */
  agent?: import('@daluo/core').AgentProfile
  /** 用户配置目录（测试注入；缺省按 XDG 规则推）。 */
  configHome?: string
  permissionMode?: import('./permission-mode.ts').PermissionMode // --permission-mode（缺省 = 按 env：DALUO_PROFILE / DALUO_DANGER）
  /**
   * 插件装载汇报通道（缺省写 stderr）。`spec/plugin-system.md` 决策 7：装了什么要看得见；
   * 测试与"每条请求都装配一次"的载体可注入收集器/静默。
   */
  pluginReport?: (line: string) => void
}): Promise<SessionSetup> {
  const cwd = input.cwd
  // **人格入口**（`spec/system-prompt.md` 决策 9）：`--persona` 覆盖设置里的默认人格文件；
  // 两者都没有 ⇒ undefined（缺省编程 agent）。在装配最早处解析——文件读不到要在建会话前
  // fail loud（CliUsageError → 入口 exit 42），且下面 `memory` 的人格签名要用同一个 id。
  const 默认人格 = loadSettingsForProject(globalSettingsFile(input.configHome, { create: true }), cwd).values[
    SETTING_AGENT_PERSONA_FILE
  ]
  const persona = resolvePersona(
    input.personaFile ?? (typeof 默认人格 === 'string' && 默认人格.trim() !== '' ? 默认人格 : undefined),
    cwd,
  )
  // **下次启动先收尸**（`G2-47`，spec/orphan-reaper.md）：daluo 自己被 SIGKILL / 强退 / 断电之后，
  // 它起的后台任务会变成 PPID=1 的孤儿继续占端口与 CPU —— 能在当场做的只有 `G2-46` 那一类
  // （超时/中断），父进程被 KILL 这一类的遗留只能**下次启动时**收。
  // 只在**真收掉东西**时出声（干跑与空账本都不吵）；失败不拦启动（账本是备忘，不是真相）。
  void 收孤儿(cwd, { on收: (行: string) => (input.pluginReport ?? ((l: string) => process.stderr.write(`${l}\n`)))(行) })
    .catch(() => undefined)
  // 凭证优先级链（spec：首次体验批次2）：process.env > 用户配置 > 项目 .env。
  // 用户配置让「配一次，到处能用」；env 最高保证 CI/临时覆盖不被顶掉。
  // input.env 作为最高优先的显式覆盖（测试注入 / 调用方强制值）。
  const llmEnv = await resolveLlmEnv({
    cwd,
    processEnv: { ...process.env, ...input.env },
    ...(input.configHome ? { configHome: input.configHome } : {}),
  })
  // **运行时环境 ≠ LLM 环境**（2026-09-13 真跑发现）：此前 env 只取 resolveLlmEnv 的产物
  // （它只返回 5 个 LLM 键），于是 `DALUO_PROFILE` 等**非 LLM 配置被静默丢弃**——
  // `DALUO_PROFILE=workspace daluo run …` 实际仍跑在缺省的 danger-full 上（安全档位形同虚设），
  // 项目 `.env` 里的非 LLM 配置同样失效（而 trust.ts 明写「项目 .env 可设 DALUO_PROFILE 等配置」）。
  // 优先级：项目 .env < process.env < 凭证链结果 < 调用方显式注入。
  // 项目 .env 不许开危险模式（issue #54）；被忽略的键出声（不静默改用户意图）。
  const 项目env = 读项目env(join(cwd, '.env'), input.pluginReport ?? ((l: string) => process.stderr.write(`${l}\n`)))
  const env: Record<string, string | undefined> = {
    ...项目env.env,
    ...process.env,
    ...llmEnv,
    ...input.env,
  }
  const config = loadLlmConfig(env)
  const 档 = input.agent
  const 生效config = 档?.model !== undefined && 档.model !== 'inherit' ? { ...config, model: 档.model } : config
  const llm = new LlmClient(生效config)
  // 危险模式（`DALUO_DANGER=1`）：不挂 Guardian + 权限档固定 danger-full（见 `dangerModeFromEnv`）。
  // 两者一起放开才叫「危险模式」——只关审查、档位却停在 workspace 的话，副作用动作照样会 ask。
  /**
   * 危险模式**可变**（刀62）：`DALUO_DANGER=1` 只管初值；TUI 可以用 `/danger` 在**运行中**开关它
   * （`setDanger`）。它是进程内状态，**不写设置**——「永久关掉审查」该由启动 env 决定，
   * 不该被某个命令悄悄写进配置。
   */
  const 模式 = input.permissionMode // `--permission-mode` 压过 env；undefined = 按 env（DALUO_PROFILE/DANGER）
  /**
   * **一处决定模式语义**（`policyKnobsOf`）：档位 / 危险模式 / 两个自动开关 / 是否强制计划模式。
   * 此前这些散在三四个三元里，`dontAsk` 因此保留了 env 缺省档 `danger-full`（那一档没有 ask）⇒ 形同虚设。
   */
  const knobs = policyKnobsOf(模式, { profile: parseProfileEnv(env), danger: dangerModeFromEnv(env) })
  let dangerOn = knobs.dangerOn
  const profile: PolicyProfile = knobs.profile
  const esc = setupEscalation(profile)
  // 读**当下**的那个值（不再是装配期常量）：关掉危险模式时要落回 `DALUO_PROFILE` 的档位
  // （`esc.escalation.profile` 是会话内提升后的档，提升过就按提升后的算）。
  const getProfile = (): PolicyProfile => (dangerOn ? 'danger-full' : (esc?.escalation.profile ?? profile))

  // **人格记忆隔离**：人格会话的 memory store 带 `persona` 签名——工具（remember/recall/forget）
  // 与装配方拿到的 `memory` 是同一份，口径必须一致，所以在这里一次给全。
  const restoredMemory = await restoreMemoryStores(cwd)
  const memory: MemoryStores = persona === undefined ? restoredMemory : { ...restoredMemory, persona: persona.id }
  // 内核工具装配（computer use / terminal / memory 已拆出 core —— 2026-11-05 内核边界收敛第 2、3、5 刀）：
  // 两者都是能力包，载体自己接线。这里在 core 产物上**就地扩一层**：tools 追加、close 合并、
  // cuaConsent 透出（TUI 的 `s.assembly.cuaConsent?.setAsk` 与 assemblyClose 两处消费不用改）。
  // CUA 的 env 门在能力包里（缺省 off，DALUO_COMPUTER_USE=cua-driver 才挂）；terminal 常驻
  // （`bash` 记不住 `cd`，但缺 PTY 时工具 open 如实报错指路 bash——不静默换档）。
  // LSP（第 6 刀拆出 core）：env 解析 + 探测 + 单 manager 在 @daluo/lsp，装配产出注入内核
  // assembleTools（内核管合并与 close 收口——行为与拆前逐字一致，含坏 env 的 warn 与懒起）。
  /**
   * 三条「问人」的侧路（`confirmChannelsOf`）：`--permission-mode` 的「不弹」必须同时覆盖它们，
   * 否则用户会看到「说好不弹还是弹了」。CUA 的同意通道同理（它也不经 policy）。
   */
  const 通道 = confirmChannelsOf(knobs, input.confirm !== undefined)
  const 内核assembly = await assembleProductTools({ cwd, env, ...(input.configHome === undefined ? {} : { configHome: input.configHome }) })
  // `dontAsk` 下不接 CUA 同意通道（它不经 policy）：没有 ask 时 CUA 回落成「只认配置允许列表」，
  // 仍是 fail-closed，不是静默授权。
  // CUA 的首次同意通道也按档位接（`dontAsk` / `bypassPermissions` 都不接）：它同样**不经 policy**，
  // 不接就回落成「只认配置允许列表」（fail-closed），不是静默授权。
  const cua = await createComputerUseForWorkspace({ cwd, env, ...(通道.cua && input.cuaAsk !== undefined ? { ask: input.cuaAsk } : {}) })
  const assembly: ToolAssembly & { cuaConsent?: CuaConsent } = {
    ...内核assembly,
    tools: [
      ...内核assembly.tools,
      rememberTool(memory), recallTool(memory), forgetTool(memory),
      createTerminalTool({ cwd }),
      ...(cua?.tools ?? []),
    ],
    ...(cua ? { cuaConsent: cua.consent } : {}),
    close: async () => {
      await 内核assembly.close()
      await cua?.close()
    },
  }
  // 技能根（R15/R16）**先读**：下面两处都要用——决策点的只读白名单（R16）与技能注册表（R15）。
  const 技能根 = skillRootsFromEnv(env)
  /**
   * **可读根（`cwd` 之外的那几份）**（刀64）：技能根 + 设置里的 `permission.readRoots` + 本会话加的。
   *
   * 一份**可变数组**递给 policy：`createPolicy` 每次 dispatch 都现读 `config.readOnlyRoots`
   * （`policy.ts` 的可及根那一段），所以 `/allow-dir` 推一个进去就**下一次调用即生效**，
   * 不需要重装配、也不需要"重启会话"。这正是「运行中加目录」能有意义的前提。
   *
   * 技能根来自 env、设置那份来自用户设置，**分开记来源**（写设置时不该把技能根写进去）。
   *
   * **来源也要记住**（刀71）：同一份清单里的目录来自 env / 设置 / 本会话，删的时候后果各不相同
   * （env 那份删了下次启动还回来）。故 `根来源` 与 `可读根` **同序同集**：先按来源记一遍，
   * 数组本身就是它的键序列——两边分开 push 迟早会漂。
   */
  const 设置文件 = globalSettingsFile(input.configHome, { create: true })
  /**
   * 设置**读**的是「用户级 + 项目级」合并后的那份（`spec/settings.md` 的作用域缺口段）：
   * `<cwd>/.daluo/settings.json` 只有 `可项目级键` 白名单里的键生效，其余**被忽略**并记在
   * `设置.项目级.被忽略` 里——上层要把它**如实告知**（静默忽略会让作者以为自己生效了）。
   *
   * **写盘不走这一份**：下面几处落盘仍然是 `loadSettingsSync(设置文件)` → `saveSettings(设置文件)`，
   * 只写用户级文件；拿合并结果去写会把项目级里那几个被忽略的键顺手写进用户设置。
   */
  const 设置 = loadSettingsForProject(设置文件, cwd)
  const 根来源 = new Map<string, Set<ReadRootSource>>()
  const 记来源 = (dir: string, 来源: ReadRootSource): void => {
    const 集 = 根来源.get(dir)
    if (集 === undefined) 根来源.set(dir, new Set([来源]))
    else 集.add(来源)
  }
  for (const r of 技能根) 记来源(r.dir, 'env')
  for (const r of stringListSetting(设置, SETTING_PERMISSION_READ_ROOTS) ?? []) 记来源(r, 'setting')
  const 可读根 = [...根来源.keys()]
  /**
   * **用户权限规则表**（刀66）：设置里的 `permission.rules` 解析成匹配器交给 policy。
   *
   * 与上面那份可读根同一个来路（用户级设置，手写），但**不合并**：规则是匹配器（按工具/前缀），
   * 可读根是清单（按目录）——合成一个东西会让「拒绝」无处表达。脏项由 `解析权限规则` 丢掉。
   */
  const 权限规则 = 解析权限规则(设置.values[SETTING_PERMISSION_RULES])
  /**
   * 本次会话的**技能授权**（`spec/builtin-skills.md` §3）：技能加载时往里声明 `allowed-tools`，
   * policy 每次判定现取。交给 policy 的是**函数**而不是快照——否则技能加载后声明的规则永远不生效。
   */
  const 技能授权 = new SkillGrants()
  /**
   * 会话授权账本（刀67）：**这里建一份**，装配方把同一实例既递给壳（写门）又递给 runner（读门）。
   * 建在装配层而不是各入口：两处各建一份的话，「本会话总是允许」会变成一句空承诺
   * （批了只写进其中一份，判定看另一份）。
   */
  const sessionGrants = createSessionGrants()
  /**
   * 技能正文 `!`cmd`` 的执行器（`spec/builtin-skills.md` §4）：**只跑 policy 判 allow 的命令**，
   * 且只在全权档跑（低档没有沙箱通道，直接不跑并说明原因）。
   * 用的是**装配层那一份** `plugins.policy`——载体不再自己 `createPolicy` 第二套（结构门在拦的就是这个）。
   */
  /**
   * 本次 run 的会话事实（`sessionId` / plan 档）：执行器判定时要带进 `dispatchPreExecute`——
   * 不带的话会话授权规则（按 sessionId 分桶）恒为空，plan 档也被当成 normal（bash 已拒、插值却放行）。
   * CLI/TUI 是串行 run，所以一份可变上下文足够；入口在开跑前写。
   */
  const 技能run上下文: { sessionId?: string; mode?: 'plan' | 'normal' } = {}
  const 技能执行器 = 建技能命令执行器({
    cwd,
    profile: () => getProfile(),
    decide: async (command: string) => {
      /**
       * **走完整 pre-execute 链**（`dispatchPreExecute`）：用户插件 deny、external hooks、policy 一个都不少。
       * 只直接调 `plugins.policy` 会跳过插件与 hooks（P0 审查发现：同样的命令走 bash 会被拦、走技能插值不会）。
       */
      const 判 = await dispatchPreExecute(plugins.ctx, {
        toolCallId: 'skill-interp',
        toolName: 'bash',
        input: { command },
        meta: { shell: true, readOnly: false },
        工作目录: cwd,
        ...(技能run上下文.sessionId === undefined ? {} : { sessionId: 技能run上下文.sessionId }),
        mode: 技能run上下文.mode ?? 'normal',
      })
      return 判.kind === 'allow'
        ? { kind: 'allow' as const }
        : { kind: 判.kind === 'deny' ? ('deny' as const) : ('ask' as const), reason: 'reason' in 判 ? 判.reason : undefined }
    },
  })
  /**
   * escalate 工具（G4）：低档 + 有通道才暴露（无通道时模型看不到，免空转）。
   *
   * **必须在合并之前加进来**（R24 顺带修的一处既有缺陷）：它原先 `push` 在
   * `const tools = [...plugins.tools]` **之后**，而 `mergeTools` 是**拷贝**一份——
   * 于是那个工具只存在于 `assembly.tools`，**真正交给 runner 的 `tools` 里从来没有它**
   * （模型因此永远看不到升级能力）。既有判据断言的是 `s.assembly.tools`（钉错了对象）所以一直绿着；
   * 现在判据钉 `s.tools`（真正交出去的那份）。
   */
  // `dontAsk` 下不暴露升级工具：它自己调 `askUser`（不经 policy 的 `问()`），留着就等于留一条会弹的路。
  if (esc && 通道.escalate) {
    // `DALUO_ESCALATION_TTL_MS`（P1-10）：给了就让提升到期自动回落（缺省 = 整会话，行为不变）
    assembly.tools.push(createEscalationTool(esc.escalation, input.confirm, { ttlMs: () => escalationTtlMsFromEnv(env) }))
  }
  // 决策点装配（spec/plugin-system.md 决策 6）：**三入口同源的一份**——内置三条
  // （policy → guardian → after-edit-diag，顺序即安全语义）+ 用户插件（`daluo.plugins.ts`）。
  // 触发顺序仍是「先建工具装配再建决策点」：后置诊断要等 buildTools 给出 probe。
  const plugins = await assembleDecisionContext({    cwd, env,
    // 页面「插件」页停用的**用户插件**（设置项 plugins.disabled）：与 server 同源；
    // 内置/注册表即使写进来也不会停（用户定稿「内置插件不允许停止」）。
    disabledPlugins: stringListSetting(设置, SETTING_PLUGINS_DISABLED) ?? [],
    // 外部命令 hook（P1-70，spec/external-hooks.md）：用户级设置里的 `hooks.commands`，脏项逐条丢
    externalHooks: 外部Hook配置(设置.values).configs,
    // R24：内置工具表交进来，**合并（内置 + 插件）在 core 里做一次**——载体不再自己 mergeTools
    builtinTools: assembly.tools,
    // **技能目录自动进只读白名单**（R16，spec/skills-portability.md）：技能根与策略根是同一份事实，
    // 分两处写必然漂 ⇒ 这里并入（`DALUO_SKILL_ROOTS` 配一次就够，脚本跑得到）。
    // 刀64 起这份数组**可变**（`/allow-dir` 往里推），故传的是同一个引用而不是 `.map` 出来的副本——
    // 而且**空数组也要传**：条件展开会让「装配时为空」的那些会话连字段都没有，之后推进去就看不见了
    //（判据当场抓到过这一版：加了目录仍然问）。
    policy: {
      profile,
      getProfile,
      readOnlyRoots: 可读根,
      rules: () => [...权限规则, ...技能授权.snapshot()],
      /**
       * **追加的只读安全程序**（`P1-11`）：设置里的 `permission.readOnlyPrograms`。
       *
       * 为什么在装配层读而不在 `policy.ts` 里读设置：policy 是 core，不知道设置文件在哪
       * （与 `readOnlyRoots` / `rules` 同一条理由——那两条也是这里读了递进去的）。
       * 不设就是空数组 ⇒ `只读白名单` 直接返回内置那九个，与改动前逐字等价。
       */
      extraReadOnlyPrograms: stringListSetting(设置, SETTING_PERMISSION_READ_ONLY_PROGRAMS) ?? [],
      // 刀67b：CLI / TUI 有设置面 ⇒ 确认条上可以出现「总是允许（写进设置）」。
      // server 那条装配**不声明**它就永远不出现那一档（`/settings` 白名单不含 `permission.rules`）。
      可持久化规则: true,
      ...(knobs.autoApproveEdits ? { autoApproveEdits: true } : {}),
      ...(knobs.autoApproveAsks ? { autoApproveAsks: true } : {}),
      ...(knobs.autoDenyAsks ? { autoDenyAsks: true } : {}),
    },
    // 危险模式**启动时关**就不挂 Guardian（`guardianLlm` 缺省即「不挂」，见 `assembleDecisionContext`）；
    // 启动时开着就照常挂，但给一个 `guardianEnabled` 回调（刀62）：`/danger on` 之后它返回 false，
    // 审查被**绕过**而不是「摘掉」——插件汇报与 `/status` 里因此还看得见 guardian，
    // 与「没挂」区分得开（摘不掉的 listener 不该假装被摘掉了）。
    // `guardianConfirm`（`spec/permission-response.md` 演进的补口）：`review` 那一态当场问人，
    // 而不是回一条 error 让模型自己绕路。有通道才给——没有通道（headless/CI）保持「review → error」。
    ...(profile === 'danger-full' && dangerOn ? {} : {
      guardianLlm: llm,
      // dontAsk：不给 Guardian 确认通道 ⇒ review 走 error（即拒），与「不弹、直接拒」一致。
      ...(通道.guardian && input.confirm !== undefined ? { guardianConfirm: input.confirm } : {}),
      guardianEnabled: () => !dangerOn,
    }),
    ...(assembly.probe ? { afterEditDiag: assembly.probe } : {}),
    /**
     * 重复调用检测（刀63）：同一个工具同一份入参连续第 3 次执行前问人一句。
     *
     * **危险模式不松它**（所以这一行在两处 spread 之外）：它拦的不是安全，是**白跑**——
     * 死循环不会改坏文件，只会烧钱烧时间。危险模式的意思也不是"别告诉我我在空转"。
     * 批准过一次就记住指纹，因此它不会变成新的骚扰源。
     */
    // bypass（不再问）/ dontAsk（只拒不问）两档都不挂「又在原地打转」的确认条。
    ...(通道.doomLoop && input.confirm !== undefined ? { doomLoopConfirm: input.confirm } : {}),
    ...(input.pluginReport ? { report: input.pluginReport } : {}),
    // 插件加载超时（`G9-07`）：缺省 10s、上限 300s、`0` 关闭（照旧无限等）
    pluginLoadDeadlineMs: pluginLoadDeadlineMsFromEnv(env),
  })
  // 开启时**出声一次**：这条开关改的是安全面，不该静悄悄生效（同 `spec/plugin-system.md` 决策 7）。
  if (dangerOn) {
    ;(input.pluginReport ?? ((l: string) => process.stderr.write(`${l}\n`)))(
      '⚠ 危险模式（DALUO_DANGER=1）：不挂 Guardian 审查，权限档固定 danger-full；policy 硬墙与工具校验仍在',
    )
  }
  const decision = plugins.ctx
  // 工具面：**已经是内置（含 escalate）+ 插件的合并结果**（R24；`spec/plugin-tools.md` 决策 4'）
  const 原始tools = [...plugins.tools]
  let 档允许: readonly string[] = []
  let agentToolAllowlist: readonly string[] | undefined
  let agentSkillAllowlist: readonly string[] | undefined
  let agentSubagentRoles: readonly import('@daluo/core').SubagentRole[] | undefined
  let agentPrompt: string | undefined
  let tools = 原始tools
  if (档 !== undefined) {
    const 档用于 = 档.tools?.includes('*') ? { ...档, tools: undefined } : 档
    const 配置根 = input.configHome ?? userConfigDir()
    // 与 server 同源：显式 env + 插件声明的实际 server 名
    const 插件Mcp = pluginMcpServers(配置根, { env, warn: (m) => console.warn(m) })
    const mcpServerNames = [
      ...(parseMcpServersEnv(env)?.servers ?? []).map((x) => x.serverName).filter((x): x is string => typeof x === 'string' && x !== ''),
      ...插件Mcp.servers.map((x) => x.serverName).filter((x): x is string => typeof x === 'string' && x !== ''),
    ]
    try {
      档允许 = agentAllowedNames(档用于, { hasSubagentRoles: (档用于.subagents?.length ?? 0) > 0 })
      tools = [...applyAgentProfile(档用于, { tools: 原始tools, mcpServerNames, allowNames: 档允许 })]
      if (档用于.tools !== undefined) agentToolAllowlist = [...档用于.tools, ...档允许]
      agentSkillAllowlist = 档用于.skills
      agentPrompt = 档用于.prompt
      if (档用于.subagents !== undefined) {
        agentSubagentRoles = resolveAgentSubagentRoles(档用于, agentProfileRoots(cwd, 配置根, env))
      }
    } catch (error) {
      throw new CliUsageError(`--agent ${档.name} 应用失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const goalMode = goalModeFromEnv(env)

  const ts = Date.now()
  // 技能注册表（spec/skill.md §5）：装配整块在 `skill-assembly.ts`（先者胜的根顺序 + `DALUO_SKILL_USER` 门）。
  const skills = 技能注册表(cwd, 技能根, env, input.configHome)
  // 档的技能名单在这里校验：未知技能要在开跑前 42，不留给 runner 静默过滤
  if (档?.skills !== undefined) {
    try {
      await narrowSkills(档, await skills.list({ cwd }))
    } catch (error) {
      throw new CliUsageError(`--agent ${档.name} 应用失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  // 定价表（spec/pricing.md，G7-31）：成本预算要用它。坏配置 ⇒ 出声 + 不带——随后 runner 若发现
  // 「设了 maxCost 却没有可用定价」会明确报错（那才是用户该看到的答案，而不是成本恒 0 的静默失效）。
  let pricing: PricingTable | undefined
  try {
    pricing = (await import('./usage.ts')).pricingFromSettings(globalSettingsFile(input.configHome, { create: false }))
  } catch (error) {
    process.stderr.write(`daluo: 定价表不可用（已忽略）：${error instanceof Error ? error.message : String(error)}\n`)
  }
  /**
   * **`dontAsk` 下把确认通道从返回值里摘掉**（2026-11-25，第四轮独立审查的 B1）：
   * 三个入口都是 `...(s.confirm ? { askUser: s.confirm } : {})` 的写法，所以「不递」的最省保证是
   * **这里就不给它**——入口漏改一行也不会把「说好不弹」破掉（entry 那两处守卫因此是双保险，不是唯一防线）。
   */
  const 对外confirm = knobs.autoDenyAsks ? undefined : input.confirm
  return {
    llm,
    llmConfig: 生效config,
    decision,
    tools,
    goalMode,
    profile,
    ...(esc ? { escalation: esc.escalation } : {}),
    getProfile,
    permissionModeAutoDeny: knobs.autoDenyAsks,
    memory,
    ...(persona !== undefined ? { persona: { id: persona.id, text: persona.text } } : {}),
    ...(agentPrompt !== undefined ? { agentPrompt } : {}),
    ...(agentToolAllowlist !== undefined ? { agentToolAllowlist } : {}),
    ...(agentSkillAllowlist !== undefined ? { agentSkillAllowlist } : {}),
    ...(agentSubagentRoles !== undefined ? { agentSubagentRoles } : {}),
    assembly,
    logFile: makeNewSessionLogFile(cwd, ts),
    sessionId: input.sessionId,
    ...(对外confirm !== undefined ? { confirm: 对外confirm } : {}),
    skills,
    skillGrants: 技能授权,
    skillExec: 技能执行器,
    skillRunContext: 技能run上下文,
    // 项目规范（spec/system-prompt.md 决策 6）：会话建立时读一次（cwd + HOME 五处候选，
    // `DALUO_PROJECT_DOCS=off` 可关）。读文件放这里而**不放 core**——core 不做环境 IO。
    ...(() => {
      // 设置面（spec/project-docs.md 决策 4/5/6）：排除模式与额外目录吃**合并**设置，
      // 外部 include 的授权只吃**用户级**（项目级同名键在 projectDocsOptions 里被忽略）。
      const 规范选项 = projectDocsOptions({ 用户设置: loadSettingsSync(设置文件), 合并设置: 设置 })
      const docs = loadProjectDocs({ cwd, env, ...规范选项 })
      return {
        ...(docs ? { projectDocs: docs } : {}),
        ...(规范选项.excludes.length > 0 ? { projectDocsExcludes: 规范选项.excludes } : {}),
      }
    })(),
    // 开关的生效值跟着一起给（同一个 env 算出来）——入口若只递 `projectDocs`，
    // 子目录懒注入会自己再读一遍 process.env，两者可能一个开一个关
    projectDocsDisabled: projectDocsDisabled(env),
    // 运行预算（spec/budget.md「产品入口缺省」）：三个 CLI 入口（run/chat/tui）同源取它，
    // 不再各写一份「漏了就崩」的默认值。
    budget: sessionBudgetFromEnv(env),
    ...(pricing !== undefined ? { pricing } : {}),
    // 验证者预算（spec/a2-plan-goal.md A2b-6）：同源取，env 可放宽
    verifyBudget: verifyBudgetFromEnv(env),
    // 小改动豁免（2026-11-27 同题对照实验：verify_work 占 75% 墙钟）
    smallEditLines: smallEditLinesFromEnv(env),
    // 长会话压缩预算（spec/compaction.md 演进节）：三个 CLI 入口（run/chat/tui）同源取它；
    // 窗口取客户声明的 `DALUO_LLM_CONTEXT_WINDOW_TOKENS`（经 loadLlmConfig 解析，未声明保守兜底 128k）。
    // **五个旋钮有两级来源**（`P1-29` 第二批）：设置里的 `compaction.*` 优先，env（`DALUO_SESSION_*`）兜底。
    // 为什么在装配层读设置而不在 core 里读：core 不知道设置文件在哪（与 `permission.readOnlyPrograms`
    // 同一条理由），而这里手里正好有那份 `设置`。
    compact: sessionCompactBudget(config.contextWindowTokens, env, 设置.values),
    /**
     * 项目级设置的审计（`spec/settings.md` 作用域缺口段）：项目级文件里**被忽略**的键。
     * 为什么要递出来：`<cwd>/.daluo/settings.json` 是仓库带来的内容，用户不会去看它写了什么；
     * 静默忽略等于让作者以为自己生效了。空数组也照给（上层只在非空时出声）。
     */
    projectSettings: { 被忽略: 设置.项目级.被忽略 },
    // `--permission-mode plan` ⇒ 无条件进计划模式（提交后继续实现；`--plan` 才是「只要计划」）。
    planMode: knobs.planModeAlways ? 'always' : parsePlanModeEnv(env),
    // 请求不变式检查（spec/llm-transport.md 演进3）：**缺省关**，`DALUO_INVARIANTS=1` 开
    danger: dangerOn,
    /** **运行中**开关危险模式（刀62，TUI 的 `/danger`）：返回之后 `getProfile()` 与 Guardian 的 `enabled` 立刻跟着变。 */
    setDanger: (on: boolean): void => { dangerOn = on },
    isDanger: (): boolean => dangerOn,
    /**
     * 可读根（刀64）：`/allow-dir` 无参时列的就是它。**返回副本**——调用方拿去排版/回执，
     * 拿到活引用再被本文件后续 push 改掉，回执就会与它印出去的内容不符。
     */
    sessionGrants,
    readRoots: (): string[] => [...可读根],
    readRootsWithSource: (): ReadRootEntry[] =>
      可读根.map((dir) => ({ dir, from: [...(根来源.get(dir) ?? [])] })),
    allowReadRoot: async (dir: string, opts?: { 保存?: boolean }): Promise<{ dir: string; 已在列: boolean; 保存: boolean; 文件?: string }> => {
      // 只收绝对路径：相对路径按谁解析这件事本身就该由用户说清（输入区打 `../x` 时，
      // 它相对的是执行基点而不是这条命令所在的目录——不猜，直接要求绝对路径）
      if (!isAbsolute(dir)) throw new Error(`要绝对路径：${dir}（先 pwd 拿到完整路径再粘过来）`)
      const 绝对 = resolve(dir)
      if (!existsSync(绝对)) throw new Error(`目录不存在：${绝对}`)
      if (!statSync(绝对).isDirectory()) throw new Error(`不是目录：${绝对}`)
      const 已在列 = 可读根.includes(绝对)
      if (!已在列) 可读根.push(绝对)
      记来源(绝对, 'session')
      if (opts?.保存 !== true) return { dir: 绝对, 已在列, 保存: false }
      // 持久化：只写 `permission.readRoots` 这一份（技能根来自 env，不该被写进用户设置）。
      // **重新读一遍盘再写**（同 `persistPermissionRule` 的教训）：用户可能刚手改过设置文件，
      // 拿装配时的旧快照写回去会把他的改动抹掉。
      const 盘 = loadSettingsSync(设置文件)
      const 现有 = stringListSetting(盘, SETTING_PERMISSION_READ_ROOTS) ?? []
      if (!现有.includes(绝对)) {
        await saveSettings(设置文件, setSetting(盘, SETTING_PERMISSION_READ_ROOTS, [...现有, 绝对]))
      }
      记来源(绝对, 'setting')
      // 把**写到哪个文件**一并交回去：持久化这件事必须可追溯（同 `/theme`/`/vim` 的回执）
      return { dir: 绝对, 已在列, 保存: true, 文件: 设置文件 }
    },
    // 刀71 `/allow-dir rm <序号>`：内存 + 盘一起删，来源如实交回去（env 那份删不掉，得说出来）
    removeReadRoot: async (序号: number): Promise<RemoveReadRootResult> => {
      const dir = 可读根[序号]
      if (dir === undefined) throw new Error(`没有第 ${序号 + 1} 个可读根（现在共 ${可读根.length} 个）`)
      const from = [...(根来源.get(dir) ?? [])]
      // ① 内存：同一数组（policy 每次 dispatch 现读）⇒ 删完**下一次调用**就重新走确认
      可读根.splice(序号, 1)
      根来源.delete(dir)
      // ② 盘上：按**内容**删（手改过设置文件时下标对不上）；重复项一并删掉，
      //    否则「删了还在」会变成一条查不出的怪事（同 `removePermissionRule`）
      let 设置已删 = false
      if (from.includes('setting')) {
        const 盘 = loadSettingsSync(设置文件)
        const 现有 = stringListSetting(盘, SETTING_PERMISSION_READ_ROOTS) ?? []
        // 盘上写的是用户手打的原文，与内存里的 `resolve` 后路径可能不同 ⇒ 两边都归一化再比
        const 剩下 = 现有.filter((d) => resolve(d) !== dir)
        if (剩下.length !== 现有.length) {
          await saveSettings(设置文件, setSetting(盘, SETTING_PERMISSION_READ_ROOTS, 剩下))
          设置已删 = true
        }
      }
      return { dir, from, 设置已删, 文件: 设置文件 }
    },
    persistPermissionRule: async (rule: PermissionRule): Promise<{ 文件: string; 已在: boolean }> => {
      const 同一条 = (r: PermissionRule): boolean =>
        r.action === rule.action && r.tool === rule.tool && r.prefix === rule.prefix
      // ① 内存：与 policy 那份是同一个数组（见 `policy.rules` 那处注释），推完下一轮就免问
      const 已在内存 = 权限规则.some(同一条)
      if (!已在内存) 权限规则.push(rule)
      // ② 盘上：**重新读一遍**再写（用户可能刚手改过设置文件；拿装配时的旧快照写回去会覆盖他的改动）
      const 盘 = loadSettingsSync(设置文件)
      const 现有 = 解析权限规则(盘.values[SETTING_PERMISSION_RULES])
      const 已在 = 现有.some(同一条)
      if (!已在) {
        await saveSettings(设置文件, setSetting(盘, SETTING_PERMISSION_RULES, [...现有, rule]))
      }
      return { 文件: 设置文件, 已在 }
    },
    // 刀69 `/permissions`：列当下生效的那份（副本）与删一条（内存 + 盘一起）
    permissionRules: (): PermissionRule[] => 权限规则.map((r) => ({ ...r })),
    permissionShadows: (): 遮蔽[] =>
      遮蔽检测(权限规则, (名) => toolMetaOf(tools.find((t) => t.name === 名)), cwd),
    permissionProofs: (): 规则自证[] =>
      校验规则自证(
        权限规则,
        // 用**真正交出去的那份**工具表（内置 + 插件 + 升级工具），不是 `assembly.tools`
        // ——同 `s.tools` 那条教训：判插件工具的规则若拿内置表去查，会误报「不在本次装配里」
        (名) => toolMetaOf(tools.find((t) => t.name === 名)),
        cwd,
      ),
    removePermissionRule: async (序号: number): Promise<{ 移除: PermissionRule; 文件: string }> => {
      const 移除 = 权限规则[序号]
      // 越界/非整数一律抛：面板已校验过一道，这里挡的是「回执说删了、实际没删」那种谎
      if (移除 === undefined) throw new Error(`没有第 ${序号 + 1} 条规则（现在共 ${权限规则.length} 条）`)
      // ① 内存：同一数组（policy 读它）⇒ 删完**下一次调用**就照旧走确认
      权限规则.splice(序号, 1)
      // ② 盘上：按**内容**删（下标可能与内存不同——用户手改过设置文件时顺序会对不上），
      //    重复的同形项一并删掉（正常不会有；留着一条会让「删了还是不问」变成一条查不出的怪事）
      const 盘 = loadSettingsSync(设置文件)
      const 现有 = 解析权限规则(盘.values[SETTING_PERMISSION_RULES])
      const 剩下 = 现有.filter((r) => !(r.action === 移除.action && r.tool === 移除.tool && r.prefix === 移除.prefix))
      if (剩下.length !== 现有.length) {
        await saveSettings(设置文件, setSetting(盘, SETTING_PERMISSION_RULES, 剩下))
      }
      return { 移除, 文件: 设置文件 }
    },
    invariants: env.DALUO_INVARIANTS === '1',
    cacheBreakpoints: env.DALUO_LLM_CACHE_BREAKPOINTS === '1',
    autoTitle: env.DALUO_SESSION_AUTO_TITLE === '1',
  }
}

/**
 * 工具装配**已移入 core**（`@daluo/core` 的 `assembleTools`）——CLI / HTTP server / MCP server
 * 三处共用同一份装配，装配面同源（此前各写一份，server 那份缺 LSP/MCP/global 记忆/索引开关）。
 * 第 6 刀后 core 版是「内核合并器」：LSP 引擎在 @daluo/lsp，注入由这里收口——**产品装配**
 * `assembleProductTools`（LSP 注入内核版）供 mcp/测试直调；setupSession 内部同款接线。
 */
export { assembleTools }
export type { ToolAssembly } from '@daluo/core'




/**
 * MCP 多 server 装配**已移入 core**（单一来源——CLI 与 HTTP/MCP 入口共用同一份 env 约定）。
 */
export { mcpAssemblyFromEnv }
export type { McpAssemblyHandle } from '@daluo/core'
// token 密度查找（`spec/token-meter.md` §Solution 3）从 core **转出**：chat/tui 两入口共用一份，
// 免得各自再从 `@daluo/core/internal` 引一次（那会让 tui 多一行 import、位移它的行号引用）。
export { charsPerTokenOf } from '@daluo/core/internal'

/**
 * 设置**写错层级**的一句话出声（`spec/settings.md` 演进「顶层错位」2026-10-23）。
 *
 * 为什么必须有这个通道：`settings.json` 顶层只认 `version` 与 `values`，把 `permission.rules`
 * 直接写在顶层的文件**能读、能存、但不生效** —— 症状（配了却被 `policy-denied`）离原因（少一层
 * `values`）隔着一整条策略链，外部宿主实撞过（GitHub issue #6 的旁注）。
 *
 * **入口分工**：`run` / `chat` 走这里（stderr 一行，headless 宿主抓得到）；TUI 走 `bootNotices`
 * 首屏（进 alt screen 后 stderr 会被清屏盖掉，等于没说）。不抛：坏设置不让产品不可用的既有纪律。
 */
export function 设置错位出声(err: (line: string) => void, configHome?: string): void {
  // `configHome` 只为判据可注入（与 `setupSession` 的同一约定）：缺省走 XDG 规则。
  const 文件 = globalSettingsFile(configHome, { create: false })
  const 提示 = 顶层错位提示(loadSettingsSync(文件))
  if (提示 !== undefined) err(`daluo: ${提示}`)
}
