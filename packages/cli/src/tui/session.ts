/**
 * TUI 的**会话装配**（刀59 拆出来的）：`buildSession`（一份 `Session` 的来路）+ `runOpts`
 * （`Session` → `AgentRunner.run` 的入参）+ `Session` 类型本身。
 *
 * 为什么单独成文件：这里是「**这次会话由哪些零件组成**」（装配、通道、预算、压缩、计划档），
 * 与 `tui.ts` 剩下的那部分（面板接线、命令分派、回合生命周期）不是同一件事；`tui.ts` 贴着
 * 800 行源码预算，而这一段是它里面唯一能整块搬走、且搬走后**不增加任何耦合**的部分
 * （`tui.ts` 只用这三个导出，反过来这里一个面板概念都不碰）。
 *
 * 与 `prompt.ts` 拆分的分工：那边拆的是**等待态**（谁在等用户按键），这边拆的是**零件表**。
 */
import { join } from 'node:path'
import {
  AgentRunner, EventLog, LlmClient, TokenEstimator, createTelemetryFromEnv, telemetryEnvFromFile,
  type Context, type IgnoredEventInfo, type LlmConfig, type 遥测,
} from '@daluo/core'
import type { MemoryStores } from '@daluo/memory'
// 引擎边界段（@daluo/memory，第 5 刀）：自动记忆提取的「怎么做」注入。
import { autoExtractBoundary } from '@daluo/memory'
import { createTeamAssembly } from '@daluo/team'
import { interruptedCallsReport, userConfigDir, 自动召回开着, type CloseInterruptedTurnResult } from '@daluo/core/internal'
import { 技能事实Of } from '@daluo/core'
import { setupSession, createConfirmChannel, charsPerTokenOf } from '../cli-shared.ts'
import { permissionModeOf } from '../permission-mode.ts'
// 可读根的来源（刀71）：类型只在这里过一手，文案与结构在 `read-roots.ts`
import type { ReadRootEntry, RemoveReadRootResult } from '../read-roots.ts'
import type { PermissionAnswer, PermissionRequest, SessionGrants } from '@daluo/core/internal'
import type { PromptBridge } from './prompt.ts'

export interface Session {
  /** 目标模式（spec/a2-plan-goal.md 演进）：缺省关。 */
  requireGoalCompletion?: boolean
  /** 确认「上一回合结果未知」的调用可以继续（`P0-2`，`--resolve-unknown`）；缺省拒绝推进。 */
  resolveUnknownOutcome?: boolean
  runner: AgentRunner
  llm: LlmClient
  /**
   * 遥测（`D-26`，`spec/observability.md`）：CLI/TUI 与 server 共用同一份配置/语义。
   * null = 没有配置（零开销）。run 包 trace、工具出入 span、退出时 shutdown。
   */
  telemetry: 遥测 | null
  /**
   * 这份会话**装配时**的 LLM 配置（连接 + 能力位）。`/model` 跨提供方切换时要按新家重算
   * （`withLlmConfig`）——只换 baseUrl 会把一家的视觉位/窗口带到另一家（刀53）。
   */
  llmConfig: LlmConfig
  decision: Context
  memory: MemoryStores
  /**
   * 本次会话的人格（`spec/system-prompt.md` 决策 9）：`--persona` 或设置 `agent.personaFile`
   * 解析出的身份文本 + 记忆归属 id（setupSession 不再各入口各读一遍）。缺省 undefined = 缺省编程 agent。
   */
  persona?: { id: string; text: string }
  memorySession: { injected: Set<string>; used: number }
  tokenEstimator: TokenEstimator
  assemblyClose: () => Promise<void> // LSP + MCP 外部资源 close（spec/c3-lsp.md + mcp-client.md 演进）
  logFile: string
  sessionId: string
  /** 会话标题（刀17）：起过名字才有。续跑时从日志投影里读回来，`/rename` 后就地更新。 */
  title: string
  cwd: string
  tools: never[]
  /** 确认通道（G4）：无 tty 时 undefined——传给 runner 的 askUser。 */
  confirm?: (question: string) => Promise<boolean>
  /** `--permission-mode dontAsk`：**不把确认通道递给 runner**（结构性保证「不会弹」，含插件返回的 ask）。 */
  permissionModeAutoDeny: boolean
  /**
   * **结构化权限通道**（刀67）：有面板才有。选项由**请求方**（policy）给出，
   * 壳摆出来 + 回 id —— 于是「本会话总是允许」终于有了呈现面（此前 `ask-session` 只在 wire 上）。
   * 没有它（一次性 `tuiOnce`、无 TTY）⇒ dispatch 回落到布尔的 `confirm`（两档）。
   */
  askPermission?: (request: PermissionRequest) => Promise<PermissionAnswer>
  /**
   * 本会话授权账本（刀67）：**写门**在这一层（`buildSession` 包 `askPermission` 时记账），
   * **读门**在 dispatch（`runOpts` 把它递给 runner 的 `sessionGrants`）。同一实例，所以批了就生效。
   */
  sessionGrants: SessionGrants
  /**
   * **「总是允许（写进设置）」的落盘口**（刀67b）：由 `setupSession` 给（它才知道设置文件在哪）。
   * 壳只把它接到确认条那一档上——写什么规则**由请求方预置在选项里**，壳不推导。
   */
  persistPermissionRule: (rule: import('@daluo/core/internal').PermissionRule) => Promise<{ 文件: string; 已在: boolean }>
  /**
   * **看/删权限规则**（刀69 `/permissions`）：`permissionRules` 是当下生效那份的副本，
   * `removePermissionRule(序号)` 内存与盘一起删（删完下一次调用就照旧走确认）。
   * 壳只负责排版与序号换算——「哪条规则生效」的真相在装配层（policy 读的是同一份数组）。
   */
  permissionRules: () => import('@daluo/core/internal').PermissionRule[]
  /**
   * 每条规则的**自证结果**（`P1-04`）：规则自带 `examples` 真跑一遍匹配器（判定在 core，
   * 装配层只提供工具声明与基点）。壳把它逐条附在 `/permissions` 那张表后面。
   */
  permissionProofs: () => import('@daluo/core/internal').规则自证[]
  /** 规则遮蔽报告（`P1-08`）：面板与起手提示共用——同一条判据不许算两遍。 */
  permissionShadows: () => import('@daluo/core/internal').遮蔽[]
  removePermissionRule: (序号: number) => Promise<{ 移除: import('@daluo/core/internal').PermissionRule; 文件: string }>
  /**
   * 模型提问通道（`spec/ask-user-question.md`）：**有通道才注册 `ask_user_question`**
   * （无通道 = 模型不可见，别让它问一个没人能答的问题）。刀58 起 TUI 有（同一块提问 UI）。
   */
  问答?: import('@daluo/core').AskQuestion
  /** 技能注册表（spec/skill.md）。 */
  skills: import('@daluo/core').SkillRegistry
  /** 技能授权（`spec/builtin-skills.md` §3）：与 policy 的 `rules` 取值函数同一份。 */
  skillGrants: import('@daluo/core').SkillGrants
  /** 插值执行器（policy 判 allow 才跑，低档不跑）。 */
  skillExec: import('@daluo/core').SkillCommandExecutor
  /** 执行器判定用的会话事实（sessionId / plan 档）。 */
  skillRunContext: { sessionId?: string; mode?: 'plan' | 'normal' }
  /** 项目规范（`AGENTS.md`/`CLAUDE.md`）：进静态 system（spec/system-prompt.md 决策 6）。 */
  projectDocs?: import('@daluo/core/internal').ProjectDocs
  /** `DALUO_PROJECT_DOCS=off` 生效值（与根规范同开同关，透传给 runner）。 */
  projectDocsDisabled: boolean
  agentPrompt?: string
  agentToolAllowlist?: readonly string[]
  agentSkillAllowlist?: readonly string[]
  agentSubagentRoles?: readonly import('@daluo/core').SubagentRole[]
  /** 运行预算（spec/budget.md「产品入口缺省」）：主会话缺省 maxTurns 200。 */
  budget: import('@daluo/core').RunBudget
  /** 定价表（spec/pricing.md，G7-31）：`budget.maxCost` 的计价依据（没配就没有）。 */
  pricing?: import('@daluo/core/internal').PricingTable
  /** 长会话压缩预算（spec/compaction.md 演进节）：此前 tui 完全没有。 */
  compact: import('@daluo/core').SessionCompactBudget
  /**
   * 项目级设置里**被忽略**的键（`spec/settings.md` 作用域缺口段）：壳在起手把它如实说出口。
   * 这份东西只用于「告知」——业务读值早就合并进上面那些字段了，壳不该拿它再算一遍。
   */
  projectSettings: { 被忽略: string[] }
  /** 计划模式档（spec/plan-mode.md 演进节）。 */
  planMode: import('@daluo/core').PlanModeChoice
  /** 请求不变式检查（spec/llm-transport.md 演进3）：缺省关，`DALUO_INVARIANTS=1` 开。 */
  invariants: boolean
  /** 自动召回（`[context:memory]` 正文 + `[context:memory-index]` 常驻索引）开不开：`--no-auto-recall` 或 `DALUO_AUTO_RECALL=0` 关（`G4-55`；`G4-54` 消融实验的前置）。 */
  自动召回: boolean
  /**
   * 危险模式的**运行中开关**（刀62，`/danger`）：改本进程的档位 + Guardian 的审查开关（**不写设置**）。
   * 装配时的初值仍由 `DALUO_DANGER` 决定（`isDanger()` 是当下值，不是快照）。
   */
  setDanger: (on: boolean) => void
  isDanger: () => boolean
  /**
   * 可读根（刀64，`/allow-dir`）：`cwd` 之外那几份（技能根 + 设置里的 `permission.readRoots` + 本会话加的）。
   * `allowReadRoot` 加一个——**只加读**（policy 的双根只在只读工具上生效，写仍只认工作目录）。
   */
  readRoots: () => string[]
  /** 可读根 + 来源（刀71 `/allow-dir rm`）：面板要标「这条是哪来的」，删的时候按来源分句说后果。 */
  readRootsWithSource: () => ReadRootEntry[]
  allowReadRoot: (dir: string, opts?: { 保存?: boolean }) => Promise<{ dir: string; 已在列: boolean; 保存: boolean; 文件?: string }>
  /** 撤掉第 n 个可读根（刀71）：内存立刻生效，来自设置的连盘一起删；env 那份删不掉——回执会说出来。 */
  removeReadRoot: (序号: number) => Promise<RemoveReadRootResult>
}

/**
 * **「总是允许（写进设置）」这个应答的收尾**（刀67b）——抽成纯逻辑是为了能单独判。
 *
 * 规则已经在**选项里**（`答.rule`，请求方算好的），这里只做两件事：落盘、把结果翻成执行侧语义。
 *
 * **落盘失败时不给放行**（回 `deny` + 一句人话），而不是「只放这一次」：按钮上写的是「总是允许」，
 * 做不到就如实说——静默降级成一次性，用户会以为下次不问，然后被再问一遍还不知道为什么。
 * 这句话经 dispatch 落进**工具结果**（消息区与模型都看得见），所以它是可见的；句子里同时给出
 * 备选的那两档（允许一次 / 本会话总是允许），用户知道下一步能点什么。
 *
 * 成功则按 `allow` 收尾即可：规则已经被推进入 policy 读的那份数组（`setupSession` 里同一个引用），
 * 下一次判定自己就免问了——执行侧不该再记第二份状态。
 */
export async function 落实持久应答(
  答: PermissionAnswer,
  persist: (rule: import('@daluo/core/internal').PermissionRule) => Promise<unknown>,
): Promise<PermissionAnswer> {
  if (答.kind !== 'allow-persist') return 答
  try {
    await persist(答.rule)
  } catch (e) {
    return { kind: 'deny', reason: `写不进设置：${e instanceof Error ? e.message : String(e)}（这次没有放行——可改用「允许一次」或「本会话总是允许」）` }
  }
  return { kind: 'allow' }
}

export async function buildSession(
  cwd: string,
  resumeLog?: string,
  提问?: PromptBridge,
  命令行关自动召回 = false,
  resolveUnknownOutcome = false,
  permissionModeRaw?: string,
  agent?: import('@daluo/core').AgentProfile,
): Promise<Session> {
  // 会话装配（G4 收口）：policy + guardian + escalation + 工具 + 确认通道一处装配，三入口共用
  //
  // 确认通道两种来源（刀58）：交互面板用**自己那块 UI 的桥**（`ask.ts`）——readline 与
  // alt screen 抢同一个终端，prompt 会被 ink 的下一帧盖掉（用户看不到，也就答不了）；
  // 一次性（`tuiOnce`）没有面板，沿用 readline（非 TTY 时是 `undefined` = fail-safe 偏拒）。
  const s = await setupSession({
    cwd,
    sessionId: `t-${Date.now()}`,
    ...(permissionModeOf(permissionModeRaw) !== undefined ? { permissionMode: permissionModeOf(permissionModeRaw) } : {}),
    /**
     * CUA 的首次同意走**同一块提问 UI**（刀58 的问答通道）。**交给 `setupSession` 接**（而不是在这里
     * `setAsk`）：`--permission-mode` 的「不弹」由装配层统一判定（`cuaAsk` 入参），
     * 每个入口各写一次 `setAsk` 就必然漏一处——TUI 这里此前正是漏的那一处（2026-11-25 独立审查抓到）。
     */
    ...(提问?.可用 ? { cuaAsk: 提问.ask } : {}),
    ...(agent !== undefined ? { agent } : {}),
    ...(提问 !== undefined
      ? (提问.可用 ? { confirm: 提问.confirm } : {})
      : { confirm: createConfirmChannel({ isTTY: Boolean(process.stdin.isTTY) }) }),
  })
  /**
   * 结构化权限（刀67）：面板可用时**接管**权限 ask（`askPermission` 优先于 `askUser`）。
   *
   * 「本会话总是允许」的落账写在**这里**——与 server 的 `ask-channel` 同一条规则（谁拿到答案谁记账），
   * 而不是让 dispatch 或 policy 去写：那两处都不知道「用户到底点了哪个按钮」。
   */
  const grants = s.sessionGrants
  const 权限应答 = 提问?.可用
    ? async (req: PermissionRequest): Promise<PermissionAnswer> => {
        const 答 = await 提问.askPermission(req)
        if (答.kind === 'allow-session') grants.grant(req.toolName, { at: new Date().toISOString() })
        return 落实持久应答(答, s.persistPermissionRule)
      }
    : undefined
  const memorySession = { injected: new Set<string>(), used: 0 }
  const tokenEstimator = new TokenEstimator(1 / charsPerTokenOf(s.llmConfig)) // 初始密度来自配置声明（spec/token-meter.md）
  // 遥测：环境变量 > `<configHome>/telemetry.json`（与 server 同一份实现；默认 null）。
  const telemetry = createTelemetryFromEnv({ ...telemetryEnvFromFile(userConfigDir(process.env)), ...process.env })
  const llm = telemetry === null ? s.llm : s.llm.withTelemetry(telemetry)
  return {
    projectDocsDisabled: s.projectDocsDisabled,
    runner: new AgentRunner(),
    llm,
    telemetry,
    llmConfig: s.llmConfig,
    decision: s.decision,
    memory: s.memory,
    ...(s.persona !== undefined ? { persona: s.persona } : {}),
    memorySession,
    tokenEstimator,
    assemblyClose: s.assembly.close,
    logFile: resumeLog ?? s.logFile, // 续跑（G5）：用既有日志，runner restore 后沿用历史 sessionId
    sessionId: s.sessionId,
    // 续跑时**顺手读回标题**（刀17 `/rename`）：这份投影只有这一个读点，跑起来后 runner 还会再折一次，
    // 但面板要显示的东西在**挂载那一刻**就得有（不然「这个名字的会话」看起来像没名字）。
    title: resumeLog === undefined
      ? ''
      : (await EventLog.restore(resumeLog, { onTruncated: () => undefined })).state.title ?? '',
    cwd,
    // 技能运行时（spec/builtin-skills.md）：授权与执行器都来自 setupSession 的同一份装配
    skillGrants: s.skillGrants,
    skillExec: s.skillExec,
    skillRunContext: s.skillRunContext,
    tools: s.tools as never[], // 内置 + 插件（spec/plugin-tools.md）
    ...(s.agentPrompt !== undefined ? { agentPrompt: s.agentPrompt } : {}),
    ...(s.agentToolAllowlist !== undefined ? { agentToolAllowlist: s.agentToolAllowlist } : {}),
    ...(s.agentSkillAllowlist !== undefined ? { agentSkillAllowlist: s.agentSkillAllowlist } : {}),
    ...(s.agentSubagentRoles !== undefined ? { agentSubagentRoles: s.agentSubagentRoles } : {}),
    requireGoalCompletion: s.goalMode, // 目标模式（缺省关）
    ...(resolveUnknownOutcome ? { resolveUnknownOutcome: true } : {}),
    ...(s.confirm ? { confirm: s.confirm } : {}),
    permissionModeAutoDeny: s.permissionModeAutoDeny,
    ...(权限应答 !== undefined ? { askPermission: 权限应答 } : {}),
    sessionGrants: s.sessionGrants,
    persistPermissionRule: s.persistPermissionRule,
    permissionRules: s.permissionRules,
    permissionProofs: s.permissionProofs,
    permissionShadows: s.permissionShadows,
    removePermissionRule: s.removePermissionRule,
    ...(提问?.可用 ? { 问答: 提问.ask } : {}),
    skills: s.skills,
    budget: s.budget,
    ...(s.pricing !== undefined ? { pricing: s.pricing } : {}),
    compact: s.compact,
    projectSettings: s.projectSettings,
    planMode: s.planMode,
    invariants: s.invariants,
    自动召回: 自动召回开着(process.env, { 命令行关: 命令行关自动召回 }),
    setDanger: s.setDanger,
    isDanger: s.isDanger,
    readRoots: s.readRoots,
    readRootsWithSource: s.readRootsWithSource,
    allowReadRoot: s.allowReadRoot,
    removeReadRoot: s.removeReadRoot,
  }
}

/** TUI 的 run 需要的技能运行时（单独导出：可用最小对象单测，不必拼整个 Session）。 */
export function 技能运行时Of(s: Pick<Session, 'skillGrants' | 'skillExec' | 'skillRunContext' | 'sessionId' | 'planMode' | 'cwd'>): {
  grants: Session['skillGrants']
  facts: ReturnType<typeof 技能事实Of>
  exec: Session['skillExec']
} {
  s.skillGrants.clear() // 授权是 run 级：开跑前清空
  // 执行器判定要带会话事实（否则会话授权恒为空、plan 档被当 normal）
  s.skillRunContext.sessionId = s.sessionId
  s.skillRunContext.mode = s.planMode === 'always' ? 'plan' : 'normal'
  return { grants: s.skillGrants, facts: 技能事实Of(s.cwd, true), exec: s.skillExec }
}

export function runOpts(s: Session, memorySession: Session['memorySession']) {
  return {
    /**
     * **技能运行时**（`spec/builtin-skills.md` §3/§4）：TUI 此前漏传这一项——模型看得见技能、
     * 也能加载正文，但 `allowed-tools` 不声明、`!`cmd`` 不执行（两处静默失效）。
     * 与 chat/run 同语义：开跑前清空授权、按工作区探 facts、复用装配层的执行器。
     */
    skillRuntime: 技能运行时Of(s),
    // 会话模型/提供方（刀16 `/model`，刀53 起含提供方）：**切换时**已经把 `s.llm` 与 `s.compact` 换成新的那套
    // （`应用选择`），所以这里直接用当下这份——「哪家 + 哪个模型」只有一处真相，不在每轮再推一遍
    // （推一遍的写法会让「换了家」与「没换家」出现两条派生路径，判据也钉不住第二条）。
    llm: s.llm,
    decision: s.decision,
    tools: s.tools,
    ...(s.agentToolAllowlist !== undefined ? { toolAllowlist: s.agentToolAllowlist } : {}),
    ...(s.agentSkillAllowlist !== undefined ? { skillAllowlist: s.agentSkillAllowlist } : {}),
    ...(s.agentSubagentRoles !== undefined ? { subagentRoles: s.agentSubagentRoles } : {}),
    ...(s.agentPrompt !== undefined ? { extraSystem: s.agentPrompt } : {}),
    skills: s.skills, // 技能注册表（spec/skill.md）
    budget: s.budget, // 运行预算（spec/budget.md）：主会话缺省 maxTurns 200
    ...(s.pricing !== undefined ? { pricing: s.pricing } : {}), // 成本预算要用的定价表（spec/pricing.md，G7-31）
    compact: s.compact, // 长会话压缩预算（spec/compaction.md 演进节）
    planMode: s.planMode, // 计划模式档（spec/plan-mode.md 演进节）
    ...(s.resolveUnknownOutcome === true ? { resolveUnknownOutcome: true } : {}),
    enableSubagent: true,
    enableWorkflow: true, // 声明式 DAG 编排（spec/workflow.md）
    teamAssembly: createTeamAssembly(), // Agent Teams 对等协作（spec/agent-team.md；第 7 刀：引擎在 @daluo/team）
    /**
     * 权限 ask 确认通道（G4——此前 tui 完全没有）。**`dontAsk` 下两个都不递**（`askPermission` 优先于
     * `askUser`，所以两条都得管）：只改 policy 挡不住用户插件在 `tools/pre-execute` 直接返回 ask。
     */
    ...(s.confirm && !s.permissionModeAutoDeny ? { askUser: s.confirm } : {}),
    // 结构化权限（刀67）：有它时 dispatch 走**选项表**而不是布尔（`askPermission` 优先于 `askUser`）。
    ...(s.askPermission && !s.permissionModeAutoDeny ? { askPermission: s.askPermission } : {}),
    // 会话授予的**读门**（同 `askPermission` 的两面）：命中「本会话总是允许」就不再问。
    sessionGrants: s.sessionGrants,
    // 模型提问（`ask_user_question`，刀58）：与权限确认**同一条 UI**，但决策类型不同
    // （无通道时那边 fail-safe 拒、这边工具根本不注册——`spec/ask-user-question.md` 决策 1）。
    ...(s.问答 ? { askQuestion: s.问答 } : {}),
    ...(s.自动召回 ? { autoRecall: { store: s.memory.projects, limit: 5, session: memorySession, ...(s.memory.authorization ? { authorization: s.memory.authorization } : {}) } } : {}),
    // 工作区 cwd：动态上下文块（date/workspace）与**文件变更前自动打点**（spec/workspace-rewind.md）都用它。
    // 此前 tui 不传 ⇒ 这两件在 TUI 里静默不生效（判据查不到那种「跑了但没接」）。
    env: { cwd: s.cwd },
    autoExtract: autoExtractBoundary({ store: s.memory.projects, ...(s.memory.authorization ? { authorization: s.memory.authorization } : {}) }), // 引擎边界段（@daluo/memory，第 5 刀）：内核保「何时」、引擎管「怎么做」
    tokenEstimator: s.tokenEstimator,
    toolResultsDir: join(s.cwd, '.daluo', 'tool-results'),
    invariants: s.invariants, // 请求不变式检查（缺省关，DALUO_INVARIANTS=1 开）
    ...(s.projectDocs ? { projectDocs: s.projectDocs } : {}),
    projectDocsDisabled: s.projectDocsDisabled, // 规范注入开关的生效值（子目录懒注入与根规范同开同关）
    ...(s.persona !== undefined ? { coreSystem: s.persona.text, personaId: s.persona.id } : {}), // 人格核心 + 记忆归属（--persona 或设置默认人格）
    stream: true,
    // 续跑的一致性告知（G3-19）：本版本不认识的条目被跳过时出声——
    // TUI 的面板没有通知位，故与 G3-20 的跨 worktree 提示同路走 stderr（不污染面板）。
    // 上一回合没跑完的调用（G3-16）：走 stderr（面板没有通知位，与 G3-20 的提示同路）
    onInterruptedTurn: (info: CloseInterruptedTurnResult) => process.stderr.write(`${interruptedCallsReport(info.calls)}\n`),
    onIgnored: (info: IgnoredEventInfo) => process.stderr.write(
      `  ⚠ 会话日志含本版本不认识的事件（${info.type}，第 ${info.line} 行）——已跳过（它来自更新的版本）\n`,
    ),
  }
}


/** 一次 run 包 trace（CLI/TUI 与 server 同一语义：run → generation/tool 子 span）。 */
export function 跑一轮(
  s: Session,
  输入: Parameters<AgentRunner['run']>[0],
): Promise<Awaited<ReturnType<AgentRunner['run']>>> {
  return s.telemetry === null
    ? s.runner.run(输入)
    : s.telemetry.run({ sessionId: s.sessionId, logFile: s.logFile, model: s.llm.model }, () => s.runner.run(输入))
}

/** 把工具回调包上 tool span（调用方原有的 UI 更新照旧执行）。 */
export function 带遥测工具<T extends { toolCallId: string; toolName: string }, R extends { toolCallId: string; ok: boolean }>(
  s: Session,
  onCall: (e: T) => void,
  onResult: (e: R) => void,
): { onToolCall: (e: T) => void; onToolResult: (e: R) => void } {
  return {
    onToolCall: (e) => {
      s.telemetry?.startTool({ toolCallId: e.toolCallId, toolName: e.toolName })
      onCall(e)
    },
    onToolResult: (e) => {
      s.telemetry?.endTool(e.toolCallId, { status: e.ok ? 'ok' : 'error' })
      onResult(e)
    },
  }
}
