/**
 * `@daluo/core` 的**策展入口**（spec/sdk-surface.md）：这里的每一个符号都是对外契约。
 *
 * **规则（改动前先读）**：本文件**不许出现 `export *`**——新增导出必须在此显式列举，
 * 并想清楚「它是契约，还是内部实现」。内部实现请加进 `src/internal.ts`（`@daluo/core/internal`，
 * **无兼容承诺**）。
 *
 * **为什么要有这份策展**：此前 45+ 条 `export *` 等于把整棵模块树当公开面——368 个导出里
 * 仓库内真正被别的包引用的只有 48 个，其余是「没人拦着」泄漏出来的（`api-surface.json` 的
 * 快照只让变化可见，不代替决策）。收窄的时机是**现在**：外部消费者为 0 时收窄是免费的，
 * 有人依赖之后再收窄就是 breaking change。
 *
 * **判据**（细化基线见 spec/sdk-surface.md）：①嵌入 daluo 绕不开的（runner/LLM/事件真相/工具契约）；
 * ②跨包在用的真 API；③插件形态的能力面（policy 决策点/skill provider/MCP 两端/记忆）。
 * 不满足的进 internal——**提上来是加号，不是破坏性变更**。
 */

// ── DI 基座 ──
// 插件/扩展的注入点本身（fork 自 cordis）。
export { Context, Service } from '@daluo/cordis'

// ── 会话真相：事件词汇表 ──
// 日志格式即对外契约。**类型全给**（读日志要能收窄联合），**schema 只给核心消息词汇**（只有构造 user/assistant/tool 消息才需要它；特性事件用 SessionEvent
// 联合校验即可）。
export { AssistantDeltaSchema, ContentPartSchema, MessageAssistantSchema, MessageUserSchema, SessionCreatedSchema, SessionEvent, ToolResultSchema, isTextPart, isToolCallPart } from './session/event/schema.ts'
export { cleanTitleText, fallbackSessionTitle, sessionTitleOf, truncateTitleUtf8, TITLE_MAX_BYTES, TITLE_MAX_CHARS } from './session/title.ts'
export { clampFontSize, loadSettingsForProject, loadSettingsSync, 合并项目级设置, 项目级忽略提示, normalizeGoalMode, normalizeProcessDisplay, normalizeSendWhileBusy, normalizeSessionOrder, normalizeTheme, normalizeUiScale, normalizeVim, SETTING_AGENT_PERSONA_FILE, SETTING_PERMISSION_READ_ROOTS, SETTING_PERMISSION_RULES, SETTING_PERMISSION_READ_ONLY_PROGRAMS, SETTING_HOOKS_COMMANDS, SETTING_PLUGINS_DISABLED, 外部Hook配置, SETTING_UI_FONT_SIZE, SETTING_UI_GOAL_MODE, SETTING_UI_PROCESS_DISPLAY, SETTING_UI_SCALE, SETTING_UI_SEND_WHILE_BUSY, SETTING_UI_SESSION_ORDER, SETTING_UI_THEME, SETTING_UI_VIM, UI_FONT_SIZE_DEFAULT, UI_FONT_SIZE_MAX, UI_FONT_SIZE_MIN, UI_SCALE_STEPS } from './settings/settings.ts'
export type { AssistantDelta, CompactionSummary, ContentPart, Goal, GoalSet, MessageAssistant, MessageUser, PlanMode, SessionCreated, SubagentReport, SubagentStart, TaskEvidence, TeamMemberCreate, TeamMessage, TeamMessageDelivered, TeamMessageQueued, TeamTask, TeamTaskResult, TeamTaskUpdate, Todo, TodoUpdate, ToolResult, WorkflowEnd, WorkflowNode, WorkflowStart } from './session/event/schema.ts'

// ── 遥测（OTLP/HTTP JSON；spec/observability.md，`D-26`）──
export { createOtlpTelemetry, createTelemetryFromEnv, OtlpTelemetry, telemetryConfigFromEnv, type OtlpTelemetryConfig } from './telemetry/otlp.ts'
export { telemetryEnvFromFile } from './telemetry/config-file.ts'
export type { GenerationTelemetry, RunTraceInfo, ToolSpanInfo, 遥测, 遥测Span, 遥测值 } from './telemetry/types.ts'

// ── 工作区 git 事实（spec/web-git.md） ──
// 只读派生：分支/上游/领先落后/变更清单 + 单文件 diff。页面的「变更」面板用它，
// 系统提示词那一行（env.gitStatus）也用它的格式化产物——一处算、两处用。
export { GIT_DIFF_MAX_BYTES, GIT_MAX_FILES, GIT_TIMEOUT_MS, formatGitStatus, parsePorcelainZ, readGitDiff, readGitFacts, safeGitPath, statusLabel } from './git/facts.ts'
export { branchNameProblem, checkoutGitBranch, listGitBranches, type GitBranch } from './git/branches.ts'
export { commitGitPaths, GIT_COMMIT_MESSAGE_MAX, GIT_COMMIT_TIMEOUT_MS, type GitCommitCode, type GitCommitResult } from './git/commit.ts'
export type { GitChangedFile, GitFacts } from './git/facts.ts'

// ── 终端 → @daluo/terminal（2026-11-05 拆出，内核边界收敛第 3 刀） ──
// 契约跟着搬（不留垫片）：TerminalRegistry / TerminalSession / ansi 工具 / rc 四件与全部终端
// 类型都从 `@daluo/terminal` 导出；core 内部对 terminal 零引用（审计逐项核实）。
// 快照 diff 见 api-surface.json 本次提交。

// ── 会话读态（fold：事件 → 当前态） ──
// 封装的唯一读法；fold 的返回类型必须一起给，否则拿到的值没法标注类型。
export { emptySession, foldEvent, foldSession } from './session/fold.ts'
export type { FoldedAssistantMessage, FoldedSession, FoldedTeam, FoldedUserMessage, SessionMessage, ToolCallState } from './session/fold.ts'

// ── 会话呈现投影（thread：事件 → 回合视图，Web 会话页消费） ──
export { buildThread } from './session/thread.ts'
export type { ThreadInboxItem, ThreadToolCall, ThreadTurn, ThreadView } from './session/thread.ts'

// ── 因果树（事件 → span 树；RCA / 可视化消费） ──
// 与 fold/thread 同一批事件的第三种派生。判据①：宿主拿 `loadEvents` + 子代理/工具事件做根因分析
// 绕不开它——不给这层，嵌入方只能自己重写一份上游追踪（第二份口径、与 cli `daluo log --tree` 打架）。
// `TraceEvidence`（`data` 事件自带 / `seq` 由序号推断）必须一起给：宿主得能把「实测」与「推断」分开呈现。
export { buildTraceTree } from './session/trace-tree.ts'
export type { TraceEvidence, TraceSpan, TraceSpanKind, TraceStatus, TraceTree } from './session/trace-tree.ts'

// ── 会话存储（append-only JSONL） ──
// 写走 EventLog、读走 loadEvents；格式版本与 torn-tail 信息是消费者必须能看到的。
// ── 宿主斜杠命令（spec/commands.md）──
// 注册表是宿主能力面（CLI/未来 HTTP/UI 入口共用）；执行语义（两事件落盘、admission miss、
// settle）单一来源在 core。内置命令集是产品决策，注册在各入口装配处（core 不内置）。
export { CommandRegistry } from './session/commands.ts'
export { createBuiltinCommandRegistry } from './session/builtin-commands.ts'
export type { CommandContext, CommandDescriptor, CommandHandler, RegisterCommandOptions } from './session/commands.ts'

export { EventLog, appendEventLocked, withEventLogWriteLock, withLogLock } from './session/event-log.ts'
export { DEFAULT_EVENT_MAX_BYTES, DALUO_FORMAT_VERSION, EVENT_MAX_BYTES_BY_TYPE, EventTooLargeError, PAYLOAD_EVENT_MAX_BYTES, eventMaxBytes, loadEvents, readRepairs, repairLedgerPathOf } from './session/storage/jsonl.ts'
export type { IgnoredEventInfo, LoadOptions, RepairNote, TornTailInfo } from './session/storage/jsonl.ts'

// ── 项目布局（`.daluo/` 下放什么） ──
// 用户可见的数据落点，属契约（消费者要知道去哪读会话/记忆/产物）。
export { daluoDirOf, globalMemoryFile, makeNewSessionLogFile, projectMemoryFile, resolveSessionIndex, sessionIndexFileOf, sessionsDirOf, toolResultsDirOf } from './session/project-paths.ts'

// ── 文件时间线 / 快照（spec/workspace-rewind.md） ──
// 宿主面只给**读**（GitHub issue #8）：列快照 + 报磁盘代价，供面板/状态栏显示「能回到哪、占了多少」。
// **打点与回退不给**：打点由 dispatch 在每次改文件前自动做（单点真相），回退是 `daluo rewind to`
// 的用户动作——摆上契约会诱使嵌入方自己打点，与那条自动路打架。
export { listCheckpoints, snapshotCost } from './workspace/snapshot.ts'
export type { CheckpointInfo, SnapshotCost } from './workspace/snapshot.ts'

// ── 运行一次会话 ──
// 嵌入 daluo 的最小面：runner + LLM 客户端与配置 + 结束原因。
// `assembleSystemPrompt` 在列：自建循环（用下面的 Scheduler/createRequestStep）必须能拿到同一份系统提示词，
// 否则自建出来的循环是个「没有行为指引的 agent」。**内建工具工厂**（goal/todo/plan/verify…）不公开——
// AgentRunner 负责装配；将来若自建循环需要，从 internal 提上来即可（加法，不破坏）。
export { AgentRunner } from './agent/runner.ts'
export { assembleSystemPrompt } from './agent/system-prompt.ts'
export type { ModelDelta, RunInput, RunOutput, RunStopReason } from './agent/runner.ts'
// R9 具名角色子代理（spec/subagent-roles.md）：装配方声明角色，模型只能按名选
export { resolveSubagentRoles } from './agent/tools/subagent.ts'
export type { ResolvedSubagentRole, SubagentRole } from './agent/tools/subagent.ts'
// Agent 装配档（spec/agent-profiles.md）：机制在 core（扫描/校验/收窄），档的内容由项目提供
export { listAgentProfileNames, loadAgentProfile, loadAgentProfiles, MAX_AGENT_PROFILE_BYTES, parseAgentProfile, parsePluginAgentProfile, profileSubagentRoles, resolveAgentProfile, resolveAgentSubagentRoles } from './agent/profile.ts'
export type { AgentProfile } from './agent/profile.ts'
export { agentAllowedNames, applyAgentProfile, narrowMcpTools, narrowSkills, narrowTools } from './agent/profile-tools.ts'
// 档目录与「用户级要不要读」（spec/agent-profiles.md）：一处判定，装配点不许各写一遍
export { agentProfileRoots, 用户级档目录开着, 用户级档目录旋钮 } from './agent/profile-roots.ts'
export { pluginAgentProfileRoots } from './agent/plugin-agents.ts'
export type { PluginAgentRootsOptions } from './agent/plugin-agents.ts'
export type { AgentProfileRoot } from './agent/profile-roots.ts'
// 运行预算（spec/budget.md）：嵌入方要能命名类型 + 复用产品缺省（主会话 maxTurns 200）与 env 覆盖。
export { BUDGET_TIME_WARNING_RATIO, DEFAULT_MAX_TURNS, DEFAULT_SESSION_BUDGET, DEFAULT_VERIFY_BUDGET, SESSION_DURATION_BUDGET_MINUTES_ENV, SESSION_MAX_MINUTES_ENV, SESSION_MAX_TURNS_ENV, VERIFY_DURATION_BUDGET_MINUTES_ENV, VERIFY_MAX_MINUTES_ENV, VERIFY_MAX_TURNS_ENV, VERIFY_SMALL_EDIT_LINES_ENV, sessionBudgetFromEnv, smallEditLinesFromEnv, verifyBudgetFromEnv } from './agent/budget.ts'
export type { BudgetTimeWarning, RunBudget } from './agent/budget.ts'
// 计划模式档（spec/plan-mode.md 演进节）：产品入口要能命名它 + 复用 env 解析。
export { PLAN_MODE_ENV, parsePlanModeEnv } from './agent/auto-plan.ts'
export type { PlanModeChoice } from './agent/auto-plan.ts'
export { SessionLabelError, assertLabelsOk, labelsOf, setLabels } from './session/labels.ts'
export { 空读位表, 取读位, 序列化读位, 解析读位, 记读位, 读位上限, 读位文件, 读读位, 写读位 } from './session/read-positions.ts'
export type { 读位, 读位表 } from './session/read-positions.ts'
export { 空提醒表, 加提醒, 删提醒, 该提醒, 确认提醒, 序列化提醒, 解析提醒, 提醒上限, 提醒文件, 读提醒, 写提醒 } from './session/reminders.ts'
export { currentHost, runAsHost } from './agent/host-scope.ts'
export type { 提醒, 提醒表 } from './session/reminders.ts'
export type { SessionLabelMap } from './session/labels.ts'
export { MAX_LABELS, MAX_LABEL_KEY_CHARS, MAX_LABEL_VALUE_CHARS } from './session/event/schema.ts'
export { RunRegistry } from './agent/run-registry.ts'
export type { RunFilter, RunHandle, RunRecord, RunStatus, StartRunInput } from './agent/run-registry.ts'
// 后台子代理的**常驻读数**（刀73b）：屏上要显示「还有几个在跑」——只给只读的 id/label，
// 不给 registry 那只带 stop/send/spawn 的手（那是模型工具的权，读数不该顺手能停任务）。
export { runningBackgroundSubagents } from './agent/async-agent.ts'
export type { RunningSubagentReadout } from './agent/async-agent.ts'
export { LlmClient } from './llm/client.ts'
export type { ChatMessage, LlmClientRetryOpts, LlmResponse, LlmToolCall, LlmToolCallWire, LlmToolDef } from './llm/client.ts'
export { assertExtraHeaders, loadLlmConfig, RESERVED_EXTRA_HEADERS } from './llm/env.ts'
export type { LlmConfig } from './llm/env.ts'
/**
 * 结构化输出（R12；spec/llm-structured.md）：**产品最常用的那一件**——给模型一个 schema 拿回合法 JSON。
 * `completeStructured`（调用 + 校验 + 回喂重试）、`parseStructured`（纯函数，不抛）、
 * `stripJsonFence`（全仓唯一的围栏剥离）。失败抛 `LlmStructuredError`（带原文与字段路径）。
 */
export { LlmStructuredError, completeStructured, parseStructured, stripJsonFence } from './llm/structured.ts'
export type { CompleteStructuredOptions, ParseResult } from './llm/structured.ts'

// ── 可嵌入的会话工厂（spec/embedding-sdk.md，`G9-14`）──
// 「把 daluo 当库装进去」的最小面：工厂 + 内存 session + 会话级订阅。**不复制装配**——`llm`/`decision`/`tools`
// 由调用方给（`assembleTools`/`assembleDecisionContext` 都在策展面上）；daluo 那份**全量**装配（凭证链/插件/
// 技能/记忆/确认通道）是产品决策（`cli-shared.ts` 的 `setupSession`），不是契约。
export { createAgentSession } from './session/agent-session.ts'
export type { AgentSession, CreateAgentSessionOptions, SessionRunOptions } from './session/agent-session.ts'
// 日志引用（路径 或 内存标签）：读 `AgentSession.logFile` 就用这组函数——**别自己比前缀**（那是第二份口径）。
export { MEMORY_LOG_PREFIX, isMemoryLogRef, memoryLogRef } from './session/log-ref.ts'

// ── 会话树（spec/session-tree.md，`G9-17`）──
// `forkedFrom` 出生记录的**读侧消费方**：从既有血缘派生**跨会话树**（此前写了没人读）。
// 只策展**派生**这一半；fork/rename/archive 那些**动词**留在内部面（同 `renameSession`/`setArchived` 的既有档次）。
export { childrenOf, sessionTree } from './session/tree.ts'
export type { SessionLineage, SessionTreeNode } from './session/tree.ts'

// ── 工具契约 ──
// 注册自己的工具、看装配面、按装配面派生（MCP server 就是这么派生的）。
export { assembleTools } from './agent/assembly.ts'
export type { AssembleToolsInput, LspAssemblyInput, ToolAssembly } from './agent/assembly.ts'
export { foldToLlmMessages } from './agent/to-llm.ts'
export { executeCall } from './agent/tool-dispatch.ts'
export { ToolRegistry } from './agent/tool-registry.ts'
export type { RegisteredTool } from './agent/tool-registry.ts'
export type { Tool, ToolFileAccess, ToolMetadata, ToolOutcome } from './agent/tool.ts'
export { daluoTools } from './agent/tools/index.ts'

// ── 权限与决策点（插件接缝） ──
// policy 三档 + 五个 waterfall 决策点的类型与派发器——第三方挂行为就挂在这里。
export { DEFAULT_BASH_ASK_RULES, SAFE_READONLY_PROGRAMS, createPolicy } from './agent/policy.ts'
export type { PolicyConfig, PolicyProfile, ToolPolicy } from './agent/policy.ts'
// 权限档 / 沙箱事实（2026-11-25）：装配层 provide 给 request-step 拼 `[context:policy]`；第三方载体接自己的 policy 时也用同一份。
export { computePolicyFacts, POLICY_FACTS_SERVICE, policyContextText } from './agent/policy-facts.ts'
export type { PolicyFacts } from './agent/policy-facts.ts'
export type { AskQuestion, UserAnswer, UserQuestion } from './agent/tools/ask-user-question.ts'
export { dispatchErrorPoint, dispatchExecute, dispatchPostExecute, dispatchPreExecute, dispatchRequestPoint } from './hooks/decision-points.ts'
// 外部命令 hook（P1-70，spec/external-hooks.md）：对外只给「服务键 + 配置类型」——
// 宿主/插件往 ctx 里放配置用它，跑不跑、怎么跑是 core 内部实现（其余符号在内部门）。
export { EXTERNAL_HOOKS_SERVICE } from './hooks/external.ts'
export type { ExternalHookConfig, ExternalHookEvent } from './hooks/external.ts'
export type { ErrorDisposition, PendingRequest, PostExecuteOutcome, PreExecuteOutcome, ToolExecution, ToolPostResult, ToolPreExecution } from './hooks/decision-points.ts'

// ── 声明式编排（scheduler + 内建 step） ──
// 「分支是 step，不是 loop 里的 if」——自建循环要用 Scheduler 与三个内建 step；完成契约的判定细节留在内部。
export { createRequestStep } from './agent/request-step.ts'
export type { RequestStepConfig } from './agent/request-step.ts'
export { createToolDispatchStep } from './agent/tool-dispatch.ts'
export { Scheduler } from './session/scheduler/scheduler.ts'
export type { RunResult, Step, StepContext, StepId, StepOutcome } from './session/scheduler/scheduler.ts'
export { COMPLETION_GUARD_STEP_ID, DEFAULT_COMPLETION_NUDGES, DEFAULT_UNVERIFIED_CLAIM_PATTERNS, DEFAULT_VERIFY_PATTERNS, createCompletionGuardStep } from './session/scheduler/steps/completion-guard.ts'
export type { CompletionGuardConfig, VerificationInspection, VerificationTools } from './session/scheduler/steps/completion-guard.ts'

// ── 流程资产：项目级注册表（spec/workflow.md 演进「流程注册表」，2026-11-10） ──
// 判据①「嵌入 daluo 绕不开的」：宿主做确定性编排要能**自己管理流程资产**（存/删/查）——
// 否则只剩三条烂路：靠模型调工具（不确定）、自己拼 `.daluo/workflows.jsonl`（第二份口径、
// 跳过全部校验）、或 fork CLI 子进程（丢掉 SDK 的意义）。
// 只给 `createWorkflowRegistry({ cwd })` 一个入口：路径是它的实现细节，宿主不必知道文件名。
// **执行不在这**：跑一套流程要么让会话里的模型调 `workflow({ name })`（走完整装配：工具面 +
// 子代理 + 事件记账），要么用 CLI `daluo run --workflow <name>`——子代理装配属产品装配，
// 不是契约（同 `spec/embedding-sdk.md` 的 Out of Scope）。
export { createWorkflowRegistry, WORKFLOW_DEF_MAX, WORKFLOW_DEF_NAME_MAX } from './agent/workflow/registry.ts'
export type { WorkflowDefinition, WorkflowRegistry } from './agent/workflow/registry.ts'

// ── 上下文治理（压缩与预算） ──
// 长会话是嵌入方绕不开的账；压缩入口与阈值口径公开，内部排序/摘要细节不公开。
export { compactSession } from './session/compaction.ts'
export type { CompactOptions, CompactVerdict } from './session/compaction.ts'
export { DEFAULT_CONTEXT_WINDOW_TOKENS, SESSION_COMPACT_BUDGET, SESSION_KEEP_MESSAGES_ENV, sessionCompactBudget, compactBudgetForModel, contextThresholdTokens, estimateTokens } from './session/context-budget.ts'
export type { ContextBudget, SessionCompactBudget } from './session/context-budget.ts'
export { TokenEstimator } from './session/token-estimator.ts'

// ── 记忆 ──
// 记忆是 append-only 的独立日志，读写与折叠口径属契约。
// ── 记忆引擎 → @daluo/memory（2026-11-05 拆出，内核边界收敛第 5 刀） ──
// 契约跟搬：MemoryStores / MEMORY_TYPES / MemoryLog / foldMemory* 等全部记忆导出迁至
// `@daluo/memory`（引擎 = 存储 + 精华闸 + 脱敏 + 授权判定 + 三工具 + LLM 提取）。
// 留在 core 的：memory/extract 事件 schema（词汇表冻结）、splitQueryTerms（两族共用打分
// 口径，session/search-terms.ts）、设置键名与授权账本读取、路径约定。快照 diff 见
// api-surface.json 本次提交。

// ── 技能 ──
// 技能供给方是插件形态（自带 provider 注册进 registry）。
export { FileSystemSkillProvider, parseSkillMd, skillRootsFromEnv, SKILL_ROOTS_ENV } from './skill/fs-provider.ts'
export { PluginSkillProvider, PLUGIN_ROOT_TOKENS, PLUGIN_SKILLS_ENV, PLUGIN_SKILL_MAX_BYTES, PLUGIN_SKILL_MAX_DEPTH, PLUGIN_SKILL_MAX_DIRS, PLUGIN_SKILL_MAX_PACKAGES, PLUGIN_SKILL_MAX_SKILLS, 插件技能开着 } from './skill/plugin-provider.ts'
export { 技能用户级根开着, 技能用户级根旋钮 } from './skill/roots-knob.ts'
export { BUNDLED_SKILLS, BundledSkillProvider, 内置技能开着 } from './skill/bundled-provider.ts'
export { skillInvocationFlagsOf, 模型可见的 } from './skill/invocation-flags.ts'
export type { BundledSkillProviderOptions, BundledSkillSource } from './skill/bundled-provider.ts'
export type { SkillInvocationFlags } from './skill/invocation-flags.ts'
export type { FileSystemSkillProviderOptions, SkillRoot } from './skill/fs-provider.ts'
export type { PluginSkillProviderOptions } from './skill/plugin-provider.ts'
export type { SkillCandidate, SkillDefinition, SkillLookupOptions, SkillProvider, SkillProviderObservation, SkillSource } from './skill/provider.ts'
export { SkillRegistry } from './skill/registry.ts'
export { SkillGrants, 会话技能授权, 解析允许工具 } from './skill/grant.ts'
export type { SkillRuntime } from './skill/runtime.ts'
// 只放**装配方真的要用**的那一件：托管方探测结果给 CLI/server 组装 `SkillFacts`。
// 其余（钩子表、应用函数、URL 解析）是内部管道件，走 `@daluo/core/internal`——尤其**可变的钩子表
// 不该出现在 SDK 契约里**（那等于把「谁能挂代码钩子」公开成 import 级能力）。
export { 技能事实Of } from './skill/repo-host.ts'
export type { RepoHost } from './skill/repo-host.ts'
export type { SkillCommandExecutor, SkillCommandResult } from './skill/interpolate.ts'

// ── 会话检索与派生索引 ──
// 检索是消费者会用的能力面；语法/internal 结构（grams、扫描打分、派生表结构）不公开。
export { DerivedIndex, DerivedIndexBoundaryError } from './search/derived-index.ts'
export { SessionIndex } from './session/search-index.ts'
export type { RetrieveResult } from './session/search-index.ts'
export { searchSessions } from './session/search.ts'
export type { Doc, SessionSearchHit, SessionSearchOptions } from './session/search.ts'

// ── LSP ──
// 引擎已拆出 core（2026-11-05 第 6 刀，@daluo/lsp 能力包，契约跟搬口径）：LspServerConfig /
// parseLspServersEnv / createLspAssembly / LspAssembly 从 @daluo/lsp 导入；assembleTools 的
// 注入面类型 LspAssemblyInput 在本面（agent/assembly.ts）。

// ── MCP 两端 ──
// daluo 既能消费别人的 MCP server，也能把自己暴露成 MCP server——两侧都是对外契约。
export { mcpAssemblyFromEnv } from './mcp/assembly.ts'
export { pluginMcpServers, 插件Mcp开着, PLUGIN_MCP_ENV } from './mcp/plugin.ts'
export type { PluginMcpIssue, PluginMcpResult } from './mcp/plugin.ts'
export type { McpAssemblyHandle } from './mcp/assembly.ts'
export { McpStdioClient, mcpTextOfResult } from './mcp/client.ts'
export type { McpRpcClient, McpServerConfig, McpToolDecl } from './mcp/client.ts'
export { parseMcpServersEnv } from './mcp/env.ts'
export type { McpEnvIssue, McpEnvServer } from './mcp/env.ts'
export { McpHttpClient } from './mcp/http.ts'
export type { McpHttpConfig } from './mcp/http.ts'
export { McpSseClient } from './mcp/sse.ts'
export type { McpSseConfig } from './mcp/sse.ts'
export { McpWsClient } from './mcp/ws.ts'
export type { McpWsConfig, WebSocketFactory, WebSocketLike } from './mcp/ws.ts'
export { MCP_PROTOCOL_VERSION, exposedTools, handleMcpMessage, serveMcpStdio } from './mcp/server.ts'
export type { McpCallContext, McpToolCaller, McpToolServerOptions } from './mcp/server.ts'
export { GOAL_ENV, goalModeFromEnv } from './agent/goal-mode.ts'
export { connectMcpServer, mcpTool } from './mcp/tools.ts'
export type { McpServerHandle } from './mcp/tools.ts'

// ── 插件体系（宿主侧装载，spec/plugin-system.md） ──
// **契约**：判据表里「插件形态的能力面」明确算对外契约——插件作者要的就是这几个符号
// （条目形状、装载与落定审计、配置来源解析）。
export { describeRow, entryProblem, loadPlugins, pluginFromExports, PluginLoadError, resolveEntrySpecifier } from './plugin/loader.ts'
export type { LoadPluginsOptions, PluginAuditRow, PluginEntry } from './plugin/loader.ts'
export { entriesFromFile, PLUGINS_ENV, PLUGINS_FILE_ENV, PLUGINS_FILE_NAME, resolvePluginConfig, USER_PLUGINS_FILE_NAME } from './plugin/config.ts'
export type { ResolvePluginConfigInput, ResolvedPluginConfig } from './plugin/config.ts'
export { afterEditDiagEntry, decisionEntries, guardianEntry, policyEntry } from './plugin/builtins.ts'
export type { DecisionEntriesInput } from './plugin/builtins.ts'
export { assembleDecisionContext, resolveDecisionEntries } from './plugin/assembly.ts'
export type { DecisionAssembly, DecisionAssemblyInput } from './plugin/assembly.ts'
export { PLUGIN_UI_SERVICE, PluginUiNotFoundError, PluginUiRegistry, PluginUiValueError, rowProblem, normalizeValue, pluginUiProvider, PLUGIN_UI_TEXT_MAX } from './plugin/ui.ts'
export type { PluginUiRow, PluginUiRowView } from './plugin/ui.ts'
export { mergeTools, PLUGIN_TOOLS_SERVICE, PluginToolError, PluginToolRegistry, pluginToolsProvider, toolProblem } from './plugin/tools.ts'

// ── 插件 mods（声明式界面，spec/mods.md） ──
// **不进策展面**：编译层依赖 esbuild，而策展面的闭包只许 `@daluo/cordis/cosmokit/zod`
// （`check:sdk-surface` 的白名单）。注意：esbuild 仍是 core 的**安装依赖**（编译层要用），
// 这里挡的是「策展面闭包」把编译层拉进每个宿主的构建图，不是安装清单。
// 跨包在用的部分（CLI / server）从 `@daluo/core/internal` 拿，与其余内部 API 同一条纪律。

// ── 网络安全工具（SSRF 安全网） ──
// 安全相关的基础件，公开比让每个嵌入方各写一遍更安全。
export { fetchPublicText } from './net/fetch.ts'
export type { FetchTextOptions, FetchTextResult } from './net/fetch.ts'
export { htmlToText } from './net/html.ts'
export { assertFetchableUrl, isBlockedIp, normalizeHost, resolvePublicHost } from './net/ssrf.ts'
