/**
 * 声明式 steps 调度器 v1（spec: spec/scheduler.md）。
 * 三原则③的实现：主循环是 steps[] 步进调度器，outcome 驱动游标。
 * 调度器/主循环里不出现任何业务分支关键词（overflow/textLoop/compaction/fork）——它们是 step。
 */
import type { InboxMessage } from '../inbox.ts'
import type { EventLog } from '../event-log.ts'
// 召回结果的结构契约与年龄口径同源（`session/memory-facts.ts`）：注入侧要显示年龄，这里只声明形状。
import type { RecalledFact } from '../memory-facts.ts'

export type StepId = string

/**
 * Step 运行上下文（三原则②「决策点经 ctx」的承载点 + AgentRunner 装配）。
 * overflow = 溢出信号注入；llm/decision 由 AgentRunner 装配给真实 step 用。
 */
export interface StepContext {
  /**
   * overflow 触发信号：v1 注入用于调度器单测；真实链（演进）由 request-step 在 catch
   * context-length 类 400 时置 {triggered:true} 并 outcome 路由 detect-overflow step。
   * ctx 是每次 scheduler.run 共享对象——本字段即该信号承载。
   */
  overflow?: { triggered: true } | { triggered: false }
  /** LLM transport（request step 用）。 */
  llm?: import('../../llm/client.ts').LlmClient
  /** cordis Context（dispatch 决策点用）。 */
  decision?: import('@daluo/cordis').Context
  /** 注册工具集（ToolRegistry——含 scope 分层；tool-dispatch step 用 get/list，request step 用 schemas）。 */
  tools?: import('../../agent/tool-registry.ts').ToolRegistry
  /** 已 read 路径集合（read-first 门，spec/edit-tool.md——进程内运行态跨轮保留）。 */
  readSet?: Set<string>
  /** 文件状态表（read 窗口/mtime/dirty，spec/file-gate.ts——read 去重 + write/edit 防陈旧）。 */
  fileState?: import('../../agent/file-gate.ts').FileState
  /**
   * 长会话上下文预算（spec/compaction.md 演进）：request step 发送前按 token 估算触发压缩。
   * contextWindowTokens/reserve/buffer + keepMessages + enableLlmSummary（LLM 摘要开关）。
   */
  compactBudget?: import('../../session/context-budget.ts').ContextBudget & {
    keepMessages?: number
    /** 保留窗口的 token 上限（`G1-53`）：与 `keepMessages` 取小，防「一条大 tool result 顶满窗口」。 */
    keepTokens?: number
    enableLlmSummary?: boolean
  }
  /** 权限确认通道（spec/c1-permission-ask.md）：ask 命中 → 问用户 allow/deny；缺省无通道 = fail-safe deny。 */
  askUser?: (question: string) => Promise<boolean>
  /**
   * 结构化权限确认通道（`spec/permission-response.md`）：**优先于** `askUser`。
   * 带**由请求方给出的选项**与「**改后批准**」（改写输入必须重过 policy）；两条都没给 ⇒ fail-safe deny 照旧。
   */
  askPermission?: (
    request: import('../../session/ask-channel.ts').PermissionRequest,
  ) => Promise<import('../../session/ask-channel.ts').PermissionAnswer>
  /**
   * **本会话的授予读门**（`spec/permission-response.md` 决策 3）：`allow-session` 选中过的工具免这道确认。
   * 与 `askPermission` 同一会话级事实的两面（写门在通道、读门在这里），缺省不传 = 每次照问。
   */
  sessionGrants?: { has(toolName: string): boolean }
  /**
   * 本次 run 的**来源**（`spec/permission-provenance.md`）：本 run 是某个子运行（子代理 / workflow node /
   * 团队成员）时由装配方给出 ⇒ 它发起的每次权限请求都带上。主 run 不传（请求不带来源）。
   */
  permissionOrigin?: import('../event/schema.ts').AskOrigin
  /** 本次会话附加系统指令（per-run，如角色/约束；system-prompt 组装 task 段）。 */
  extraSystem?: string
  /**
   * **人格核心**（人格 Agent，spec/system-prompt.md 人格节）：装配方给整份身份文本时，
   * request step 用它替换缺省的 `CORE_SYSTEM`（「你是编程 agent」）；缺省不传 ⇒ 既有身份逐字不变。
   * 与 `extraSystem` 分工：这个进**静态 system 首段**（身份），后者进 user turn 前（会话级约束）。
   */
  coreSystem?: string
  /** 当前日期快照（会话锚定；经动态 context 块 kind=date 注入，跨轮字节稳定在 system 外）。 */
  date?: string
  /**
   * 工作区快照（cwd/gitStatus，可选；经动态 context 块 kind=workspace 注入）。
   *
   * `cwd` 的口径（`G3-43` 起明确）= **会话起点根**：本次 run 的 cwd，也是**权限边界**、
   * 静态 env 节与计划文件目录的依据。**当前工作目录不在它里面**——那是会话状态，单一来源是
   * 事件日志的 fold（`session/working-directory.ts` 的 `当前工作目录()`），每处消费时现取，
   * 免得同一个值在快照与日志里各存一份（切过目录之后快照就过期了）。
   */
  workspace?: { cwd?: string; gitStatus?: string }
  /** 自动相关记忆查询（装配方注入 store.recallRanked；request 以当前提问为 query，动态注入 kind=memory）。返回全量（去重 + limit 在 request-step）。 */
  autoRecall?: (query: string) => readonly RecalledFact[]
  /** 每轮自动记忆注入条数上限（去重后 slice；缺省 MAX_AUTO_MEMORY_TURN_FACTS）。 */
  autoRecallLimit?: number
  /**
   * 记忆**索引**（常驻目录，kind=memory-index）：返回全库一行一条的文本，空串 = 空库。
   *
   * 与 `autoRecall` 并列而不是合并：那个要 query、给命中正文；这个不要 query、给「库里有什么」。
   * 块按逐字去重 ⇒ 条目不变就不重复注入（一个会话通常只注入一次）。
   */
  memoryIndex?: () => string
  /** 自动记忆会话状态（跨轮去重 + 累计预算；chat 装配共享同一对象，compaction 后重置）。 */
  memorySession?: { injected: Set<string>; used: number }
  /**
   * **命中记账**（`P1-g`）：把真正注入给模型的记忆 key 记下来（命中计数与「最近被用到」进召回排序）。
   * 装配方注入（`@daluo/memory` 的 `MemoryLog.recordHits`）；缺省 = 不记账（零回归）。**不可阻断注入**。
   */
  recordMemoryHits?: (keys: readonly string[]) => void
  /** 自适应 token 估算器（usage 自校准；chat 可共享同一单例跨 run 累积比值）。 */
  tokenEstimator?: import('../../session/token-estimator.ts').TokenEstimator
  /** 流式请求（B2）：request 用 completeStream（逐块 + 聚合），增量（正文/思维链）经 onModelDelta 实时外发。 */
  useStream?: boolean
  /** assistant 增量回调（流式渲染用，每 delta 一段；kind 在载荷里）。 */
  onModelDelta?: (delta: import('../../agent/runner.ts').ModelDelta) => void
  /** 工具结果溢出产物根（spec/result-budget.md）：超大结果落盘目录，须在 agent 可读处（policy cwd 内）。缺省无根 = 预算内联省略 fallback。 */
  toolResultsDir?: string
  /**
   * **请求不变式检查**（spec/llm-transport.md 演进3）：request step 在真发出去之前，
   * 拿一份**全新 restore 的会话日志**独立重建这一轮消息，与真发出去的逐条比——让活跃内存态
   * 不能给自己背书。不可重建 ⇒ **抛**（fail loud）。
   *
   * **缺省关，必须显式开**（宿主走 `DALUO_INVARIANTS=1`）：一次检查 = 一次全量 JSONL IO/每请求。
   */
  invariants?: boolean
  /**
   * **显式缓存断点**（`G1-03`，`spec/llm-transport.md` 演进「显式断点」）：给最后一条有正文的消息挂
   * 一个 `cache_control`。**缺省关**——它只对**要断点的路线**（Anthropic 系）有收益，对自动前缀缓存的
   * 那几家（DeepSeek / OpenAI）纯属多余字段（三家差别的实测表见 spec）。
   */
  cacheBreakpoints?: boolean
  /** 工作区自带的规范（`AGENTS.md`/`CLAUDE.md`，见 `agent/project-docs.ts`）：进静态 system。装配方读一次传入。 */
  projectDocs?: import('../../agent/project-docs.ts').ProjectDocs
  /**
   * `DALUO_PROJECT_DOCS=off` 的**生效值**（装配方按它自己那份 env 算好递进来）。
   *
   * 为什么不让 request-step 自己读 `process.env`：宿主的配置面 env 与进程 env **可以不同**
   * （server 的 `配置env` 是「配置面 env 的唯一来源」）。两处各读一份 ⇒ 根规范关了、子目录还在注入，
   * 控制面就只关了一半（2026-11-25 第二轮独立审查指出）。缺省（undefined）= 未声明，落回 `process.env`。
   */
  projectDocsDisabled?: boolean
  /** 项目规范排除模式（条件规则按它过滤候选；装配方从设置算好）。 */
  projectDocsExcludes?: readonly string[]
  /** 外部取消信号（子代理 stop 真 abort——spec/async-subagent.md）：request step 检查，LLM 调用 abort。 */
  signal?: AbortSignal
  /** 运行中续写消息邮箱（spec/async-subagent.md）：request step 每轮 request 前取一条，append 为 user 消息。 */
  messageInbox?: () => InboxMessage | undefined
  /**
   * 运行预算运行态（spec/budget.md）：turns/tokens 由 request step 累计，budget-guard step 检查。
   * 缺省不设 = 无预算（行为与加预算前一致）。
   */
  budgetState?: import('../../agent/budget.ts').BudgetState
  /**
   * 定价表（`spec/pricing.md` / `G7-31`）：request step 按它逐轮累计 `budgetState.cost`。
   * 缺省不设 = 不记成本（无成本预算时行为不变）。
   */
  pricing?: import('../pricing.ts').PricingTable
  /** 重复工具调用追踪器（spec/repeat-reminder，对齐 dsh）：tool-dispatch 观测本轮 call，命中时 push 提醒。 */
  repeatTracker?: import('../../agent/repeat-reminder.ts').RepeatCallTracker
  /** 待注入的重复提醒（tool-dispatch push → request step 消费即清）。 */
  pendingReminders?: string[]
  /**
   * 重复调用熔断记录（spec/repeat-reminder.md）：`repeat-guard` step 命中时置，
   * runner 读它生成终止说明 + `stopReason: 'repeat-loop'`。缺省 undefined = 未熔断。
   */
  repeatStop?: import('../../agent/repeat-reminder.ts').RepeatStop
  /**
   * 计划模式收敛失败记录（spec/plan-mode.md 演进节）：`plan-guard` step 命中时置，
   * runner 读它生成 `stopReason: 'plan-unconverged'`。缺省 undefined = 未触发。
   */
  planStop?: import('./steps/plan-guard.ts').PlanStop
  /**
   * 溢出恢复熔断记录（spec/compaction.md 演进节）：`compact` step 超过 maxCompactions 仍溢出时置，
   * runner 读它生成 `stopReason: 'compaction-failed'`。缺省 undefined = 未熔断。
   */
  compactionStop?: import('./steps/overflow.ts').CompactionStop
  /**
   * 回合让出记录（spec/scheduler.md 演进「回合让出 waiting」，`P2`）：`wait` step 命中时置，
   * runner 读它生成 `stopReason:'waiting'` 与终止说明。缺省 undefined = 没让出。
   */
  waitStop?: import('./steps/wait.ts').WaitStop
  /**
   * 回合结束记录（spec/tool-registry.md 演进节）：`tool-dispatch` 命中 `concludesTurn` 工具时置，
   * runner 取 `output` 作 reply（实测里模型可能全程零文本，故不能只靠 assistant 文本）。
   */
  turnConclusion?: { toolName: string; output: string }
  /**
   * 「本次只要计划」（`--plan`，spec/plan-mode.md 演进节）：`concludesTurn` 工具是否**结束整个 run**。
   * 非 planOnly（含 auto 进入）→ 只结束**计划阶段**，回合继续 ⇒ 模型带着计划进入实现。
   */
  planOnly?: boolean
  /**
   * kick 档标记（spec/plan-mode.md 演进节）：`plan-guard` 到 kickAt 时置，
   * `request-step` 消费即清——该轮**只提供 `concludesTurn` 工具**（收走探索工具），逼模型产出文本。
   */
  planKick?: boolean
  /**
   * 工具执行开始回调（spec/agent-complete.md G2）：tool-dispatch 在真正执行前外发，
   * 供 UI 显示「正在做什么」（此前一次 tool 循环里屏幕静止数十秒，用户不知死活）。
   */
  onToolCall?: (event: { toolCallId: string; toolName: string; summary: string }) => void
  /**
   * 每轮拿到**实测 usage** 时回调（2026-11-25）：主 run 不用它；子运行经 `runSubagent` 接上，
   * 把 token 账带上归属回传给宿主的活动面板（TUI `↓ N tokens`，对齐 claudecode）。
   */
  onUsage?: (u: { promptTokens: number; completionTokens: number; cachedTokens?: number }) => void
  /** 工具执行结束回调（G2）：含成败——失败也要外发（不静默），用户能看到哪一步出了问题。
   *  `preview` = 结果正文预览（spec/tui.md 刀13）：面板画工具卡正文用，与落盘文本同源。 */
  onToolResult?: (event: { toolCallId: string; toolName: string; ok: boolean; summary: string; preview: string }) => void
  /**
   * 技能目录文本（spec/skill.md 阶段一）：仅 name + description，经动态 context 块注入
   * （**不进静态 system**——技能随文件变化，静态前缀须字节稳定）。
   * 由装配方用 `renderSkillListing(skills)` 生成；缺省不注入（无技能）。
   */
  skillListing?: string
}

export interface StepOutcome {
  /** 下一步 step id，或 'end' 结束。 */
  next: StepId | 'end'
  /** 可选：调试/审计用原因。 */
  reason?: string
}

export interface Step {
  id: StepId
  /** run 里经 ctx 做决策点、经 log append 事件/读状态；返回 outcome 决定下一步。 */
  run(ctx: StepContext, log: EventLog): Promise<StepOutcome>
}

export interface RunResult {
  /** 结束时的 step id。 */
  endedAt: StepId
  /** 共执行了多少步。 */
  steps: number
  /**
   * 结束那一步给的 `reason`（`2026-12-04`）。**调度器不认识这些原因**，但也不能把它丢掉：
   * `end` 是「停」而不是「停得对」，`request-step` 因外部 abort 返回 `reason='aborted'` 时，
   * 丢掉它等于把「用户中断」与「模型答了个空」压成同一件事（外部审计 `agent-loop.md`）。
   */
  endReason?: string
}

/**
 * 调度护栏：防死循环的 step 上限（非业务逻辑，是 fail-loud 保护——语义是「调度器坏了」，不是「跑够了」）。
 *
 * **取值约束（不可退让）**：必须**远超任何业务闸**，否则背板会先于业务闸开火——那正是
 * 2026-09-14 事故的形态：链 5 步/轮 × 缺失的缺省预算 200 轮 = 1000 步，背板恰好卡在业务上限上，
 * 把「优雅停」变成「抛异常」。故定为 5000（5 步/轮 ≈ 1000 轮，留 5 倍余量）；
 * 回归见 `test/agent/repeat-guard.test.ts`「产品缺省预算下打转也不崩」。
 */
const MAX_STEPS = 5000

export class Scheduler {
  private readonly steps = new Map<StepId, Step>()
  private readonly initial: StepId

  constructor(steps: Iterable<Step>, initial: StepId) {
    for (const step of steps) this.steps.set(step.id, step)
    this.initial = initial
    if (!this.steps.has(initial)) {
      throw new Error(`Scheduler: 初始 step '${initial}' 未注册`)
    }
  }

  register(step: Step): void {
    if (this.steps.has(step.id)) {
      throw new Error(`Scheduler: step '${step.id}' 已注册`)
    }
    this.steps.set(step.id, step)
  }

  /** 从 initial 起逐 step run，outcome 驱动游标，next==='end' 停。 */
  async run(log: EventLog, ctx: StepContext = {}): Promise<RunResult> {
    let current = this.initial
    let count = 0
    for (;;) {
      count += 1
      if (count > MAX_STEPS) {
        throw new Error(`Scheduler: 超过 ${MAX_STEPS} 步仍未结束（疑似死循环）`)
      }
      const step = this.steps.get(current)
      if (!step) {
        throw new Error(`Scheduler: outcome 指向未注册 step '${current}'`)
      }
      const outcome = await step.run(ctx, log)
      if (outcome.next === 'end') {
        return { endedAt: current, steps: count, ...(outcome.reason !== undefined ? { endReason: outcome.reason } : {}) }
      }
      current = outcome.next
    }
  }
}
