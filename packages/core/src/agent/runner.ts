import { appendEventLocked } from '../session/event-log.ts'
/**
 * AgentRunner（spec/agent-runner.md + tool-loop.md）：把 EventLog + scheduler + transport + 决策点 + 工具
 * 串成 agent 会话（tool 循环：request → tool-dispatch → request … 直到最终文本）。只装配编排，不分支。
 */
import { Scheduler, type StepContext } from '../session/scheduler/scheduler.ts'
import { EventLog } from '../session/event-log.ts'
import { claimWriterLockOrThrow } from '../session/writer-lock.ts'
import { withFileLock } from '../workspace/file-lock.ts'
import { isMemoryLogRef } from '../session/log-ref.ts'
import { closeInterruptedTurn, type CloseInterruptedTurnResult } from '../session/recovery.ts'
import { makeAnnotator } from '../session/annotator.ts'
import { unknownOutcomeGate } from './interrupted-gate.ts'
export { makeAnnotator }
import { ensureSession } from '../session/lifecycle.ts'
import type { IgnoredEventInfo, TornTailInfo } from '../session/storage/jsonl.ts'
import { TokenEstimator } from '../session/token-estimator.ts'
import { peerLogFileIn, seatLogFileIn } from '../session/team-paths.ts'
import { 当前工作目录 } from '../session/working-directory.ts'
import { 取会话文件态 } from './file-gate.ts'
import { 工具面闸门 } from './tool-allowlist.ts'
import { measureSync } from '../perf/slow.ts'
import type { ProjectDocs } from './project-docs.ts'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { childCompactBudget, contextAnchorTokens, type ContextBudget } from '../session/context-budget.ts'
import { type SessionEvent, type UserImage } from '../session/event/schema.ts'
import { lastAssistantText } from './reply.ts'
import { checkpointTurnEnd } from '../workspace/mutation-checkpoint.ts'
import { budgetExceeded, BUDGET_GUARD_STEP_ID, DEFAULT_SESSION_BUDGET, createBudgetGuardStep, DEFAULT_SUBAGENT_BUDGET, DEFAULT_VERIFY_BUDGET, assertCostBudgetPriced, budgetOutputFields, describeBudgetStop, describeVerifyStop, type BudgetState, type BudgetTimeWarning, type RunBudget , type BudgetStopReason } from './budget.ts'
import type { RunOutput, RunStopReason } from './run-output.ts'
import { DENIAL_GUARD_STEP_ID, createDenialGuardStep } from '../session/scheduler/steps/denial-guard.ts'
import { REPEAT_GUARD_STEP_ID, createRepeatGuardStep } from '../session/scheduler/steps/repeat-guard.ts'
import { WAIT_STEP_ID, createWaitStep, describeWaitStop } from '../session/scheduler/steps/wait.ts'
import { PLAN_GUARD_STEP_ID, createPlanGuardStep, describePlanStop, type PlanStop } from '../session/scheduler/steps/plan-guard.ts'
import { describeCompactionStop, type CompactionStop } from '../session/scheduler/steps/overflow.ts'
import { fileHash } from './content-hash.ts'
import { readFileSync } from 'node:fs'
import { sumUsage } from '../session/usage.ts'
import { createRequestStep } from './request-step.ts'
import { nextPendingInput, type InboxMessage } from '../session/inbox.ts'
import { createToolDispatchStep } from './tool-dispatch.ts'
import { createSessionReadTool } from './tools/session-read.ts'
import { 装配工具组 } from './tool-groups.ts'
import { 波间命令运行器 } from './workflow/command-runner.ts'
import { detectOverflowStep, compactStep } from '../session/scheduler/steps/overflow.ts'
import {
  COMPLETION_GUARD_STEP_ID,
  createCompletionGuardStep,
  describeUnconfirmed,
  inspectCompletion,
  lastMutatedFiles,
  type VerificationTools,
} from '../session/scheduler/steps/completion-guard.ts'
import { DETECT_TEXT_LOOP_STEP_ID, detectTextLoopStep } from '../session/scheduler/steps/detect-text-loop.ts'
import { recoverTextLoopStep } from '../session/scheduler/steps/recover-text-loop.ts'
import { createSubagentTool, resolveSubagentRoles, type EventBody } from './tools/subagent.ts'
import { createWorkflowTool, resolveWorkflowMaxConcurrency, 续跑结果自日志, WORKFLOW_MAX_CONCURRENCY_ENV } from './tools/workflow.ts'
import { runRegisteredWorkflow } from './workflow/direct-run.ts'
import { projectWorkflowsFile, sessionsDirOf } from '../session/project-paths.ts'
import { subagentStopTool } from './tools/agent-query.ts'
import { createTaskListTool, createTaskSources, createTaskWaitTool } from './tools/task-list.ts'
import { maybeRegisterRepl } from './repl-register.ts'
import { createSendMessageTool } from './tools/agent-message.ts'
import { computeSubagentIdentity } from './subagent-identity.ts'
import { createTodoWriteTool } from './tools/todo.ts'
import { createEnterPlanModeTool, createExitPlanModeTool } from './tools/plan.ts'
import { createGoalTool } from './tools/goal.ts'
import { createWorkingDirectoryTool } from './tools/working-directory.ts'
import { createAskUserQuestionTool, type AskQuestion } from './tools/ask-user-question.ts'
import { 装配技能面 } from './tools/skill.ts'
import type { SkillRegistry } from '../skill/registry.ts'
import { ToolRegistry } from './tool-registry.ts'
import { MAX_AUTO_MEMORY_TURN_FACTS, type RecalledFact } from './context-block.ts'
import { buildAutoRecall, type AutoRecallInput } from './auto-recall-input.ts'
import type { LlmClient } from '../llm/client.ts'
import type { Context } from '@daluo/cordis'
import type { Tool } from './tool.ts'
import { BACKGROUND_CHILD_PROMPT, SUBAGENT_CHILD_PROMPT } from './system-prompt.ts'
import { createTurnHeartbeat, type TurnHeartbeatConfig } from './turn-heartbeat.ts'
import { assertTimeoutLadder, DEFAULT_GRACE_MS } from './timeout-ladder.ts'
import { RepeatCallTracker, describeRepeatStop, type RepeatStop } from './repeat-reminder.ts'
import { countRepoFiles, shouldAutoPlan } from './auto-plan.ts'
import { formatGitStatus, readGitFacts } from '../git/facts.ts'
import { BASH, DECLARE_UNVERIFIABLE, EDIT, EXIT_PLAN_MODE, MULTIEDIT, VERIFY_WORK, WRITE_FILE } from './tools/names.ts'
import { buildVerifierPrompt, createVerifyWorkTool } from './tools/verify.ts'
import { createDeclareUnverifiableTool } from './tools/declare-unverifiable.ts'
import { SUBAGENTS_DIR } from './async-agent.ts'
import { 启动会话钩子接线 } from '../hooks/session-hooks.ts'

/** 单次 run 内消费的 queued 回合上限（spec/input-queue.md 决策 2）：没有它，一个持续入队的宿主能让 run 永不返回。 */
export const MAX_QUEUED_TURNS_PER_RUN = 16

/**
 * 流式增量：**模型这次吐出来的一段东西**——正文，或思维链（deepseek 系 `reasoning_content`）。
 *
 * 一个通道、kind 在载荷里：两条并行回调（text / reasoning）迟早漂移，而传输层本来就是这么分的
 * （`LlmClient.completeStream` 的 `onDelta({kind, text})`）。**不叫 AssistantDelta**：那是日志里
 * `assistant/delta` **事件**的名字（投影忽略、仅渲染消费），两个东西同名只会让人读错。
 */
export interface ModelDelta {
  readonly kind: 'text' | 'reasoning'
  readonly text: string
}

/**
 * 工具事件的**归属**（刀73）：同一批 `onToolCall` 里混着主代理 / 子代理 / 验证者 / 成员 / 工作流节点。
 * `id` 是子会话 id；`label` 是给人看的一小段（UI 只印它）；`parentCallId` = 哪一次调用派的它
 * （壳据此把活动行挂回父卡、父调用收尾时撤掉，见 TUI 活动面板）。
 */
export interface ToolEventAgent {
  kind: 'subagent' | 'workflow-node' | 'teammate' | 'verify'
  id: string
  label?: string
  parentCallId?: string
}


export interface RunInput {
  prompt: string
  /** 用户随这句附上的图（刀72）：**只记引用**（字节已由调用方落盘）；进 `message/user`，投影侧按视觉能力定发不发。 */
  images?: UserImage[]
  sessionId: string
  logFile: string
  llm: LlmClient
  decision: Context
  /** 注册工具集（tool 循环用；缺省纯文本对话）。 */
  tools?: readonly Tool[]
  /**
   * 长会话上下文预算（spec/compaction.md 演进）：request step 发送前按 token 估算触发压缩，
   * 不再按消息条数。contextWindowTokens/reserve/buffer + keepMessages（保留窗口）+ enableLlmSummary。
   */
  compact?: ContextBudget & { keepMessages?: number; enableLlmSummary?: boolean }
  /** 按模型解出压缩预算（`G5-57`）——子运行换模型时窗口要跟着换；缺省不传 = 原样继承父的。见 `childCompactBudget`。 */
  compactForModel?: (model: string) => ContextBudget & { keepMessages: number }
  /** 确认「上一回合结果未知的调用可以继续」（`P0-2`，`--resolve-unknown`）：缺省拒绝推进；没意图的悬空调用不受影响。 */
  resolveUnknownOutcome?: boolean
  /**
   * 启动即进入计划模式（spec/plan-mode.md 演进节「`--plan` 显式入口」）：由**入口**（用户）
   * 在 run 启动时 append `plan/mode{active:true}`——把「进计划模式」从模型的自觉变成用户的显式选择
   * （实测自主进入率不稳：四轮 3/3、1/3、4/4、1/3；上游六家也都是用户显式切换）。
   * 进日志（跨轮/重放一致），policy 只读护栏 / plan-guard / kick / 收尾全部照常生效。
   */
  startInPlanMode?: boolean
  /**
   * 计划模式档位（spec/plan-mode.md 演进节「auto 档」）：
   * - `'off'`：不自动进（模型仍可自己调 enter_plan_mode）
   * - `'auto'`（缺省）：命中确定性判据（改动意图 + 工作区非琐碎）则启动即进
   * - `'always'`：无条件进（`--plan`）
   * 与 `startInPlanMode` 并存：后者是「直接置位」的低层接缝，本档位是产品判据。
   */
  planMode?: 'off' | 'auto' | 'always'
  /**
   * 「本次只要计划」（`--plan`）：`exit_plan_mode` **结束整个 run**（reply = 计划）。
   * 非 planOnly（含 auto 进入）→ 只结束**计划阶段**，回合继续 ⇒ 模型带着计划进入实现
   * （对齐 claudecode `ExitPlanMode` 批准后 *You can now start coding.* 的形态）。
   */
  planOnly?: boolean
  /**
   * 运行预算（spec/budget.md）：轮次/token/时长上限，超限**优雅停**并把原因写进返回文本。
   *
   * **缺省 = `DEFAULT_SESSION_BUDGET`（R13，2026-09-19 翻面）**：此前缺省是"不设预算 = 无界"，
   * 而"忘了配"的代价是无界烧钱（只剩下 Scheduler 那条 5000 步护栏——**那是护栏不是预算**）。
   * 翻成默认有预算之后，嵌入方忘配时最坏是 200 轮，不再是无界。
   *
   * **要无界就显式写 `'none'`**：把"无界"从一个省略即可得到的默认，变成一个必须写出来的决定。
   * 三个取值：`'default'`（= `DEFAULT_SESSION_BUDGET`）/ 具体预算对象 / `'none'`。
   */
  budget?: RunBudget | 'default' | 'none'
  /**
   * 定价表（`spec/pricing.md`，`G7-31`）：成本预算的计价依据（request step 按它逐轮累计）。
   * `budget.maxCost` 设了却没有当前模型的定价 ⇒ **装配期 fail loud**（否则成本恒 0、上限永不触发）。
   */
  pricing?: import('../session/pricing.ts').PricingTable
  /**
   * 团队配置覆盖（spec/agent-team.md 约束表）：装配方调成员配额/成员预算等
   * （如 `{ memberBudget: { maxTurns: 50 } }`）。缺省用 TEAM_DEFAULTS。
   */
  /**
   * 装配 subagent 工具（spec/a3-subagent.md）：主代理可派子代理（独立 session）。默认 false——
   * 子代理 run（subagent 工具内部发起）不设此位 → 子代理无 subagent 工具 → 天然单层防递归。
   */
  enableSubagent?: boolean
  /**
   * **具名角色**（R9；spec/subagent-roles.md）：主代理**只能按名选**角色，角色的 persona / 工具白名单 /
   * model 由装配方固定，模型改不了。缺省不声明 ⇒ 现状逐字不变（`tools` 子集那条老路仍在）。
   *
   * 白名单里的名字必须在 `tools`（装配目录）里真的存在，否则**装配期抛**（不静默少给一个工具）。
   */
  subagentRoles?: readonly import('./tools/subagent.ts').SubagentRole[]
  /**
   * **全量工具白名单**（`spec/agent-profiles.md`）：给了名单 ⇒ 模型面、派发面、完成门都只看名单里的。
   * 与 `tools`（装配目录）的分工：`tools` 决定「注册什么」，这里决定「**已注册的也挡掉**」——
   * 工厂工具（subagent / workflow / goal …）由 runner 内部按开关注册，装配方在 `tools` 里收窄不到。
   * 缺省 `undefined` = 不过滤（改动前行为逐字不变）。
   */
  toolAllowlist?: readonly string[]
  /**
   * 装配 workflow 工具（spec/workflow.md）：声明式 DAG 编排。默认 false——
   * 子代理 run（workflow 内部 node 发起）不设此位 → 子代理无 workflow 工具 → 单层防递归（同 subagent 防线）。
   */
  enableWorkflow?: boolean
  /**
   * workflow 编排并发上限（S5）：programmatic 覆盖；缺省读 `DALUO_WORKFLOW_MAX_CONCURRENCY`，
   * 再缺省内核 8。只限「同时在跑的 workflow 子代理 run」，不含 node 内工具并发，也不占后台子代理 20 槽。
   */
  workflowMaxConcurrency?: number
  /**
   * 断点续跑（S13）：读本会话日志里**最后一条** `workflow/end`，把 completed 的 node 结果喂给
   * `runWorkflow.resumeFrom`（已完成的不重跑，产出仍喂下游）。缺省 false。
   */
  resumeWorkflow?: boolean
  /**
   * **直跑一条注册流程**（`daluo run --workflow <name>`；`spec/workflow.md` 演进「流程注册表」的 CLI 入口）：
   * 装配好 workflow 工具后**直接执行**它，不进 scheduler——没有模型回合、没有 `message/user`（日志里是
   * 编排轨迹本身，与模型自己调工具逐字同形）。为什么要这条接缝：否则「跑一套固定编排」每轮都要模型
   * 读注册表→选名字→调工具，白烧主控 token 且不保证照做。要求 `enableWorkflow=true`（否则装配期抛）。
   */
  runWorkflow?: string
  /**
   * 权限确认通道（spec/c1-permission-ask.md）：ask 命中 → 问用户 allow/deny。
   * 缺省不传 = fail-safe deny（ask 命中动作在无交互环境直接拒，不悄悄放行）。chat 装配 readline 确认。
   */
  askUser?: (question: string) => Promise<boolean>
  /**
   * 结构化权限确认通道（`spec/permission-response.md`）：**优先于** `askUser`——
   * 它带**由请求方给出的选项**（`allow-once` / `allow-session` / `modify` / `deny`）与
   * **改后批准**（应答带改写后的输入，且那条输入必须重过 policy）。
   * 缺省不传且 `askUser` 也不传 = fail-safe deny 照旧（既有行为逐字不变）。
   */
  askPermission?: (
    request: import('../session/ask-channel.ts').PermissionRequest,
  ) => Promise<import('../session/ask-channel.ts').PermissionAnswer>
  /**
   * **本会话的授予读门**（`spec/permission-response.md` 决策 3）：`allow-session` 选中过的工具免这道确认。
   * 与 `askPermission` 同一份会话级事实的两面（写门在通道、读门在 dispatch）——
   * 装配方通常把 `askChannel.grants` 的形状递进来，两处指向同一个账本。
   */
  sessionGrants?: { has(toolName: string): boolean }
  /**
   * 本次 run 的**来源**（`spec/permission-provenance.md`）：子运行（子代理 / workflow node / 团队成员）
   * 由 `runSubagent` / peer 装配时填入 ⇒ 它发起的权限请求带上「谁在问、哪次调用派的」。
   * 主 run 不传 ⇒ 请求不带来源（不替请求方发明）；传进来的字段**逐字**转发到 StepContext。
   */
  permissionOrigin?: import('../session/event/schema.ts').AskOrigin
  /**
   * 问答通道（spec/ask-user-question.md）：LLM 主动向用户提问。与权限 confirm 分离——
   * 无通道则 ask_user_question 工具**不注册**（模型不可见），不做 fail-safe 分支。
   * chat 装配 readline；tui/run/server 缺省不提供。
   */
  askQuestion?: AskQuestion
  /**
   * 工具结果溢出产物根（spec/result-budget.md）：超大结果落盘目录，须在 agent 可读处
   * （policy cwd 内——CLI 设 cwd/.daluo/tool-results）。缺省无根 = 预算内联省略 fallback（测试/未配）。
   */
  toolResultsDir?: string
  /**
   * **请求不变式检查**（spec/llm-transport.md 演进3；对齐 dsh `agent-loop/src/invariant.ts`）：
   * 每次请求**从会话日志独立重建**一遍再与真发出去的比对，让活跃内存态不能给自己背书。
   *
   * **缺省关**（宿主显式开：CLI/HTTP 走 `DALUO_INVARIANTS=1`）——一次检查 = 一次全量 JSONL IO
   * （`EventLog.restore` 全量重放）/ 每请求，属 dev/测试用的诊断开关，不该是产品缺省。
   * **子运行（子代理/验证者/团队成员）按同一份继承**（与 toolResultsDir 同款）：它们各自的会话日志
   * 同样可以被独立重建，覆盖口径一致才不会「主会话查得出、子会话查不出」。
   */
  invariants?: boolean
  /** 显式缓存断点（`G1-03`）：**缺省关**，只对要断点的路线（Anthropic 系）有收益；宿主走 `DALUO_LLM_CACHE_BREAKPOINTS=1`。 */
  cacheBreakpoints?: boolean
  /**
   * 工作区自带的规范文件（`AGENTS.md` / `CLAUDE.md` / 用户级 `~/.claude/CLAUDE.md`；
   * 见 `project-docs.ts` 与 spec/system-prompt.md 决策 6）。**会话级不变 ⇒ 进静态 system**；
   * 装配方（CLI / server）在会话建立时读一次传进来——core 不自己做环境 IO。
   * **子运行（子代理/成员/验证者）按同一份继承**（与 toolResultsDir 同款）：上游只对只读型子代理
   * 丢掉它省 token，我们的子代理是通用型（会改代码），一律带上。
   */
  projectDocs?: ProjectDocs
  /**
   * `DALUO_PROJECT_DOCS=off` 的**生效值**（装配方按它自己那份 env 算，`projectDocsDisabled` 是唯一判定）。
   * 不传 = 未声明 ⇒ request-step 落回 `process.env`（旧行为，零回归）。
   */
  projectDocsDisabled?: boolean
  /**
   * 项目规范的排除模式（`spec/project-docs.md` 决策 5）：装配方从设置算好传进来，
   * 条件规则按它过滤候选——core 不读设置文件。
   */
  projectDocsExcludes?: readonly string[]
  /** 本次会话附加系统指令（per-run，如角色/约束；经 system-prompt 组装 task 段）。 */
  extraSystem?: string
  /**
   * **人格核心**（人格 Agent，spec/system-prompt.md 人格节）：给一份完整身份文本 ⇒ system 首段
   * 用它替换缺省的 `CORE_SYSTEM`（「你是编程 agent」）；缺省不传 ⇒ 既有身份逐字不变。
   * 与 `extraSystem` 分工：这个进**静态 system**（身份），后者进 user turn 前（会话级约束，
   * 不进 system——静态前缀须字节稳定，见 `assembleSystemPrompt` 注）。
   * **子运行按同一份继承**（与 projectDocs 同款）：人格 agent 派的子代理/成员仍是同一个人格。
   */
  coreSystem?: string
  /**
   * **人格标识**（人格记忆隔离）：`--persona <file>` 的 basename（去 `.md`），如 `xiaoluo`。
   * 与 `coreSystem` 分工：那个是身份**文本**（进 system 首段），这个是记忆**归属键**（写进
   * memory.jsonl 的 `persona` 字段、召回时按它过滤）。缺省不传 ⇒ 缺省编程 agent：只读写公共记忆。
   * **子运行按同一份继承**：人格 agent 派的子代理/成员是同一个人格，记忆口径必须一致。
   */
  personaId?: string
  /**
   * 显式完成契约（spec/a2-plan-goal.md A2b）：会话有**活跃目标**（`state.goal.status === 'active'`）
   * 时，「LLM 不再调工具」不再等于完成——request 文本出口改走 `completion-guard`，由它回归
   * request 要求模型显式 `goal update status=completed`（或 `blocked`）后才结束；提醒有上限，
   * 超限如实补 `stopReason`（不谎报完成）。无目标 / 计划模式不受影响。
   * **缺省开启**；嵌入方若要自管完成语义可传 `false`。
   */
  requireGoalCompletion?: boolean
  /**
   * 验证核验（A2b 第二条契约，**缺省开启**）：本轮**改过非文档文件**时，文本出口前必须有
   * 一次**成功通过**的验证命令（`bash` 且命令匹配验证模式，见 `DEFAULT_VERIFY_PATTERNS`），
   * 否则不算完成（有界提醒 → 超限 `stopReason: 'verification-missing'`）。
   * 纯文档改动、显式 `goal status=blocked`、只读轮次不受影响。传 `false` 关闭。
   * **A2b-4**：交付文本自述「未验证/未实测」而本轮一次成功通过的验证都没跑 → 同样未确认完成
   * （自述未验证不是免责：要么去跑一次，要么写明不可验证的具体原因）。
   */
  requireVerifiedCompletion?: boolean
  /** 验证命令模式覆盖（缺省 `DEFAULT_VERIFY_PATTERNS`）——项目自有验证命令（如 `make verify`）在此追加。 */
  verifyPatterns?: readonly RegExp[]
  /** **小改动豁免阈值**（2026-11-27，行）：单文件 + 改动 ≤ 本值 + 跑过成功验证 ⇒ 不另起验证者。`0` 关（`DALUO_VERIFY_SMALL_EDIT_LINES`）。 */
  smallEditLines?: number
  /** **独立验证**（A2b-5 / 审计 B6，缺省开）：改过非文档文件时还要 `verify_work` 的 `verified`（独立会话、只读+shell、任务是证伪）。代价：每轮多一次子代理运行；`false` 只保留模式匹配级核验（A2b-2）。 */
  requireIndependentVerification?: boolean
  /**
   * 验证者预算（spec/a2-plan-goal.md A2b-6，缺省 `DEFAULT_VERIFY_BUDGET` = 60 轮 / 10 分钟）。
   *
   * 与子代理预算分开，因为验证者**阻塞父级**——它的上限就是父级要等的墙钟。被截断的验证
   * 不算通过（工具侧降级 inconclusive），所以要放宽必须显式给（产品侧读 `DALUO_VERIFY_MAX_TURNS` /
   * `DALUO_VERIFY_MAX_MINUTES`）。
   */
  verifyBudget?: RunBudget
  /** 环境/工作区快照（动态 context 注入）：date 锚定 + cwd + gitStatus。 */
  env?: { date?: string; cwd?: string; gitStatus?: string }
  /** 自动相关记忆（动态 context kind=memory）：注入面见 `auto-recall-input.ts`（搬出去是预算棘轮所致）。 */
  autoRecall?: AutoRecallInput
  /** 自适应 token 估算器（usage 自校准，压缩阈值用；chat 传共享单例跨 run 累积，缺省每 run 新建）。 */
  tokenEstimator?: import('../session/token-estimator.ts').TokenEstimator
  /**
   * 流式请求（B2）：request 用 completeStream，增量（正文与**思维链**）经 onModelDelta 实时外发渲染。
   *
   * 思维链走这条通道**同时也落成日志里的 `reasoning` 分片**（2026-09-16 决策改判，
   * `spec/llm-transport.md` 演进3：provider 在思考模式要求回传 `reasoning_content`，而续跑时
   * 只有日志能把它带回来）。它不混进正文、不参与检索——「看着它在想」与「事后能翻」都成立。
   */
  stream?: boolean
  /** assistant 增量回调（流式渲染；配合 stream）。正文与思维链**同一条通道**，kind 在载荷里。 */
  onModelDelta?: (delta: ModelDelta) => void
  /**
   * 工具执行进度回调（spec/agent-complete.md G2）：工具真正执行前/后外发，
   * 供 CLI/TUI 显示「正在做什么」（此前一次 tool 循环屏幕静止数十秒）。
   *
   * `agent`（刀73）：这条事件是**谁**跑的。`undefined` = 主代理自己；有值 = 子执行体
   * （子代理 / 验证者 / 团队成员）。此前子执行体的事件原样混进这条流，屏上看起来
   * 「主代理莫名其妙调了一堆工具」——归属是**订阅方唯一能分清「谁在动」的信息**，必须随事件走。
   */
  onToolCall?: (event: { toolCallId: string; toolName: string; summary: string; agent?: ToolEventAgent }) => void
  /** 工具执行结束回调（G2）：含成败——失败也外发（不静默）。`preview` = 结果正文预览（刀13）。 */
  onToolResult?: (event: { toolCallId: string; toolName: string; ok: boolean; summary: string; preview: string; data?: unknown; agent?: ToolEventAgent }) => void
  /**
   * **运行阶段**（`D-24` 第十五刀）：主循环结束后、`turn` 边界段（自动记忆提取 / 上下文上报）开始前
   * 回调一次 `'post'`。主循环期间的 `model` / `tools` 由调用方的工具回调与流式增量自然区分，
   * 不需要 runner 重复报。删掉它，界面就只能靠“最后一条助手消息是否有正文”去猜收尾窗口
   * （启发式在“正文已出、仍在提取记忆”的 10–20 秒里会误报成思考中）。
   */
  onPhase?: (phase: 'post') => void
  /**
   * **时长预算预警**（`spec/budget-duration-observability.md`，2026-12-02）：已用时长到预算的 80%（回合边界检查、一次 run 只报一次）
   * 时回调——serve 把它广播成 `/live` 的一帧，CLI 在 stderr 打一行。不给 = 静默（行为与改动前一致）。
   */
  onBudgetWarning?: (warning: BudgetTimeWarning) => void
  /**
   * **内部**：整次 `run()` 的预警去重（queued 输入会递归 `runInner`，每个回合新建守卫 ⇒ 只在本函数内去重会报多次）。
   * 由 `run()` 注入、递归时随 `...input` 共享同一对象；外部不要传。
   * @internal
   */
  __budgetWarningOnce?: { warned: boolean }
  /** 每轮实测 usage（子运行经 `runSubagent` 接上、再由 `onAgentUsage` 带归属回传；主 run 不传）。 */
  onUsage?: (u: { promptTokens: number; completionTokens: number; cachedTokens?: number }) => void
  /** 子执行体的 usage（带归属）；`静默` 的后台子运行不发（它不属于当前屏上的活动面板）。 */
  onAgentUsage?: (e: { agent: ToolEventAgent; promptTokens: number; completionTokens: number; cachedTokens?: number }) => void
  /**
   * 会话日志恢复时发生 torn tail 截断（G3）：末行写一半被容忍时告知——
   * 不静默丢数据，调用方可提示用户「日志尾部有 X 行被跳过」。
   */
  onTruncated?: (info: TornTailInfo) => void
  /**
   * 会话日志恢复时**跳过了「比代码新」的条目**（P0-6 的 `ignorable` 信封）时告知——
   * 它与 `onTruncated` 是同一条纪律的两个面（`spec/session-lifecycle.md` 演进：*「跳过必须报告，
   * 不许静默」*；`onIgnored` 是那条事件被丢弃时**唯一**的通知通道）。不给 = 静默丢一条链，
   * 正是 `G3-19` 续跑一致性自检要堵的洞（本仓禁止静默丢）。
   */
  onIgnored?: (info: IgnoredEventInfo) => void
  /**
   * 本次 run 开头**闭合了上一回合的撕裂调用**时告知（`G3-16`）——只在**真闭合过**时回调（幂等 no-op 不吵）。
   * 与 `onTruncated`/`onIgnored` 同一条「不静默」的纪律：上一轮没跑完的调用，用户有权当场看见并选择
   * 重跑 / 改参数 / 忽略（此前只有模型看得见）。
   */
  onInterruptedTurn?: (info: CloseInterruptedTurnResult) => void
  /**
   * 技能注册表（spec/skill.md）：装配方注册 provider 后传入，runner 用其列出候选并装配 skill 工具。
   * 缺省不装配 skill 工具（无注册表 = 模型看不到，免空转）。来源对 runner 透明（分层）。
   */
  skills?: SkillRegistry
  /**
   * **本次 run 可见的技能名**（`spec/agent-profiles.md` 的档 `skills`）：给了就只留这几个
   * （`[]` ⇒ 一个不留 ⇒ skill 工具不注册、listing 不注入）。缺省 = 全量（逐字同改动前）。
   *
   * 校验（「点名了发现不到的技能」抛）在**装配方**做（`narrowSkills`，chat-routes 拿它换 400）：
   * 这里是 run 内，抛出去 SSE 头可能已经发出了，用户只会看到一条 failed run。所以这里的职责是
   * **过滤**——三个出口（listing / 工具 description / 加载面）都从过滤后的这一份派生。
   */
  skillAllowlist?: readonly string[]
  /**
   * **本次 run 的技能运行时**（`spec/builtin-skills.md` §3/§4）：`allowed-tools` 的授权集合与
   * 插值执行器。缺省 = 不声明规则、正文不插值（逐字同接入前）。宿主负责 run 结束时 `grants.clear()`。
   */
  skillRuntime?: import('../skill/runtime.ts').SkillRuntime
  /** 外部取消信号（子代理 stop 真 abort——spec/async-subagent.md）：request step 的 LLM 调用 abort。 */
  signal?: AbortSignal
  /**
   * 运行中续写消息邮箱（spec/async-subagent.md + spec/input-queue.md 决策 2）：
   * request step 每轮 request 前取一条，append 为 user 消息（中途改方向）。
   * **缺省接持久队列**（`inbox/queued` 里 placement=steering 的待发项）——宿主不接也有 mid-turn steer；
   * 显式传入则覆盖（子代理走的是进程内 registry，见 `subagent.ts`）。
   */
  messageInbox?: () => InboxMessage | undefined
  /**
   * 消费队列里的 `queued` 待发项（spec/input-queue.md 决策 2；缺省 true）：
   * 这一轮跑完后把它们逐条当**新一回合**的输入（每条一个新 run——本仓既有约定「用户介入即新 run → 链重置」）。
   * 置 false 可关掉（例如宿主想自己掌控回合边界）。
   */
  consumeQueue?: boolean
  /** 队列投递的**内部**用法：本条 run 的初始 prompt 来自哪个待发项（落盘时带 `inboxId` 回执）。 */
  promptInboxId?: string
  /** 队列消费的**内部**计数（递归时累加，防一条队列把 run 拖成无限）。 */
  queuedTurns?: number
  /**
   * 会话日志就绪回调（**宿主在运行中入队/查看的接缝**）：run 内部建/恢复 EventLog 后立即回调。
   * 为什么要它：`EventLog` 是**单写者**（append 前校验 dev/ino/size，外部改动即拒），
   * 宿主另建实例再 append 会撞上该校验——要 mid-turn steer 就必须拿到**同一个**实例。
   */
  /**
   * 收尾外部 hook 的事件名（2026-11-20，P1-70）：缺省 `Stop`（主 run）；子代理 run 传 `SubagentStop`。
   * 只影响"哪个事件名"——观察型 hook，不改变 run 行为。
   */
  stopHookEvent?: 'SubagentStop'
  onSessionLog?: (log: EventLog) => void
  /**
   * **本次进程新写入**的会话事件的回调（`G9-02` 结构化输出的实时事件流接缝，
   * `spec/cli-structured-output.md` §3）。与 `onSessionLog` 的分工：那个给**实例**（宿主中途入队用），
   * 这个给**事件流**（stdout 的 NDJSON 用）。
   *
   * 口径 = `EventLog.onAppend`：只在**成功落盘之后**触发、**只对本次进程新写入的事件**触发
   * （`--resume` 重放的历史**不**触发——历史本来就在日志文件里）。触发时 `run` 尚未返回 ⇒ 可实时外发。
   */
  onEvent?: (event: SessionEvent) => void
  /** 自动记忆提取（spec/a4-memory.md Phase 4/5）：run 结束后 LLM 提取四类记忆写入 store；llm 缺省复用 input.llm。 */
  /**
   * **turn 边界段的看护**（`spec/turn-heartbeat.md`；`P0-03` 第四件）。
   *
   * 边界段（run 主循环之后的收尾编排：目前是自动记忆提取）是**非协作 await**——
   * 它不 tick 任何东西，卡住时 UI 只显示过期的「still working」。所以这里给它一个
   * **定时器驱动**的心跳：`silentMs` 只提示（不改行为），`hardStallMs` 硬顶**一次**并
   * **中止边界段自己的 await**（runner 用一条与 `input.signal` 合并的 controller，
   * 所以 Ctrl+C 与硬顶都算数）。
   *
   * 缺省**不装**（老行为不变）——要用的装配方显式开。
   */
  turnHeartbeat?: {
    silentMs?: number
    hardStallMs?: number
    /** 阶梯校验的 grace（缺省 `DEFAULT_GRACE_MS`=30s）；判据用小阈值注入，生产别传。 */
    graceMs?: number
    onSilent?: (info: { silentMs: number }) => void
    onHardStall?: (info: { hardStallMs: number }) => void
  }
  /**
   * 自动记忆提取（spec/a4-memory.md Phase 4/5）——**引擎边界段**（2026-11-05 memory 拆出 core，
   * 内核边界收敛第 5 刀后的接缝形状）：内核保「何时」（run 结束、心跳看护、已中断跳过），
   * 「怎么做」（提取 → 精华闸 → 写 `memory/extract` 事件 → 写 store，含授权前置与失败留痕）
   * 由 `@daluo/memory` 的 `autoExtractBoundary` 装配注入。事件 schema 是内核契约
   * （词汇表冻结，`vocabulary-freeze.test.ts`）；引擎闭包**保证不抛**（失败自己留痕）。
   */
  autoExtract?: {
    /**
     * `personaId`（人格记忆隔离，master 线汇入）：引擎按它过滤 existingFacts、给写入签名——
     * 缺省人格（undefined）= 公共记忆口径；来源同 autoRecall 的过滤（RunInput.personaId）。
     */
    run: (ctx: { log: EventLog; llm: LlmClient; signal?: AbortSignal; sessionId: string; personaId?: string }) => Promise<void>
  }
  /**
   * **团队与议会装配**（**注入面**，2026-11-05 第 7 刀拆出 core——引擎在 @daluo/team 能力包）。
   *
   * 与 subagent 的「子 run 不 enable」单层防线不同——peer 必须**保留**团队工具面，故
   * 防递归改由 `teamDepth` 承担（超限时 spawn_teammate 不注册）。
   *
   * 接缝分工（同⑤⑥的形状）：内核管「工具面何时挂、taskSources 怎么回填、同实例怎么复用」；
   * 包管「怎么建 TeamService / runPeer 闭包 / 六工具 + 三议会工具」。peer 的嵌套 run 仍是
   * **本 runner 的 this.run**——包在装配闭包里拿到它（`TeamAssemblyInput.createFor` 的入参），
   * 所以 peer 继承能力面、深度 +1、同 Root 日志这些语义一个字不变。
   *
   * `enableTeam` / `teamConfig` / `teamService` / `onTeamService` 老入参随引擎走了：
   * 载体改传 `teamAssembly`（`createTeamAssembly(...)` 产出，@daluo/team）；peer 场景的
   * 实例复用由 `assembly.service` 表达（同 `teamService` 语义）。`teamDepth` / `teamName`
   * 是 run 级事实（防递归 + caller 身份），留内核。
   */
  teamAssembly?: TeamAssembly
  /** 组队深度（缺省 0=Root/Lead；peer=1）。≥ 上限时 spawn_teammate 不注册（上限值在 @daluo/team）。 */
  teamDepth?: number
  /** 当前成员在团队中的名字（缺省 lead）——作工具调用的 caller（授权判据）。 */
  teamName?: string
}

/**
 * 团队装配注入面（@daluo/team 的 `TeamAssembly` 结构同构——内核只认这份合同，不 import 引擎）。
 * `createFor` 由包实现：拿到 runner 的 this.run（peer 嵌套）与事件注记器后，产出要挂的工具面。
 * `service` 是包侧的可变槽——Root 的 createFor 构造后才有值；peer 复用注入实例（不再构造）。
 * 载体的服务回调（旧 `onTeamService`）不在这份合同上：包的 `createTeamAssembly({ onService })`
 * 在构造处自己回调（对齐旧语义「Root 建服务才回调一次，peer 不回调」）。
 */
export interface TeamAssembly {
  /** 团队服务实例（createFor 构造后可读；`/team` 面板与 taskSources 都从它读）。 */
  service: unknown
  /** 在 run 装配期调用：返回要注册的工具面（六 team 工具 + 三议会工具）。 */
  createFor: (ctx: TeamAssemblyContext) => Tool[]
}

/** createFor 的入参——内核递给引擎的 run 级事实。 */
export interface TeamAssemblyContext {
  /** 本 run 的会话日志（TeamService 的真相源 + 议会裁决的读取点）。 */
  log: EventLog
  /** peer 的嵌套执行器（this.run 的薄包装——引擎按需下传深度/继承面）。 */
  runPeer: (input: {
    name: string; prompt: string; logFile: string; model?: string; signal?: AbortSignal
    depth: number; kind: 'temp' | 'seat'; parentToolCallId?: string
  }) => Promise<string>
  /** 串行事件注记器（团队事件走同一条链，防并行 tool-call 撞 seq）。 */
  appendEvent: (event: unknown) => Promise<void>
  /** 从磁盘重读 peer 会话验证初始 prompt 落盘（不信任内存态；缺 kind 按临时成员路径读）。 */
  verifyPromptPersisted: (name: string, prompt: string, kind?: 'temp' | 'seat') => Promise<boolean>
  /** caller 身份（授权判据）与当前深度。 */
  caller: string
  depth: number
  /** 席位/临时成员会话路径解析（路径约定在内核 team-paths；项目根是 run 级事实）。 */
  seatLogFile: (authority: string) => string
  tempLogFile: (name: string) => string
}

// 对外产物与结束原因搬到了 `run-output.ts`（纯声明，刀50 顺手把 runner 从预算 ceiling 上挪下来）： 这里继续 re-export，既有 `import { RunOutput } from './runner.ts'` 与 `index.ts` 的导出面一个字不变。
export type { RunOutput, RunStopReason }

/** `concludesTurn` 工具 → 结束原因的**单一映射表**（新增此类工具时只改这一处）。 */
const TURN_CONCLUSION_STOP_REASONS: Record<string, RunStopReason | undefined> = {
  [EXIT_PLAN_MODE]: 'plan-submitted',
}

/**
 * 串行 annotator（**主会话的单一写入串行器**）：向主会话 append 一个事件
 * （subagent/workflow 的 start·report、todo/goal 等元数据、team/* 均走此处）。
 *
 * 为什么必须**只有一条链**：Root 日志有多个写入方（runner 的 request/dispatch、各种工具）。
 * 并发时各写入方若各自读 `snapshot().length` 算 seq，会算出同一个 seq → 撞 `EventLog`
 * 的 seq 单调校验。
 *
 * 真实事故（2026-09-11 组队审查）：TeamService 曾**自建一条链**，与这里并发——
 * 并发 spawn 时 `seq=13` 被写两次（`goal/set` 与 `team/member` 各算一次），
 * 随后 append 因「lastSeq=14，收到 16」直接崩掉整个 run。故团队事件也走这一条链
 * （对齐 dsh `TeamJournal.transact`：每 rootId 单一串行事务）。
 */
/**
 * 本 run 的 token 账（成本可见性）：从**自己的事件**重算，复用 `session/usage.ts` 的单一来源。
 *
 * 为什么不让 request step 边跑边累加：那样就有第二份口径（与 `daluo usage` 的重算可能对不上）。
 * 收尾时扫一遍事件是 O(n) 纯计算，换来「日志里有什么，这里就报什么」。
 * **一轮都没报 usage → 不写**（不伪造 `{0,0}`，与 `LlmUsageSchema` 的语义一致）。
 */
export function runUsage(log: EventLog, sinceSeq = 0): import('../llm/client.ts').LlmUsage | undefined {
  // 只算本次 run 追加的事件（续跑会话的日志里还有前几轮；对它们求和会报出误导性的累计值）
  const totals = sumUsage(log.snapshot().slice(sinceSeq))
  if (totals.withUsage === 0) return undefined
  return {
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    ...(totals.cachedTokens !== undefined ? { cachedTokens: totals.cachedTokens } : {}),
    ...(totals.reasoningTokens !== undefined ? { reasoningTokens: totals.reasoningTokens } : {}),
  }
}

/**
 * 这一轮**在哪一轮**（= 日志里最后一条用户消息的 seq；一条都没有 ⇒ 0）。
 *
 * 与 `tool-dispatch` 的 `本轮key`、`server/turn-changes.ts` 的 `定位回合` **同一口径**：
 * 轮键就是「发起这一轮的那条 `message/user`」，服务端靠它把起点/终点快照对到同一轮上。
 * 收尾时读日志（不引第二份状态）：运行中被 `messageInbox` 追加的用户消息也算——那确实是新一轮。
 */
function 最近用户seq(log: EventLog): number {
  let 最大 = 0
  for (const event of log.snapshot()) if (event.type === 'message/user' && event.seq > 最大) 最大 = event.seq
  return 最大
}
export class AgentRunner {
  /**
   * run 一轮：logFile 自动 restore-or-create（restore 对不存在文件 = 空会话）。
   * 会话身份 = logFile；传同一路径即续跑（created 仅新会话 append，user 每轮 append，seq 续历史末尾）。
   */
  /**
   * 跑一次会话。**外层拿日志的写者锁**（spec/session-lifecycle.md 演进「跨进程写者」）：
   * 这一轮期间对外宣告「我在写」，好让别的进程（CLI `daluo queue add` / 另一个 `serve`）
   * **写之前就能看见**并如实拒绝——实测过写下去会把这轮的下一笔 append 撞死（既没效果又把 run 弄坏）。
   * 为什么锁在**这一层**而不是更里面：递归续跑（queued 回合）复用同一个锁，不重复宣告。
   */
  async run(input: RunInput): Promise<RunOutput> {
    // 与 CLIserver 的 queue 读改写共用短临界区：claim 本身必须原子，不能让 queue 在
    // 「检查没写者 → 开始 append」的窗口里插进来；拿到写者锁后立刻释放 file-lock，长跑不占它。
    const release = isMemoryLogRef(input.logFile)
      ? claimWriterLockOrThrow(input.logFile)
      : await withFileLock(input.logFile, () => claimWriterLockOrThrow(input.logFile))
    // **整段墙钟**（2026-12-02 对抗审查）：queued 输入会让 runInner 递归、每个回合各建一份预算状态，
    // 于是 RunOutput.elapsedMs 只是「最后一段」。编排器要算外部硬超时余量，需要的是整段——在这里量。
    const 起点 = Date.now()
    try {
      const out = await this.runInner({ ...input, __budgetWarningOnce: { warned: false } })
      return { ...out, runElapsedMs: Math.max(0, Date.now() - 起点) }
    } finally {
      release()
    }
  }

  private async runInner(input: RunInput): Promise<RunOutput> {
    // 崩溃残行（G3）：末行 torn tail 容忍截断，经 input.onTruncated 告知（不静默丢）
    const log = await EventLog.restore(
      input.logFile,
      {
        ...(input.onTruncated ? { onTruncated: input.onTruncated } : {}),
        // 「比代码新」的条目被跳过也告知（G3-19；与 onTruncated 同一条「不静默丢」的纪律）
        ...(input.onIgnored ? { onIgnored: input.onIgnored } : {}),
        // 结构化输出的事件流（G9-02）：挂在这里而不是 onSessionLog——那个在地 3 条 append **之后**才回调， 会漏掉 session/created 与首条 message/user（流与日志就对不上了）。
        ...(input.onEvent ? { onAppend: input.onEvent } : {}),
      },
    ) // 新文件 → 空会话；已存在 → 全量重放续跑
    // sessionId + 空会话的 created：续跑用历史 sessionId（防串 session 校验），新会话用 input.sessionId。 这两件与「TUI 在没说过话时切模型」是**同一条规矩**，故共用 core 的 `ensureSession`（不再各写一份）。
    const sessionId = await ensureSession(log, input.sessionId)

    // **推进闸**（`P0-2`）：有「结果未知」调用时默认不推进（不闭合、不写事件），交给人确认。
    const 拦截 = unknownOutcomeGate(log, input.resolveUnknownOutcome, sessionId)
    if (拦截 !== undefined) return 拦截
    // 撕裂 turn 的**语义级闭合**（P0-5，spec/session-lifecycle.md 演进）：续跑/新回合前把上一回合遗下的
    // 悬空 tool-call 补成「结果未知」并注入中断提示。**幂等**（已平衡 ⇒ 不 append），放这里一次覆盖所有入口。
    const 恢复 = await closeInterruptedTurn(log)
    if (恢复.calls.length > 0) input.onInterruptedTurn?.(恢复) // 只报给调用方；报告文案由调用方选（各面出口不同）
    // `--plan`（spec/plan-mode.md 演进节）：入口显式置位——进日志（重放一致），不是进程内开关。
    // 放在 prompt 之前：本轮从第一轮就是计划模式（只读护栏 + 收敛链全生效）。
    // 计划模式档位（spec/plan-mode.md 演进节「auto 档」）：always 无条件；auto 命中判据才进；
    // off 不进。判据在**循环开始前**定（实测：等「首次写操作」的信号不会出现）。
    const startPlan = input.startInPlanMode
      || input.planMode === 'always'
      || (input.planMode === 'auto' && shouldAutoPlan({
        prompt: input.prompt,
        repoFiles: await countRepoFiles(input.env?.cwd ?? process.cwd()),
      }))
    // **取号 → append 必须原子**（GitHub #118 复审）：appendEventLocked 在 fileLock→logLock 内取号。
    // run 边界按 **user prompt 的 seq 锚定**（runStartSeq = userSeq - 1）：并发 /queue 若插在 prompt 前，
    // 不会因快照/取号之间的窗口被误算进本轮；prompt 本身仍 > 边界（完成契约照旧看得到它）。
    if (startPlan) {
      await appendEventLocked(log, {
        sessionId,
        ts: new Date().toISOString(),
        type: 'plan/mode',
        active: true,
      })
    }
    let runStartSeq: number
    // 每轮 append user（seq 续历史末尾）。**直跑注册流程时跳过**（`runWorkflow`）：那一轮没有模型能读的
    // prompt，日志里是编排轨迹本身——造一条「用户说了句不存在的 prompt」才是假的。
    if (input.runWorkflow === undefined) {
      const userSeq = await appendEventLocked(log, {
        sessionId,
        ts: new Date().toISOString(),
        type: 'message/user',
        content: input.prompt,
        // 图与那句话**同一条事件**：拆开会让「这张图」与「这句话」在日志里对错位
        ...(input.images === undefined || input.images.length === 0 ? {} : { images: input.images }),
        // 本轮 prompt 若来自队列待发项，带回首执（spec/input-queue.md）——投递与内容同一条事件，不可能不一致
        ...(input.promptInboxId !== undefined ? { inboxId: input.promptInboxId } : {}),
      })
      runStartSeq = userSeq - 1
    } else {
      runStartSeq = log.snapshot().length
    }
    // 宿主接缝：此刻 log 已就绪（同一实例），宿主可入队（mid-turn steer）或读取投影
    input.onSessionLog?.(log)

    // scheduler：request → (tool-dispatch → request)* → end（tool 循环=游标回归，受 MAX_STEPS 护栏）
    // 工具注册表（spec/tool-registry.md）：主层 register input.tools + 工厂工具。
    /**
     * 两条显式完成契约的性质不同（上游实读：codex 的 goal 只在"明确要求"时才有、dsh 的续跑只在 goal
     * armed 时才有）：**目标模式**用户显式开启、缺省关；**验证核验**判「改动有没有被证明」、缺省开，
     * 两条解耦（关掉目标模式不该把验证一起关掉）。白名单与这两处联动见 `tool-allowlist.ts`。
     */
    const { 允许集, 可见, goalMode, verifyGate, completionGate } = 工具面闸门(input)

    const registry = new ToolRegistry()
    // 过滤装在注册**之前**：谓词作用于 `list()`/`get()`，随后注册的工厂工具一并受约束
    if (允许集 !== undefined) registry.restrict((t) => 允许集.has(t.name))
    registry.registerMany(input.tools ?? [])
    // 原文回查（P0-5）：缺省当前会话——`log.file` 只有这一层手里有（覆盖 assembly 那份无 currentFile 的同名工具）
    registry.register(createSessionReadTool(sessionsDirOf(input.env?.cwd ?? process.cwd()), { currentFile: () => log.file }))
    // 任务来源（`task_list`/`task_wait` 共用）：bash 始终可用，子代理按开关；成员源在团队分支回填。
    const taskSources = createTaskSources(input.enableSubagent === true, log.state.sessionId)
    // annotator（串行补 sessionId/seq/ts + promise chain 防并行 tool-call 撞 seq）——subagent 与 todo 共用
    const annotator = makeAnnotator(log)
    const 工具组 = 装配工具组({ registry, log, annotate: annotator, raw: process.env.DALUO_TOOL_GROUPS }) // V-07；须早于直跑分支
    // 会话起止外部 hook（`P1-j`）：SessionStart 每会话一次（回执幂等），返回 run 收尾的 end()。
    const 结束会话钩子 = await 启动会话钩子接线({ log, sessionId, cwd: input.env?.cwd ?? process.cwd(), decision: input.decision, ...(annotator !== undefined ? { annotate: annotator } : {}), seed: `run:${log.snapshot().at(-1)?.seq ?? 0}`, ...(input.stopHookEvent === undefined ? {} : { stopEvent: input.stopHookEvent }) })
    // subagent 工具装配（spec/a3-subagent.md）：主代理派子代理——依赖 llm/decision/主 log 只有 run 内齐全。
    // 工厂注入：runSubagent 复用 this.run 跑子会话（单层防递归靠 subagentTools 不含 subagent + 子 run 不 enableSubagent；
    // registry.child()/restrict() 预留批5 异步 subagent 再接线）；annotate 串行落 start/report。
    // 子代理/工作流共享的 runSubagent：跑独立子会话（复用 this.run）。子 run 不 enableSubagent/enableWorkflow → 天然单层防递归。
    // sessionId 可注入（workflow 传规范名 workflowId/nodeId）；缺省 randomUUID 防并行同毫秒撞号。
    const runSubagent = ({ prompt, logFile, tools, sessionId, signal, messageInbox, roleModel, extraSystem, cwd, origin, 静默, onToolCall: 子进度, onToolResult: 子结果, onAwaitingHuman }: { prompt: string; logFile: string; tools?: readonly Tool[]; sessionId?: string; signal?: AbortSignal; messageInbox?: () => InboxMessage | undefined; roleModel?: string; extraSystem?: string; cwd?: string; origin?: Omit<import('../session/event/schema.ts').AskOrigin, 'childSessionId' | 'parentSessionId'>; 静默?: boolean; onToolCall?: (event: { toolCallId: string; toolName: string; summary: string }) => void; onToolResult?: (event: { toolCallId: string; toolName: string; ok: boolean; summary: string; preview: string }) => void; onAwaitingHuman?: (waiting: boolean) => void }) => {
      // 子会话 id 只算**一次**：它同时是子 run 的 sessionId 与来源里的 childSessionId（两处必须同值）
      const 子会话 = sessionId ?? `sub-${randomUUID()}`
      // 归属（刀73）：谁在跑的事件，标签就用来源里那份「谁在问」的事实（角色名优先，其次派活那句话）
      const 归属: ToolEventAgent = {
        kind: origin?.kind ?? 'subagent',
        id: 子会话,
        ...(origin?.agentType !== undefined
          ? { label: origin.agentType }
          : origin?.description !== undefined ? { label: origin.description } : {}),
        ...(origin?.parentToolCallId !== undefined ? { parentCallId: origin.parentToolCallId } : {}),
      }
      const 子compact = childCompactBudget(input.compact, roleModel, input.compactForModel)
      return this.run({
        prompt,
        sessionId: 子会话,
        logFile,
        budget: DEFAULT_SUBAGENT_BUDGET, // 子代理预算（spec/budget.md）：缺省 maxTurns 200（对齐 claudecode）
        // 嵌套运行不适用「完成声明」契约（子的产出是被父消费的返回值）；但**验证核验仍继承**。
        requireGoalCompletion: false,
        // R9：角色声明的 model 在这里换成别的客户端（同议事会席位的先例——同模型自审等于没审）；
        llm: roleModel !== undefined ? input.llm.withModel(roleModel) : input.llm, // 角色没声明 ⇒ 继承主代理
        decision: input.decision,
        tools,
        // 子代理收尾事件：SubagentStop（不是 Stop）；观察型 hook。
        stopHookEvent: 'SubagentStop',
        // R9 persona 在前、G5-09 回报纪律在后（纪律是硬约束，不该被 persona 的措辞盖过去；子代理没有提问工具）
        extraSystem: [extraSystem, SUBAGENT_CHILD_PROMPT, ...(静默 === true ? [BACKGROUND_CHILD_PROMPT] : [])].filter((x): x is string => typeof x === 'string' && x.trim() !== '').join('\n\n'),
        ...(子compact !== undefined ? { compact: 子compact } : {}), // G5-57：换模型 ⇒ 按子模型的窗口重算
        ...(input.toolResultsDir ? { toolResultsDir: input.toolResultsDir } : {}), // 子代理复用主产物根（共享 policy cwd）
        ...(input.cacheBreakpoints ? { cacheBreakpoints: true } : {}),
        ...(input.invariants ? { invariants: true } : {}), // 请求不变式检查继承（同 toolResultsDir）
        ...(input.projectDocs ? { projectDocs: input.projectDocs } : {}), // 子运行继承项目规范（同 toolResultsDir）
        // 规范注入开关随会话继承（控制面全链传递：子运行不许回退到 process.env 再猜一次）
        ...(input.projectDocsDisabled !== undefined ? { projectDocsDisabled: input.projectDocsDisabled } : {}),
        ...(input.projectDocsExcludes !== undefined ? { projectDocsExcludes: input.projectDocsExcludes } : {}),
        // 人格核心继承（同 projectDocs）：人格 agent 派的子代理仍是同一个人格，而不是退回编程 agent。
        ...(input.coreSystem ? { coreSystem: input.coreSystem } : {}),
        // 记忆归属继承（同人格口径）：子代理写的记忆仍归这个人格，而不是公共记忆。
        ...(input.personaId !== undefined ? { personaId: input.personaId } : {}),
        // 进度转发（对齐 peer，`G5-15`）**组合**：子代理自己要看进度（看门狗当「有进展」信号），父级显示也**带着归属**。
        //
        // `静默` = **后台**子代理（刀73）：它可能在父 run 收尾之后还在跑，那时再往父通道推事件，屏上就会在
        // 「回合已结束」之后继续冒工具行，而那些 `toolCallId` 在父会话日志里根本不存在（回放即消失）。
        // 后台的进度该由 `task_list` 查、由后台读数显示，而不是混进主消息流——所以它只喂看门狗，不外发。
        ...(input.onToolCall !== undefined || 子进度 !== undefined
          ? {
            onToolCall: (e: { toolCallId: string; toolName: string; summary: string }) => {
              子进度?.(e)
              if (静默 !== true) input.onToolCall?.({ ...e, agent: 归属 })
            },
          }
          : {}),
        ...(input.onToolResult !== undefined || 子结果 !== undefined
          ? {
            onToolResult: (e: { toolCallId: string; toolName: string; ok: boolean; summary: string; preview: string; data?: unknown }) => {
              子结果?.(e)
              if (静默 !== true) input.onToolResult?.({ ...e, agent: 归属 })
            },
          }
          : {}),
        // token 账（2026-11-25）：前台子执行每轮实测 usage 带归属回传；后台（静默）不发。
        ...(静默 !== true && input.onAgentUsage !== undefined
          ? { onUsage: (u: { promptTokens: number; completionTokens: number; cachedTokens?: number }) => input.onAgentUsage?.({ agent: 归属, ...u }) }
          : {}),
        ...(signal ? { signal } : {}),
        ...(messageInbox ? { messageInbox } : {}),
        // **隔离工作目录**（G5-07）：`isolation: 'worktree'` 时子代理跑在自己的 worktree 里。
        // 只带 `cwd`、**不继承父的 `gitStatus`**（那是父仓的事实，抄过来就是假的）——
        // runner 见到 `env.cwd` 且无 gitStatus 会**按新目录重算**（`readGitFacts`）。
        ...(cwd !== undefined ? { env: { ...(input.env?.date !== undefined ? { date: input.env.date } : {}), cwd } } : {}),
        // ── 权限面：**通道继承** + **来源**（`spec/permission-provenance.md` 决策 1/2）──
        // 通道继承：子代理是**同一条会话里的执行体**，它命中的 `ask` 规则本来就是给「这条命令要不要人批」
        // 用的；不继承 = 把「需要人批」静默改判成「拒」（实测：此前 `askPermission` 调用 **0 次**，
        // 子日志只有一句 fail-safe deny）。与团队成员那一支同一口径（下方 peer 装配的继承段）。
        // **后台（`静默`）不继承**（2026-11-25）：回合可能已结束，弹框没人看，也与「后台不冒事件」矛盾；
        // 对齐 claudecode `canShowPermissionPrompts=!isAsync` 与 codex `AskForApproval::Never`。
        /**
         * **等人期间抑制停顿看门狗**（`2026-12-04` 外部审计 `agent-loop.md`）：前台子代理继承下面这两条
         * 通道，而用户对着确认条思考时既没有 tool_call 也没有 tool_result ⇒ 外层看门狗会把这当成
         * 「没有实质进展」并中止子代理（8 分钟就够连判 3 次）。`onAwaitingHuman` 是**我们自己发起的
         * 询问**的进出通知——这是唯一能观测的「在等人」信号，不靠猜。
         */
        ...(静默 !== true && input.askUser
          ? {
            askUser:
              onAwaitingHuman === undefined
                ? input.askUser
                : async (q: string): Promise<boolean> => {
                  onAwaitingHuman(true)
                  try {
                    return await input.askUser!(q)
                  } finally {
                    onAwaitingHuman(false)
                  }
                },
          }
          : {}),
        ...(静默 !== true && input.askPermission
          ? {
            askPermission:
              onAwaitingHuman === undefined
                ? input.askPermission
                : async (req: Parameters<NonNullable<RunInput['askPermission']>>[0]) => {
                  onAwaitingHuman(true)
                  try {
                    return await input.askPermission!(req)
                  } finally {
                    onAwaitingHuman(false)
                  }
                },
          }
          : {}),
        ...(静默 !== true && input.sessionGrants ? { sessionGrants: input.sessionGrants } : {}),
        // 来源：`origin` 里的 agentId/agentType/description/parentToolCallId 由**派它的那个工具**给出，
        // 而「子是谁 / 父是谁」只有这一层知道 ⇒ 在这里补全（不在工具里猜父会话 id）。
        ...(origin !== undefined
          ? { permissionOrigin: { ...origin, childSessionId: 子会话, parentSessionId: input.sessionId } }
          : {}),
      })
    }
    if (input.enableSubagent) {
      // R9：角色白名单在这里解析成**真的工具集**（`registry.child()` + `restrict()`，跨链相交见
      // spec/subagent-roles.md 决策 4）；名字不在装配目录里 ⇒ 此刻抛（fail loud，不静默少给）。
      // 目录取 `input.tools` 而不是整张 `registry`：注册表里有 subagent/workflow 这些工厂工具，
      // 下发它们会破掉单层防递归（决策 5）。
      const roles = input.subagentRoles !== undefined ? resolveSubagentRoles({ roles: input.subagentRoles, registry, catalog: input.tools ?? [] }) : undefined
      registry.register(createSubagentTool({
        annotate: annotator,
        subagentTools: input.tools,
        runSubagent,
        // 隔离工作树要有个「工作区根」才能建（G5-07）：就是本 run 的 cwd
        ...(input.env?.cwd !== undefined ? { cwd: input.env.cwd } : {}),
        ...(roles !== undefined ? { roles } : {}),
      }))
      // 异步子代理配套（spec/async-subagent.md）：query/stop/send 与 subagent 同装配（producer 存在才注册，防死工具）。
      registry.register(subagentStopTool)
      // 续跑前的身份校验（P1-c）：与 spawn 时同一份输入（cwd + 工具面）算摘要 ⇒ 正常续跑一致、换身份则拒
      registry.register(createSendMessageTool(runSubagent, { identity: () => computeSubagentIdentity({ ...(input.env?.cwd !== undefined ? { cwd: input.env.cwd } : {}), toolNames: (input.tools ?? []).map((t2) => t2.name) }) }))
      // 独立验证子代理（spec/a2-plan-goal.md A2b-5 / 能力差距审计 B6）：把「验证」从
      // 命令模式匹配升级成**独立会话里的对抗性复检**。工具面收窄是硬要求——
      // 验证者只拿只读工具 + shell（能读、能跑测试，**不能改产物**），否则「修好再报 verified」就是掩盖问题。
      const verifierTools = (input.tools ?? []).filter((t) => t.readOnly || t.shell === true)
      registry.register(createVerifyWorkTool({
        // 与 subagent/workflow 共用**同一个** annotator（seq 串行链只有一条，见 makeAnnotator 注释）
        annotate: annotator,
        // 验证主体（A2b-6 决策 3）：显式 artifacts ∪ 「会话中最后改动的非文档文件」。判据函数与完成门
        // **同源**（lastMutatedFiles 是那份判据的单一来源），但**窗口不同**：这里用会话全量
        // （log.snapshot()，偏大，**保守方向**——宁可多验不漏验）；完成门只看本轮（过滤 seq > runStartSeq）。
        // 再对内容取指纹；指纹拿不到 → 只去重不复用。
        subjectOf: (artifacts) => {
          const toolsForSubject: VerificationTools = { mutationTools: [WRITE_FILE, EDIT, MULTIEDIT], bashTool: BASH }
          const mutated = lastMutatedFiles(log.snapshot(), toolsForSubject)
          const files = [...new Set([...artifacts, ...mutated])]
          // 逐个读盘 + 哈希（同步）——文件多/大时是真会卡住的，包进慢操作探针（G8-31）
          const hashed = measureSync('hashMutatedFiles', () => {
            const out: string[] = []
            for (const file of files) {
              try {
                out.push(`${file}:${fileHash(readFileSync(file, 'utf8'))}`)
              } catch {
                // 文件不存在/不可读 → 跳过（不拿「空哈希」冒充指纹）
              }
            }
            return out
          })
          if (hashed.length === 0) return Promise.resolve({ artifacts: files })
          return Promise.resolve({ artifacts: files, hash: fileHash(hashed.sort().join('\n')) })
        },
        runVerifier: async ({ claim, artifacts, verifierId }) => {
          // 身份由工具生成并传下来（不是这里现造）：start 与 verdict 两个事件才对得上同一次运行。
          const id = verifierId
          mkdirSync(SUBAGENTS_DIR, { recursive: true })
          const logFile = join(SUBAGENTS_DIR, `${id}.jsonl`)
          // 验证者预算（spec/a2-plan-goal.md A2b-6）：它与子代理不同——**阻塞父级**，所以上限直接等于
          // 父级墙钟。缺省比子代理紧（60 轮 / 10 分钟），装配方与 env 旋钮可放宽。
          const budget = input.verifyBudget ?? DEFAULT_VERIFY_BUDGET
          const result = await this.run({
            prompt: buildVerifierPrompt({ claim, ...(artifacts ? { artifacts } : {}), budget }),
            sessionId: id,
            logFile,
            budget,
            llm: input.llm,
            decision: input.decision,
            tools: verifierTools,
            // 嵌套运行：完成声明由父运行负责；验证核验对验证者自身也生效（它改不动文件，故通常不触发）
            requireGoalCompletion: false,
            // 不继承 enableSubagent → 验证者拿不到 subagent/verify_work（天然防递归）
            ...(input.env ? { env: input.env } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
            ...(input.toolResultsDir ? { toolResultsDir: input.toolResultsDir } : {}),
            ...(input.cacheBreakpoints ? { cacheBreakpoints: true } : {}),
            ...(input.invariants ? { invariants: true } : {}), // 请求不变式检查继承（同 toolResultsDir）
            ...(input.projectDocs ? { projectDocs: input.projectDocs } : {}), // 子运行继承项目规范（同 toolResultsDir）
            // 规范注入开关随会话继承（控制面全链传递：子运行不许回退到 process.env 再猜一次）
            ...(input.projectDocsDisabled !== undefined ? { projectDocsDisabled: input.projectDocsDisabled } : {}),
            ...(input.projectDocsExcludes !== undefined ? { projectDocsExcludes: input.projectDocsExcludes } : {}),
            // 人格核心继承（同 projectDocs）：验证者看到的是同一个人格，不是缺省编程 agent。
            ...(input.coreSystem ? { coreSystem: input.coreSystem } : {}),
            // 记忆归属继承（同人格口径）。
            ...(input.personaId !== undefined ? { personaId: input.personaId } : {}),
            // 进度转发：验证者常跑十几分钟（实测 16–37 分钟），不转发等于父级全程黑屏。
            // 但**必须带归属**（刀73）：不加就是「主代理莫名其妙在跑测试」——验证者是另一个会话。
            ...(input.onToolCall
              ? { onToolCall: (e: { toolCallId: string; toolName: string; summary: string }) => input.onToolCall?.({ ...e, agent: { kind: 'verify' as const, id } }) }
              : {}),
            ...(input.onToolResult
              ? { onToolResult: (e: { toolCallId: string; toolName: string; ok: boolean; summary: string; preview: string }) => input.onToolResult?.({ ...e, agent: { kind: 'verify' as const, id } }) }
              : {}),
          })
          return {
            reply: result.reply,
            logFile,
            verifierId: id,
            ...(result.turns !== undefined ? { turns: result.turns } : {}),
            ...(result.usage !== undefined ? { usage: result.usage } : {}),
            // 任何非正常结束（预算耗尽、熔断）都算「没跑完」——工具侧据此降级为 inconclusive
            ...(result.stopReason !== undefined
              ? { stopReason: result.stopReason, stopNote: describeVerifyStop(result.stopReason, budget) }
              : {}),
          }
        },
      }))
    }
    if (input.enableWorkflow) {
      // 波间门（spec/workflow.md 演进「波间门」）：门由**主控自己**跑命令——用调用方装配的**那份 bash 工具**
      // 真跑（不新造第二套命令执行策略）。没装配 bash 工具 ⇒ 门不跑（不拦；命令行仍留痕于工具汇总）。
      const 装配的bash = (input.tools ?? []).find((t) => t.name === BASH)
      const workflowMaxConcurrency = input.workflowMaxConcurrency
        ?? resolveWorkflowMaxConcurrency(process.env[WORKFLOW_MAX_CONCURRENCY_ENV])
      const workflowTool = createWorkflowTool({
        annotate: annotator,
        subagentTools: input.tools,
        runSubagent,
        ...(workflowMaxConcurrency === undefined ? {} : { maxConcurrency: workflowMaxConcurrency }),
        ...(装配的bash === undefined ? {} : { runCommand: 波间命令运行器({ bash: 装配的bash, 工具组, activated: () => log.state.activatedToolGroups }) }),
        // S14：node 继承会话 cwd（宿主可整体把 env.cwd 指到 worktree；不是 per-node cwd）
        ...(input.env?.cwd === undefined ? {} : { cwd: input.env.cwd }),
        // S13：断点续跑——从本会话日志的最后一条 workflow/end 取 completed 结果
        ...(input.resumeWorkflow === true ? { resumeFrom: () => 续跑结果自日志(log.snapshot()) } : {}),
        // 项目级流程注册表（spec/workflow.md 演进节）：路径是 run 级事实（env.cwd 可被运行中改写，
        // 但 workflow 装配在 run 开头一次完成），按装配时刻的 cwd 定。
        definitionsFile: projectWorkflowsFile(input.env?.cwd ?? process.cwd()),
      })
      registry.register(workflowTool)
      // 直跑注册流程（`daluo run --workflow <name>`，spec/workflow.md 演进「流程注册表」）：
      // 工具装配好就执行并返回——不进 scheduler，没有模型回合（日志里只有编排轨迹，无 message/user）。
      // 执行体在 workflow/direct-run.ts（runner 顶在源码预算 ceiling 上，能搬的就搬出去）。
      if (input.runWorkflow !== undefined) {
        return await runRegisteredWorkflow({
          tool: workflowTool,
          name: input.runWorkflow,
          logFile: input.logFile,
          sessionId,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
      }
    } else if (input.runWorkflow !== undefined) {
      // 直跑必须有 workflow 工具：否则会静默落到「空 prompt 发一次请求」那条路上（本仓最忌讳的形态）。
      throw new Error('run: runWorkflow 需要 enableWorkflow=true —— 直跑注册流程先要有 workflow 工具')
    }
    // Agent Teams 装配（spec/agent-team.md）：对等协作 6 工具 + peer 执行器。
    // peer 与 subagent 的关键差别——peer **保留**团队工具面（否则 mailbox/taskboard 无消费者，
    // Teams 退化成 subagent），故防递归不靠「子 run 不 enable」，而靠 teamDepth
    // （超限时 spawn_teammate 不注册，见 team/tools.ts）。
    // 团队与议会（第 7 刀拆出 core）：引擎在 @daluo/team——内核只认注入面（工具面何时挂、
    // taskSources 怎么回填、同实例复用怎么表达）。runPeer 闭包（peer 的嵌套 this.run + 装配
    // 继承 80 行）与 TeamService 构造、六工具 + 三议会工具全在包的 createFor 里。
    if (input.teamAssembly) {
      const depth = input.teamDepth ?? 0
      const caller = input.teamName ?? 'lead'
      // 席位/临时成员会话路径（决策 28/29）：项目级持久 / tmpdir 按项目分桶——路径约定在
      // 内核（session/team-paths.ts），项目根是 run 级事实，由这里递给引擎。
      const projectDir = input.env?.cwd ?? process.cwd()
      const seatLogFile = (authority: string): string => seatLogFileIn(projectDir, authority)
      const tempLogFile = (name: string): string => peerLogFileIn(projectDir, name)
      const assemblyTools = input.teamAssembly.createFor({
        log,
        caller,
        depth,
        seatLogFile,
        tempLogFile,
        appendEvent: (event) => annotator(event as EventBody),
        verifyPromptPersisted: async (name, prompt, kind) => {
          const peerLog = await EventLog.restore(kind === 'seat' ? seatLogFile(name) : tempLogFile(name))
          return peerLog.snapshot().some((e) => e.type === 'message/user' && e.content === prompt)
        },
        runPeer: async ({ name, prompt, logFile, model, signal, depth: peerDepth, kind, parentToolCallId }) => {
          // peer 的嵌套 run：this.run 在内核——引擎经此闭包复用它（peer 保留团队工具面、
          // 深度 +1、同实例复用、装配继承全在下面这段，行为与拆前逐字一致）。
          const service = input.teamAssembly?.service
          if (service === undefined || service === null) throw new Error('team: runPeer 在 TeamService 就绪前被调用（不可达）')
          const result = await this.run({
            prompt,
            sessionId: `peer-${name}`,
            logFile,
            // 异构议事会（spec 决策 9）：成员可跑在与会话不同的模型上（同模型自审等于没审）。
            llm: model ? input.llm.withModel(model) : input.llm,
            decision: input.decision,
            tools: input.tools,
            // 成员运行预算（spec/budget.md）：防成员跑飞（实测 24 分钟/213 次工具调用）
            budget: (service as { memberBudget: import('./budget.ts').RunBudget }).memberBudget,
            // 成员专属中断信号（spec 决策 19 interrupt_agent）：成员可被单独叫停。
            ...(signal ? { signal } : {}),
            teamAssembly: input.teamAssembly, // peer 保留团队工具面（引擎按 depth 判防递归）
            teamDepth: peerDepth, // = 上一级 +1，超限则 spawn_teammate 不注册
            teamName: name,
            // 成员是**嵌套运行**：产出回给 Lead，完成声明由 Lead 负责（同子代理）。
            requireGoalCompletion: false,
            // ── 装配继承（spec 决策 15 / 审计 A6）──成员与 Lead 能力面一致：
            ...(input.env ? { env: input.env } : {}),
            ...(input.skills ? { skills: input.skills } : {}),
            ...(input.askUser ? { askUser: input.askUser } : {}),
            ...(input.askPermission ? { askPermission: input.askPermission } : {}),
            ...(input.sessionGrants ? { sessionGrants: input.sessionGrants } : {}),
            // 来源（S-06）：成员名即身份，`peer-<name>` 是它的会话 id。
            permissionOrigin: {
              kind: 'teammate',
              agentId: name,
              childSessionId: `peer-${name}`,
              parentSessionId: input.sessionId,
              ...(parentToolCallId ? { parentToolCallId } : {}),
            },
            ...(input.askQuestion ? { askQuestion: input.askQuestion } : {}),
            // autoRecall 继承；autoExtract **刻意不继承**（成员是执行体不是会话终结点——
            // 3 成员 = 3 次重复提取，记忆提取由 Lead 在 run 末尾统一做）。
            ...(input.autoRecall ? { autoRecall: input.autoRecall } : {}),
            ...(input.extraSystem ? { extraSystem: input.extraSystem } : {}),
            // G5-57：成员/席位换了模型 ⇒ 按子模型的窗口重算压缩预算
            ...((() => { const c = childCompactBudget(input.compact, model, input.compactForModel); return c !== undefined ? { compact: c } : {} })()),
            ...(input.toolResultsDir ? { toolResultsDir: input.toolResultsDir } : {}),
            ...(input.cacheBreakpoints ? { cacheBreakpoints: true } : {}),
            ...(input.invariants ? { invariants: true } : {}),
            ...(input.projectDocs ? { projectDocs: input.projectDocs } : {}),
            // 规范注入开关随会话继承（控制面全链传递：子运行不许回退到 process.env 再猜一次）
            ...(input.projectDocsDisabled !== undefined ? { projectDocsDisabled: input.projectDocsDisabled } : {}),
            ...(input.projectDocsExcludes !== undefined ? { projectDocsExcludes: input.projectDocsExcludes } : {}),
            // 人格核心继承（同 projectDocs，master 人格线）：成员与 Lead 是同一个人格（能力面一致，spec 决策 15）。
            ...(input.coreSystem ? { coreSystem: input.coreSystem } : {}),
            // 人格记忆归属继承：成员写的记忆带同一个人格签名，否则成员与 Lead 的记忆互相不可见。
            ...(input.personaId !== undefined ? { personaId: input.personaId } : {}),
            // 成员执行对 UI 可见（不静默）——带归属（刀73）。
            ...(input.onToolCall
              ? { onToolCall: (e: { toolCallId: string; toolName: string; summary: string }) => input.onToolCall?.({ ...e, agent: { kind: 'teammate' as const, id: name, label: name } }) }
              : {}),
            ...(input.onToolResult
              ? { onToolResult: (e: { toolCallId: string; toolName: string; ok: boolean; summary: string; preview: string }) => input.onToolResult?.({ ...e, agent: { kind: 'teammate' as const, id: name, label: name } }) }
              : {}),
            ...(input.onTruncated ? { onTruncated: input.onTruncated } : {}),
            ...(input.onIgnored ? { onIgnored: input.onIgnored } : {}),
            ...(input.onInterruptedTurn ? { onInterruptedTurn: input.onInterruptedTurn } : {}),
            ...(input.tokenEstimator ? { tokenEstimator: input.tokenEstimator } : {}),
          })
          return result.reply // 成员产出回流 Lead（spawn_teammate 工具回显）
        },
      })
      registry.registerMany(assemblyTools)
      // task_list 的成员来源（有团队装配才有）：listBackgroundMembers 的形状由 task-list 的
      // 结构类型钉住（与 @daluo/team 的同名方法结构兼容）。
      taskSources.members = input.teamAssembly.service as { listBackgroundMembers(): { name: string; status: 'running' | 'completed' | 'failed' | 'interrupted'; reply?: string }[] }
    }
    // skill 工具（spec/skill.md）：发现 + 档白名单（`skillAllowlist`）+ 造工具都在 `装配技能面`——
    // listing / description / 加载面同源于过滤后的那一份（只收 listing 是假绿）。
    const 技能面 = await 装配技能面(input.skills, input.env?.cwd ?? process.cwd(), input.skillAllowlist, input.skillRuntime)
    if (技能面.tool !== undefined) registry.register(技能面.tool)
    // **异步任务的唯一查询入口**（spec/tool-registry.md「归一查询」，2026-09-13）：归一掉
    // 原先的 task_output / subagent_query / member_result 三个查询工具。按**可用来源**装配
    // （bash 始终可用；子代理/成员随特性开关），避免「注册了却查不到任何任务」的死工具。
    for (const t of [createTaskListTool(taskSources), createTaskWaitTool(taskSources)]) registry.register(t)
    maybeRegisterRepl(registry, { sessionId: () => sessionId, signal: () => input.signal, profile: () => (process.env.DALUO_DANGER === '1' ? 'danger-full' : ((process.env.DALUO_PROFILE ?? 'danger-full') as 'read-only' | 'workspace' | 'danger-full')) })
    // declare_unverifiable 工具装配（spec/a2-plan-goal.md A2b-4 补充）：**结构化豁免通道**——
    // 确实跑不了验证时登记 what/category/why/attempted，harness 读字段而非猜文本（无条件，基础能力）。
    registry.register(createDeclareUnverifiableTool())
    // todo_write 工具装配（spec/todo.md）：agent 进度清单——append todo/update 事件到主会话（无条件，基础能力）。
    registry.register(createTodoWriteTool(async (todos) => {
      await annotator({ type: 'todo/update', todos })
    }))
    // ask_user_question 工具装配（spec/ask-user-question.md）：有问答通道才注册（无通道=模型不可见）。
    if (input.askQuestion) {
      registry.register(createAskUserQuestionTool(input.askQuestion))
    }
    // plan 模式工具对（spec/plan-mode.md）：append plan/mode 事件（无条件，基础能力）。
    registry.register(createEnterPlanModeTool(async (e) => { await annotator(e) }))
    registry.register(createExitPlanModeTool(async (e) => { await annotator(e) }))
    // goal 工具（spec/goal.md）：append goal/set 事件 + 读当前 goal。
    // **只在目标模式开时注册**（spec/a2-plan-goal.md 演进）：不注册 ⇒ 模型无从建立目标，
    // 它的行为指引（capability: 'goal'）也随之不注入——与 codex 的 `--disable goals` 同构。
    if (goalMode) registry.register(createGoalTool(async (e) => { await annotator(e) }, () => log.state.goal))
    // read-first 门 readSet + fileState：**按会话**跨 run 存活（2026-10-22 改，证据与防陈旧口径见 `file-gate.ts` 的 `会话文件态`）。
    const { readSet, fileState } = 取会话文件态(sessionId)
    // date 会话起点锚定（spec/a2-plan-goal.md 演进4）：从 session/created 的 ts 锚定（跨天续跑/跨午夜不漂），
    // 显式 env.date 优先（测试/调用方覆盖）；新会话缺 created（不可能——上方已 append）则回退今天。
    const created = log.snapshot().find((e) => e.type === 'session/created')
    const date = input.env?.date ?? (created ? created.ts.slice(0, 10) : new Date().toISOString().slice(0, 10))
    // git 事实的**生产者**（spec/web-git.md）：这条接缝一直是「声明了、没人填」——`request-step` 会把
    // `isGit` 与那行状态推进动态 context 块，但 CLI/server 谁都没算过它 ⇒ 模型从来没收到过 git 上下文。
    // 这里按 cwd 现读一次（只读、有界、有超时；不是仓库就返回空串 ⇒ 与「没接」一样安静）。
    // 显式传入的 `env.gitStatus` 仍然优先（测试/调用方覆盖不被现读盖掉）。
    let gitStatus = input.env?.gitStatus
    if (gitStatus === undefined && typeof input.env?.cwd === 'string' && input.env.cwd !== '') {
      gitStatus = formatGitStatus(await readGitFacts(input.env.cwd))
    }
    const workspace =
      input.env?.cwd !== undefined || (gitStatus !== undefined && gitStatus !== '')
        ? { cwd: input.env?.cwd, ...(gitStatus === undefined || gitStatus === '' ? {} : { gitStatus }) }
        : undefined
    // 会话工作目录工具（`G3-43`，spec/session-working-directory.md）：**只在有工作区时注册**——
    // 无 `env.cwd` 就没有目录可切（也不该给模型一个只会报错的工具）。
    // **不在这里存「当前目录」**：那是会话状态，单一来源是事件日志的 fold（续跑会话因此自带上次
    // 切过的目录）；各消费点（动态块 / 执行基点）现取 `当前工作目录(log.state, 起点根)`。
    if (input.env?.cwd !== undefined && input.env.cwd !== '') {
      const 起点根 = input.env.cwd
      registry.register(createWorkingDirectoryTool({
        annotate: async (e) => { await annotator(e) },
        当前: () => 当前工作目录(log.state, 起点根),
        起点根,
      }))
    }
    // 记忆注入面（召回闭包 / 每轮上限 / 会话态 / 常驻索引）整体在 `auto-recall-input.ts` 装配
    const autoRecall = buildAutoRecall(input.autoRecall, input.personaId)
    const tokenEstimator = input.tokenEstimator ?? new TokenEstimator()
    // 主链：request → (tool-dispatch → request)* → end（tool 循环=游标回归，受 MAX_STEPS 护栏）。
    // 溢出恢复（spec/scheduler.md 决策 3 演进）：request catch context-length 400 → detect-overflow →
    // compact（真 compactSession）→ 回归 request 重发。detect-overflow/compact 无条件装配（韧性默认，
    // 无 compactBudget 也自愈——compactSession 用默认 keep 即可）。分支是 step 非 if。
    // 预算守门在链首（tool-dispatch 回归也回它）——超限走向 end；无预算时直通（spec/budget.md）。
    // 验证核验的工具面（session 层的 step 不认识 agent 层工具名——装配方注入；单一来源 names.ts）
    const verificationTools: VerificationTools | undefined = verifyGate
      ? {
          // writeTools 与 mutationTools 之差 = `.txt` 的「产出 vs 编辑」分界（见 needsIndependentVerification）
          mutationTools: [WRITE_FILE, EDIT, MULTIEDIT], writeTools: [WRITE_FILE], bashTool: BASH,
          ...(input.verifyPatterns ? { patterns: input.verifyPatterns } : {}),
          // 小改动豁免（缺省 20 行，`0` 关）
          ...(input.smallEditLines === undefined ? {} : { smallEditLines: input.smallEditLines }),
          // A2b-5 / 审计 B6：改过文件还要有**独立验证**（verify_work → verified），不只是
          // 「跑过一条看起来是测试的命令」。**只在工具真注册（enableSubagent）时才要求**——
          // 不能要求 harness 提供不了的手段（缺工具的开着门只会把人拦死在门口）。
          // 缺省开；requireIndependentVerification:false 关。
          // 同一条「不能要求 harness 提供不了的手段」：档的白名单把 verify_work 挡掉时不要求独立验证。
          ...(input.enableSubagent && input.requireIndependentVerification !== false && 可见(VERIFY_WORK)
            ? { verifyTool: VERIFY_WORK, requireIndependent: true }
            : {}),
          // 结构化豁免通道：自述「未验证」时，harness 只认 declare_unverifiable 登记的声明
          exemptionTool: DECLARE_UNVERIFIABLE,
        }
      : undefined
    // 非只读工具名（readOnly 元数据，单一来源是工具自身的声明）——动作 → 必须显式声明完成。
    // 用 registry 的实际装配面推导：模型不 create goal 也绕不过完成契约（A2b-3）。
    const actionTools = registry.list().filter((t) => !t.readOnly).map((t) => t.name)
    const scheduler = new Scheduler(
      [
        createBudgetGuardStep(input.onBudgetWarning === undefined
          ? {}
          : {
              // 整次 run 只报一次（跨 queued 回合）：共享标志由 run() 注入、递归时随 ...input 传下来
              onWarning: (warning) => {
                if (input.__budgetWarningOnce?.warned === true) return
                if (input.__budgetWarningOnce !== undefined) input.__budgetWarningOnce.warned = true
                input.onBudgetWarning?.(warning)
              },
            }),
        // 文本出口 → detect-text-loop（重复文本兜底）→ 未命中才进完成契约（completion-guard）。
        // **为何 textLoop 要接**（2026-09-14 复核，spec/scheduler.md 演进节）：原「单轮生成即停、
        // 无 ≥3 条连续文本源」的理由被 completion-guard 证伪——它缺省开启且会把文本出口回归
        // request 并 append `[system 纠正]`（`completion-guard.ts:512-523`，默认 2 次），
        // 纠正循环本身就造出连续多段 assistant 文本。此时模型若对每次纠正都回同一段文本，
        // 纠正只是重复同一句话（同输入同输出），**没有别的信号打破它**——textLoop 补这一口。
        createRequestStep({ textNext: DETECT_TEXT_LOOP_STEP_ID }),
        // 出口指向 repeat-guard：**每批工具结果之后**先查「无进展重复」（真跑事故：同工具同参数
        // 永远重复 + 无预算 → 250 次后撞步数护栏抛错；spec/repeat-reminder.md 熔断节）
        createToolDispatchStep({ next: WAIT_STEP_ID, annotate: annotator }),
        // 回合让出等待（`P2`）：task_wait 到点仍未完成 ⇒ 本轮以 `stopReason:'waiting'` 收尾
        createWaitStep({ fromSeq: runStartSeq, next: REPEAT_GUARD_STEP_ID }),
        detectOverflowStep(),
        // 以下三个「回归 request」的 step 都**显式先过 budget-guard**（与 denial/repeat/plan-guard 同惯例）：
        // 直连 request 会绕过预算闸——超限后文本出口/恢复路径仍会多发 LLM 请求，
        // 「maxTurns: N → 真的只发 N 次 request」的判据被架空（spec/budget.md 决策 3）。
        // 无预算时 budget-guard 直通，行为不变。
        compactStep({ next: BUDGET_GUARD_STEP_ID }),
        // 重复调用熔断：连续**完全相同**的调用达 12 次 → end（低于此仍只提醒，见 tool-dispatch 的 observe）
        createRepeatGuardStep({ next: DENIAL_GUARD_STEP_ID }),
        // 拒绝熔断（循环中）：连续 ≥3/5/8 各提醒一次，累计 ≥20 直接中止
        // **next 必须显式指向 plan-guard**——链由 outcome 驱动而非数组顺序，不指就把它整条跳过
        createDenialGuardStep({ fromSeq: runStartSeq, next: PLAN_GUARD_STEP_ID }),
        // 计划模式收敛压力（spec/plan-mode.md 演进节）：8/14 提醒、20 轮未提交计划即停
        createPlanGuardStep(),
        // textLoop 兜底（**无条件装配**——它不依赖完成契约，重复文本本身就该被打破）：
        // 命中 → recover（换措辞纠正 + 游标回归 request，有界 2 次）；未命中 → 交给下一道闸。
        // 未装完成契约时下一道就是 end，装配了则是 completion-guard（文本出口的既有去向）。
        detectTextLoopStep({ nextOnMiss: completionGate ? COMPLETION_GUARD_STEP_ID : 'end' }),
        recoverTextLoopStep({ next: BUDGET_GUARD_STEP_ID }),
        // 显式完成契约（spec/a2-plan-goal.md A2b/A2b-3）：活跃目标 / 未核验改动 / 本轮动过手未声明
        ...(completionGate
          ? [createCompletionGuardStep({
              fromSeq: runStartSeq,
              next: BUDGET_GUARD_STEP_ID,
              actionTools,
              goalMode,
              ...(verificationTools ? { verification: verificationTools } : {}),
            })]
          : []),
      ],
      BUDGET_GUARD_STEP_ID,
    )
    /**
     * 预算运行态（进程内，per-run）：turns/tokens 由 request step 累计，guard 检查。
     *
     * **缺省不再是无界**（R13）：`undefined` / `'default'` ⇒ `DEFAULT_SESSION_BUDGET`；
     * 只有显式 `'none'` 才是无界。注意**子代理/验证者不在这里**——它们各自传
     * `DEFAULT_SUBAGENT_BUDGET` / `DEFAULT_VERIFY_BUDGET`（本来就都有预算），这条改的是
     * "嵌入方直接调 run 却忘了配"那条路。
     */
    const 预算上限: RunBudget | undefined =
      input.budget === 'none' ? undefined : input.budget === undefined || input.budget === 'default' ? DEFAULT_SESSION_BUDGET : input.budget
    const budgetState: BudgetState | undefined = 预算上限
      ? { limits: 预算上限, turns: 0, tokens: 0, startedAt: Date.now() }
      : undefined
    // 成本预算的**硬前置**（G7-31）：设了 `maxCost` ⇒ **整条 chain** 都要有价（capacity 错会换到
    // `fallbackModels`，链上无价那一轮同样不计成本 = 同一个悬案）。理由/边界见 `assertCostBudgetPriced`。
    if (预算上限?.maxCost !== undefined) assertCostBudgetPriced(input.llm.modelChain, input.pricing, 预算上限.maxCost)
    // 步骤运行 ctx 提到变量：熔断守卫经它回写 `repeatStop`（run 后读来生成终止说明）。
    const stepCtx: StepContext = {
      ...(budgetState ? { budgetState } : {}),
      ...(input.pricing !== undefined ? { pricing: input.pricing } : {}),
      llm: input.llm,
      decision: input.decision,
      tools: registry,
      readSet,
      fileState,
      date,
      workspace,
      tokenEstimator,
      ...(autoRecall ?? {}),
      ...(input.compact ? { compactBudget: input.compact } : {}),
      ...(input.askUser ? { askUser: input.askUser } : {}),
      // 结构化权限确认（spec/permission-response.md）：与 askUser 并存、优先级更高（dispatch 那一侧定）
      ...(input.askPermission ? { askPermission: input.askPermission } : {}),
      ...(input.sessionGrants ? { sessionGrants: input.sessionGrants } : {}),
      // 来源（S-06）：子运行的权限请求带上「谁在问、哪次调用派的」——主 run 不传 ⇒ 不带
      ...(input.permissionOrigin ? { permissionOrigin: input.permissionOrigin } : {}),
      ...(input.extraSystem ? { extraSystem: input.extraSystem } : {}),
      // 人格核心（static system 首段）：装配方给了整份身份 ⇒ request step 用它替换缺省编程 agent 身份
      ...(input.coreSystem ? { coreSystem: input.coreSystem } : {}),
      ...(input.stream ? { useStream: true, onModelDelta: input.onModelDelta } : {}),
      ...(input.toolResultsDir ? { toolResultsDir: input.toolResultsDir } : {}),
      ...(input.cacheBreakpoints ? { cacheBreakpoints: true } : {}),
      ...(input.invariants ? { invariants: true } : {}), // 请求不变式检查（缺省关，宿主 DALUO_INVARIANTS=1 开）
      ...(input.projectDocs ? { projectDocs: input.projectDocs } : {}), // 项目规范进 ctx（request-step 组装静态 system 用）
      // 规范注入开关的**生效值**同路带进 ctx：子目录懒注入与根规范必须同开同关（否则控制面只关一半）
      ...(input.projectDocsDisabled !== undefined ? { projectDocsDisabled: input.projectDocsDisabled } : {}),
      ...(input.projectDocsExcludes !== undefined ? { projectDocsExcludes: input.projectDocsExcludes } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      // 缺省即接**持久队列**的 steering 项（宿主零接线就有 mid-turn steer）；显式传入则覆盖
      messageInbox: input.messageInbox ?? (() => {
        const item = nextPendingInput(log, 'steering')
        return item === undefined ? undefined : { content: item.content, inboxId: item.id }
      }),
      ...(input.onToolCall ? { onToolCall: input.onToolCall } : {}),
      ...(input.onToolResult ? { onToolResult: input.onToolResult } : {}),
      ...(input.onUsage ? { onUsage: input.onUsage } : {}),
      // 技能目录（阶段一）：listing 走动态 context 块（不进静态 system）
      ...(技能面.listing !== undefined ? { skillListing: 技能面.listing } : {}),
      // `--plan`（只要计划）：exit_plan_mode 结束**整个 run**；否则只结束计划阶段、继续实现
      ...(input.planOnly ? { planOnly: true } : {}),
      // 重复工具调用提醒（spec/repeat-reminder，对齐 dsh）：每 run 新 tracker（用户介入即新 run → 链重置）
      repeatTracker: new RepeatCallTracker(),
      pendingReminders: [],
    }
    const 调度结果 = await scheduler.run(log, stepCtx)
    /**
     * 被中断 = ①请求 catch 里给出的 `reason:'aborted'`，**或** ②信号本身已中止。
     *
     * ①是 `2026-12-04` 外部审计 `agent-loop.md` 那条的接线（调度器此前只认 `next`、把 `reason` 丢了）。
     * ②是第三轮对抗补的：`reason` **只在 `request-step` 的 LLM catch 里产出**，中断落在别处就没有它——
     * 尤其 `task_wait` 让出那条：工具在等人时被 abort，`task-list` 如实返回 pending，
     * wait step 给 `reason:'waiting'`（**成功档，CLI 退出码 0**）⇒ 用户按了停却被记成「主动让出」。
     * 判据：`runner.test.ts`「abort 落在让出等待的路径上也要自证」。
     */
    const 被中断 = 调度结果.endReason === 'aborted' || input.signal?.aborted === true

    /**
     * **turn 边界段**（run 主循环之后的收尾编排）：目前是自动记忆提取。
     * 抽成函数是为了让它跑在**心跳**的看护下（`P0-03` 第四件）——这一段是非协作 await。
     */
    const 边界段 = async (log: EventLog, signal: AbortSignal | undefined): Promise<void> => {
      // **已中断就跳过**（2026-09-16 真跑查实）：旁路增强不该在用户按下「停止」之后再花一次
      // LLM 调用——既花 token，又把界面吊在"运行中"（服务端会等它跑完才回 /chat）。
      if (input.autoExtract && signal?.aborted !== true) {
        // 引擎边界段（@daluo/memory 注入，spec/a4-memory.md Phase 4/5）：授权前置、LLM 提取、
        // 精华闸、写 `memory/extract` 事件、写 store、失败留痕全在引擎闭包里（**保证不抛**）。
        // 静默：引擎失败不阻断 run（自动提取是旁路增强，非主循环真相）。
        try {
          // personaId 递给引擎：existingFacts 过滤 + 写入签名都在引擎闭包里（人格记忆隔离，
          // spec/a4-memory.md 演进节）——master 的过滤逻辑随⑤的接缝反转进了 @daluo/memory。
          await input.autoExtract.run({ log, llm: input.llm, sessionId, ...(input.personaId !== undefined ? { personaId: input.personaId } : {}), ...(signal ? { signal } : {}) })
        } catch {
          /* 兜底静默：引擎契约是不抛；真抛了也不该让 run 失败（旁路增强非真相） */
        }
      }
    }

    /**
     * **turn 边界段的看护**（`P0-03` 第四件；`spec/turn-heartbeat.md`）。
     * 这一段是**非协作 await**（没人 tick、也没有自己的超时）：卡住时 UI 只显示过期的
     * 「still working」，Ctrl+C 也只能靠**这个** controller 才传得进去。
     * `silentMs` 只提示；`hardStallMs` 硬顶一次并中止这一段（`AbortSignal.any` 合并外部 signal）。
     */
    const 边界控制器 = input.turnHeartbeat !== undefined ? new AbortController() : undefined
    const 边界signal = 边界控制器 === undefined
      ? input.signal
      : input.signal === undefined
        ? 边界控制器.signal
        : AbortSignal.any([input.signal, 边界控制器.signal])
    /** 心跳配置：silent 是内层、hardStall 是最外层（issue #66：装配期用 `assertTimeoutLadder` 校验次序）。 */
    const 心跳配置: TurnHeartbeatConfig = {
      silentMs: input.turnHeartbeat?.silentMs ?? 15_000,
      hardStallMs: input.turnHeartbeat?.hardStallMs ?? 240_000,
    }
    if (边界控制器 !== undefined) {
      assertTimeoutLadder([{
        name: 'turn-heartbeat',
        layers: [{ name: 'silent', ms: 心跳配置.silentMs }, { name: 'hardStall', ms: 心跳配置.hardStallMs }],
      }], input.turnHeartbeat?.graceMs ?? DEFAULT_GRACE_MS)
    }
    const 心跳 = 边界控制器 === undefined
      ? undefined
      : createTurnHeartbeat({
        config: 心跳配置,
        onSilent: (info) => input.turnHeartbeat?.onSilent?.(info),
        onHardStall: (info) => {
          input.turnHeartbeat?.onHardStall?.(info)
          边界控制器.abort() // 硬顶是**动作**：把这一段真正按停（只发一次——心跳那头保证）
        },
      })
    心跳?.start()
    try {
      /**
       * **回合终点打点**（`spec/web-turn-changes.md` 决策 100）：主循环一结束就落一格全树快照。
       *
       * 没有它，回合改动卡的右边界只能是「**查询时刻**的工作区」——最后一轮（用户刚看完的那一轮）
       * 的窗口就朝未来敞开，回合结束后**别的会话**写进工作区的文件全被算进这一轮（2026-12-06 真机：
       * 一轮 20:31 结束，卡片里列着 20:53 之后别的会话提交的 spec 文件）。
       *
       * 位置紧贴主循环（`边界段` 的自动记忆提取**之后**的东西不算这一轮的改动），且永不抛、可关、
       * 无 cwd 不猜——与轮起点同一条纪律（见 `checkpointTurnEnd` 的注释）。
       */
      await checkpointTurnEnd({
        cwd: input.env?.cwd ?? process.cwd(), env: process.env, turn: 最近用户seq(log),
        ...(sessionId === undefined ? {} : { sessionId }),
      })
      // 主循环已结束（正文落盘）：接下来只剩 turn 边界段。**先报 post**，再进（可能很慢的）提取。
      input.onPhase?.('post')
      await 边界段(log, 边界signal)
    } finally {
      心跳?.stop()
      await 结束会话钩子()
    }

    // 预算耗尽 → 把终止说明**写进返回文本**（对齐 claudecode runAgent.ts:772-780：调方要能看见
    // 「为什么停在这儿」），并作为结构化 stopReason 交给程序（对齐 sirius 的 stopReason）。
    // 完成未被确认（A2b：目标未表态 / 改动未核验）同理——如实告知，绝不谎报完成。
    const budgetStop = budgetState?.stop
    const conditions = completionGate
      ? inspectCompletion({
          events: log.snapshot().filter((e) => e.seq > runStartSeq),
          goal: log.state.goal,
          planMode: log.state.planMode,
          goalMode,
          actionTools,
          ...(verificationTools ? { verification: verificationTools } : {}),
        })
      : undefined
    // 拒绝回环优先于「完成未确认」：它更具体（模型不是没声明完成，是在反复撞策略拒绝）。
    const denialStop: RunStopReason | undefined = conditions?.denialLoop === true ? 'denial-loop' : undefined
    const incompleteStop: RunStopReason | undefined = denialStop ?? (conditions !== undefined && (conditions.verificationMissing || conditions.unverifiedClaimed || conditions.independentMissing)
      ? 'verification-missing'
      : conditions !== undefined && conditions.goalActive ? 'goal-incomplete' : undefined)
    // 重复熔断（无进展）优先于「完成未确认」：同 denial-loop，它描述的是「它停不下来」这个更具体的故障。
    const repeatStop: RepeatStop | undefined = stepCtx.repeatStop
    const repeatStopReason: RunStopReason | undefined = repeatStop ? 'repeat-loop' : undefined
    // 计划未收敛同属「它停不下来」类故障：优先于「完成未确认」，与 repeat/denial 同序。
    const planStop: PlanStop | undefined = stepCtx.planStop
    const planStopReason: RunStopReason | undefined = planStop ? 'plan-unconverged' : undefined
    // 溢出恢复熔断：调度器在 compact step 直接 end，故它优先于其他信号（先解释「为什么连请求都发不出去」）
    const compactionStop: CompactionStop | undefined = stepCtx.compactionStop
    const compactionStopReason: RunStopReason | undefined = compactionStop ? 'compaction-failed' : undefined
    // 回合结束（concludesTurn）：**成功收尾**，优先于「完成未确认」；映射表单一处（加工具时在这加）
    const conclusion = stepCtx.turnConclusion
    const conclusionReason: RunStopReason | undefined = conclusion
      ? TURN_CONCLUSION_STOP_REASONS[conclusion.toolName]
      : undefined
    // **中断最优先**：用户/宿主中止是本轮所有其它信号的解释（没跑完的闸、没表态的目标都只是后果），
    // 报成别的会把「人按了停」误归因成「它自己坏了」。
    const abortedStopReason: RunStopReason | undefined = 被中断 ? 'aborted' : undefined
    const stopReason: RunStopReason | undefined =
      abortedStopReason ?? compactionStopReason ?? budgetStop ?? repeatStopReason ?? planStopReason ?? (stepCtx.waitStop ? 'waiting' : undefined) ?? conclusionReason ?? incompleteStop
    const notice = 被中断
      ? ''
      : compactionStop
      ? describeCompactionStop(compactionStop)
      : budgetStop ? describeBudgetStop(budgetStop, budgetState!)
        : repeatStop ? describeRepeatStop(repeatStop)
          : planStop ? describePlanStop(planStop)
            : stepCtx.waitStop ? describeWaitStop(stepCtx.waitStop)
            // 成功收尾（交计划）：不追加任何「未完成」文案——产出本身就是计划（上面 reply 已取它）
            : conclusion ? ''
              : incompleteStop ? describeUnconfirmed(conditions!, log.state.goal) : ''
    // 收尾时 reply 取**结束回合那个工具的产出**（计划文本）——不能只靠 assistant 文本：实测模型可能全程零文本
    const reply = conclusion ? conclusion.output : lastAssistantText(log, runStartSeq)
    const usage = runUsage(log, runStartSeq)
    // 水位（刀50）：**整份日志**扫（不是 `sinceSeq` 之后）——锚点可能落在上一轮，而压缩边界也可能更早。
    const contextTokens = contextAnchorTokens(log.snapshot())

    // 队列里的 `queued` 项（spec/input-queue.md 决策 2）：这一轮跑完之后当**新一回合**的输入。
    // 递归复用 run() 而不是在同一个 scheduler 里续跑——本仓既有约定是「**用户介入即新 run → 链重置**」
    // （repeat tracker 与完成契约的窗口都是 per-run），而一条 queued 输入正是用户介入。
    // 由此每回合各自计预算：等价于用户把那几句话逐条敲进来（spec 里如实写明这个语义）。
    let queueNote = ''
    /** 因为「预算已耗尽」而拒绝续跑时记下原因——它要如实出现在 `stopReason` 里（否则调用方看到的是「成功」）。 */
    let 拒续停: BudgetStopReason | undefined
    if (input.consumeQueue !== false) {
      const queuedTurns = input.queuedTurns ?? 0
      const next = nextPendingInput(log, 'queued')
      if (next !== undefined && queuedTurns < MAX_QUEUED_TURNS_PER_RUN) {
        // **预算已耗尽就不再开新回合**（2026-12-02 对抗审查）：queued 各计预算是既有语义（注释上文），
        // 但「已经因为预算停了还接着跑一段」会让调用方看到「成功」，而实际超预算多跑了。
        // 这里只拒「续跑」，不改变停止判定本身。
        // 注意：**不能只看 `budgetState.stop`**——无工具的单轮回复在结束时根本不经过预算守卫（它只在
        // 「发下一轮请求之前」跑），stop 还没被置位。所以这里主动求值一次（纯函数，不改变任何状态）。
        const 已耗尽 = budgetState === undefined ? undefined : (budgetState.stop ?? budgetExceeded(budgetState))
        if (已耗尽 !== undefined) {
          拒续停 = 已耗尽
          queueNote = `（输入队列还有待发项，但本次 run 的预算已耗尽（${已耗尽}）：不再开启新回合——提高预算后再次运行可继续）`
        } else {
          return await this.runInner({ ...input, prompt: next.content, promptInboxId: next.id, queuedTurns: queuedTurns + 1 })
        }
      }
      if (next !== undefined && 拒续停 === undefined) {
        // 撞上限：队列里还有货，且**如实说明为什么没继续**（不静默丢下待发项）。
        // 预算是另一个原因，上面已经写过一句——这里不许覆盖它。
        const pending = log.state.inbox.pending.filter((item) => item.placement === 'queued').length
        queueNote = `（输入队列还有 ${pending} 条未消费：单次 run 的 queued 回合上限 ${MAX_QUEUED_TURNS_PER_RUN} 已到；再次运行或 --resume 会继续）`
      }
    }

    const body = notice ? `${reply}${reply ? '\n\n' : ''}${notice}` : reply
    return {
      reply: queueNote ? `${body}${body ? '\n\n' : ''}${queueNote}` : body,
      logFile: input.logFile,
      sessionId,
      ...(stopReason ?? 拒续停 ? { stopReason: stopReason ?? 拒续停 } : {}),
      ...budgetOutputFields(budgetState, stopReason), // turns / budgetMs / elapsedMs / budgetOverrunMs：有预算才有口径（issue #47，不编造）
      ...(usage ? { usage } : {}),
      ...(contextTokens !== undefined ? { contextTokens } : {}),
      // 成本（刀14）：与 `budgetState.cost` 同一份，没定价就没这个字段（不编造）
      ...(budgetState?.cost !== undefined && budgetState.costCurrency !== undefined
        ? { cost: { total: budgetState.cost, currency: budgetState.costCurrency } }
        : {}),
    }
  }
}
