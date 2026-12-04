/**
 * request step（spec/tool-loop.md + scheduler.md §5）：dispatch before/request → 真调 LlmClient → append assistant。
 * 从 fold 态完整映射 messages（含历史 + tool result）喂 LLM（foldToLlmMessages）。
 * response 有 tool_calls → append assistant（tool-call 块）→ 去 tool-dispatch；
 * 无 tool_calls → append text → textNext（缺省 end：单轮生成即停；真实装配指向
 * detect-text-loop——文本出口先过 textLoop 兜底，未命中再交 completion-guard，
 * 见 spec/scheduler.md §3.1 与 spec/a2-plan-goal.md A2b）。
 * LLM 错误经 on/error 决策点（plugin 可拦/改/吞）；思维链落成 `reasoning` 分片（2026-09-16 决策改判，
 * 见 `spec/llm-transport.md` 演进3 与 `schema.ts` 的 `ReasoningPartSchema`）——**不是**丢弃。
 */
import { join } from 'node:path'
import type { Step, StepContext } from '../session/scheduler/scheduler.ts'
import type { EventLog } from '../session/event-log.ts'
import type { ContentPart } from '../session/event/schema.ts'
import { dispatchRequestPoint, dispatchErrorPoint } from '../hooks/decision-points.ts'
import { foldToLlmMessages } from './to-llm.ts'
import { assertRequestRebuildable, 请求协议违规 } from './request-invariant.ts'
import { planToolImages, planUserImages } from './tool-images.ts'
import { MAX_COMPACTIONS, compactOnce, keepForBudget, resetMemoryAfterCompaction } from '../session/compaction-policy.ts'
import { preCompactHooksForDecision } from '../hooks/session-hooks.ts'
import type { SummarizeResult } from '../session/compaction.ts'
import { chatMessageChars, contextAnchorTokens, contextThresholdTokens, contextWindowOf, estimateTokens, measureContextTokens } from '../session/context-budget.ts'
export { commitmentReminders } from './reminder-parts.ts'
import { 提醒块 } from './reminder-parts.ts'
import { 扫描文件变动 } from './file-change-reminder.ts'
import { SUMMARY_INSTRUCTION, SUMMARY_WINDOW_SAFETY_TOKENS, extractSummary, 摘要maxTokens } from '../session/compact-prompt.ts'
import { fileHash } from './content-hash.ts'
import {
  cacheBreakStateFor,
  commitPromptFingerprint,
  diffPromptFingerprints,
  expectedDropReason,
  fingerprintPrompt,
  measuredCacheBreak,
  sinceLastAssistantMs,
} from './cache-break.ts'
import { isContextOverflowError, LlmToolArgsError } from '../llm/error-classify.ts'
import { measureSync } from '../perf/slow.ts'
import { withCacheBreakpoint, worthCacheBreakpoint } from '../llm/cache-breakpoint.ts'
import { usageCost } from '../session/pricing.ts'
import { DEFAULT_PLAN_MAX_TURNS, planTurnsSinceEnter } from '../session/scheduler/steps/plan-guard.ts'
import type { ChatMessage, LlmToolDef } from '../llm/client.ts'
import type { Tool } from './tool.ts'
import { assembleSystemPrompt } from './system-prompt.ts'
import { buildContextBlock, contextNotePart, shouldInjectContext, type ContextPart } from './context-block.ts'
import { contextPressureBand, contextPressureEnabled, contextPressurePart } from './context-pressure.ts'
import { nestedDocParts } from './nested-docs.ts'
import { conditionalDocParts } from './project-docs-conditional.ts'
import { backgroundNoticeParts } from './background-notice.ts'
import { backgroundRegistry } from './background.ts'
import { currentHost } from './host-scope.ts'
import { projectDocsDisabled } from './project-docs.ts'
import { memoryContextParts } from './memory-context-parts.ts'
import { ASK_USER_QUESTION, BASH, EDIT, EXIT_PLAN_MODE, GLOB, GREP, LSP, READ_FILE, VERIFY_WORK, WRITE_FILE } from './tools/names.ts'
import { EXTERNAL_HOOKS_SERVICE } from '../hooks/external.ts'
import { POLICY_FACTS_SERVICE, policyContextText, type PolicyFacts } from './policy-facts.ts'
import { 目录还在, 当前工作目录 } from '../session/working-directory.ts'

/**
 * **压缩前的临界预警线**（GitHub issue #2 后半，2026-10-22）：水位超过「压缩阈值 × 这个比例」时，
 * 给模型注入一条可见提醒。取 0.9 的理由：阈值 = 窗口 − 输出预留 − buffer，0.9 处距真正压缩还有
 * 阈值 10% 的余量（128k 窗口下约十几 k），够模型写一轮「把结论落盘」；再早就是狼来了
 * （每轮都提醒等于没提醒），再晚则来不及。
 */
export const CONTEXT_WARN_RATIO = 0.9

/**
 * 预警块的正文。**必须是静态字符串**（不含数字）：注入去重靠逐字相等（`shouldInjectContext`），
 * 一旦把「当前 token 数」写进来，每轮都是一个新块 ⇒ 每轮都注入 ⇒ 缓存前缀每轮重算。
 * 具体数字由 `context/report` 事件报给**宿主**（那是给机器看的），不给模型——模型要的是「该怎么办」。
 */
export const CONTEXT_WARN_BLOCK =
  '[上下文接近上限] 历史很快会被压缩：旧消息将被摘要替换，细节会丢失。'
  + '请立刻把还要用的东西落到外部——把结论、关键文件路径、未完成的待办写进回复或 todo 工具，'
  + '不要让重要状态只存在于对话历史里。'

/** 默认系统指引（core + 行为模块，无 memory/task）——兼容导出（prompt.test 等消费）。 */
export const AGENT_SYSTEM_PROMPT = assembleSystemPrompt({})
/** 组装函数（分层：core + 行为模块 + memory + task）。 */
export { assembleSystemPrompt } from './system-prompt.ts'
export { MEMORY_PROMPT, TODO_PROMPT, GOAL_PROMPT, WORKING_DIRECTORY_PROMPT, PLAN_PROMPT, SUBAGENT_PROMPT, WORKFLOW_PROMPT, COMPUTER_USE_PROMPT, SESSION_SEARCH_PROMPT, SKILL_PROMPT, TEAM_PROMPT, VERIFY_PROMPT, CODE_GRAPH_PROMPT } from './system-prompt.ts'

/**
 * **会话起点根**（`G3-43`）：权限边界、静态 env 节、计划文件目录都按它 —— 就是本次 run 的 `workspace.cwd`。
 * 当前工作目录**不在这里**：它是会话状态（单一来源 = 日志 fold），消费时现取 `当前工作目录(log.state, 根)`。
 */
function 起点根(ctx: StepContext): string | undefined {
  return ctx.workspace?.cwd
}

/**
 * **当前执行目录**（`G3-43`）+ **存活回落**（照 dsh 的 `ensure`）：切过的目录若已被外部删掉，
 * 回**起点根**并**落一条事件**（不是只改内存 —— 否则重放同一份日志折出来的目录跟当时看到的不一样）。
 * 只在「切过」时才做这一次 IO（绝大多数会话一次 stat 都不做）。
 */
async function 当前执行目录(ctx: StepContext, log: EventLog): Promise<string | undefined> {
  const 根 = 起点根(ctx)
  const 当前 = 当前工作目录(log.state, 根)
  if (根 === undefined || 当前 === undefined || 当前 === 根) return 当前
  if (await 目录还在(当前)) return 当前
  await log.append({
    sessionId: log.state.sessionId ?? '', seq: log.nextSeq(), ts: new Date().toISOString(),
    type: 'working-directory/change', cwd: 根,
  })
  return 根
}

export interface RequestStepConfig {
  /**
   * 无 tool_calls（文本出口）时的下一步（缺省 `'end'`）。
   * 装配显式完成契约（spec/a2-plan-goal.md A2b）时指向 `completion-guard`。
   */
  textNext?: string
}

export function createRequestStep(config: RequestStepConfig = {}): Step {
  const textNext = config.textNext ?? 'end'
  return {
    id: 'request',
    run: async (ctx, log: EventLog) => {
      const llm = ctx.llm
      const decision = ctx.decision
      if (!llm || !decision) {
        throw new Error('request step: ctx 缺 llm/decision 装配')
      }
      // 预算计数（spec/budget.md）：本轮即为第 (turns+1) 次 request；token 在拿到 usage 后累计
      if (ctx.budgetState) ctx.budgetState.turns += 1

      const sessionId = log.state.sessionId
      if (!sessionId) throw new Error('request step: 日志无 sessionId（缺 session/created）')

      // 运行中续写消息邮箱（spec/async-subagent.md）：每轮 request 前取一条，append 为 user 消息（中途改方向/补充）。
      // buildMessages 在下方，append 后 fold 态含新消息 → 本轮 request 即发给 LLM。
      const inboxMsg = ctx.messageInbox?.()
      if (inboxMsg) {
        await log.append({
          sessionId,
          seq: log.nextSeq(),
          ts: new Date().toISOString(),
          type: 'message/user',
          content: inboxMsg.content,
          // 投递回执（spec/input-queue.md）：带上它就等于「这条待发项已投递」——缺了会每轮重复送上
          ...(inboxMsg.inboxId !== undefined ? { inboxId: inboxMsg.inboxId } : {}),
        })
      }

      // 从注册表取工具集（scope 可见面）——循环时 LLM 能看上下文
      // **工具组过滤**（`V-07`）：未配置 ⇒ 恒 true（零变化）；配置了 ⇒ 所属组全部未激活的工具不可见。
      // 激活态来自 fold（`log.state.activatedToolGroups`）——与 dispatch 门读同一份。
      const 激活组 = new Set(log.state.activatedToolGroups)
      const 组配置 = ctx.tools?.toolGroups
      const 工具可见 = (name: string): boolean => 组配置 === undefined || 组配置.可见(name, 激活组)
      const toolsList = (ctx.tools?.list() ?? []).filter((t) => 工具可见(t.name))
      // 记忆行为指引（spec/a4-memory.md）：装配 memory capability 时追加
      const hasMemory = toolsList.some((t) => t.capability === 'memory')
      // 待办行为指引（spec/todo.md）：装配 todo capability 时追加
      const hasTodo = toolsList.some((t) => t.capability === 'todo')
      // 目标行为指引（spec/goal.md 主动引导）：装配 goal capability 时追加
      const hasGoal = toolsList.some((t) => t.capability === 'goal')
      // 工作目录行为指引（`G3-43`，spec/session-working-directory.md）：装配 working_directory 时追加
      const hasWorkingDirectory = toolsList.some((t) => t.capability === 'working-directory')
      // 计划模式指引（spec/plan-mode.md 主动引导）：装配 plan capability 时追加
      const hasPlan = toolsList.some((t) => t.capability === 'plan')
      // 子代理行为指引（spec/a3-subagent.md 主动引导）：装配 subagent capability 时追加
      const hasSubagent = toolsList.some((t) => t.capability === 'subagent')
      // workflow 行为指引（spec/workflow.md 主动引导）：装配 workflow capability 时追加
      const hasWorkflow = toolsList.some((t) => t.capability === 'workflow')
      // computer use 行为指引（spec/mcp-client.md 演进节）：装配 cua_driver__* 时追加
      const hasComputerUse = toolsList.some((t) => t.capability === 'computer-use')
      // session_search 行为指引（spec/session-search.md 主动引导）：装配 session-search capability 时追加
      const hasSessionSearch = toolsList.some((t) => t.capability === 'session-search')
      // skill 行为指引（spec/skill.md 主动引导）：装配 skill capability 时追加
      const hasSkill = toolsList.some((t) => t.capability === 'skill')
      // team 行为指引（spec/agent-team.md 主动引导）：装配 team capability 时追加
      const hasTeam = toolsList.some((t) => t.capability === 'team')
      // 提问与澄清指引（spec/ask-user-question.md）：装配 ask_user_question 时追加——
      // 「什么时候不该用它」必须写进静态提示，否则一次对话澄清会被升级成选择题（2026-11-25 现场）。
      const hasAsk = toolsList.some((t) => t.name === ASK_USER_QUESTION)
      // 外部 hook 指引（2026-11-25）：配置了 `hooks.commands` 才会有这个服务（装配层 provide，见 assembly）。
      const hasHooks = ((ctx.decision?.get(EXTERNAL_HOOKS_SERVICE) as readonly unknown[] | undefined)?.length ?? 0) > 0
      // 独立验证指引（spec/a2-plan-goal.md A2b-5）：装配 verify_work 时追加
      const hasVerify = toolsList.some((t) => t.capability === 'verify')
      // 代码结构图指引（spec/code-graph.md 指引层）：装配 repo_graph 时追加——**大项目先建图再查**
      const hasCodeGraph = toolsList.some((t) => t.capability === 'code-graph')
      // 组装静态 system（core + 环境节 + 行为模块 + memory/todo/goal/plan/subagent/workflow/session-search/skill/team）；
      // 会话级指令不进 system（前缀字节稳定）。env 只放会话内不变项（cwd/platform/model/是否 git）；
      // date 会变 → 仍走动态 context 块。hasTool 让「工具选择偏好」按实际在场工具渲染（对齐 dsh）。
      const systemContent = assembleSystemPrompt({
        // 人格核心（人格 Agent）：装配方给了整份身份就替换缺省编程 agent 身份；缺省逐字不变。
        ...(ctx.coreSystem ? { coreSystem: ctx.coreSystem } : {}),
        memory: hasMemory, todo: hasTodo, goal: hasGoal, workingDirectory: hasWorkingDirectory,
        plan: hasPlan, subagent: hasSubagent,
        workflow: hasWorkflow, computerUse: hasComputerUse, sessionSearch: hasSessionSearch, skill: hasSkill, team: hasTeam, verify: hasVerify,
        ask: hasAsk,
        hooks: hasHooks,
        codeGraph: hasCodeGraph,
        hasTool: (name: string) => toolsList.some((t) => t.name === name),
        // 项目规范（AGENTS.md / CLAUDE.md）：装配方读一次传进来（core 不做环境 IO）。
        // 会话内不变 ⇒ 与「环境信息节」同一条判据进静态 system（spec/system-prompt.md 决策 6）。
        ...(ctx.projectDocs ? { projectDocs: ctx.projectDocs } : {}),
        env: {
          // **起点根**（不是当前目录）：环境节的判据是「会话内不变」，切目录会变的那一份走
          // 动态 workspace 块（`G3-43`）——否则每切一次目录静态前缀就整段重算一次。
          ...(起点根(ctx) !== undefined ? { cwd: 起点根(ctx) } : {}),
          ...(ctx.workspace?.gitStatus !== undefined ? { isGit: true } : {}),
          platform: process.platform,
        },
      })
      const systemMessage: ChatMessage = { role: 'system', content: systemContent }
      // `schemas()` 与 `list()` 都来自同一个 ToolRegistry；这里仍按名过滤一次，保证工具组门对
      // **模型面**（发给 LLM 的 schema 数组）本身生效，而不只作用于 list().
      let tools: LlmToolDef[] = (ctx.tools?.schemas() ?? toolsList.map(toolToDef)).filter((t) => 工具可见(t.function.name))
      // kick 轮（spec/plan-mode.md 演进节）：**收走探索工具**——只留 concludesTurn 的工具（exit_plan_mode），
      // 逼模型产出文本/计划。消费即清（只 kick 一轮，下轮满血）。
      if (ctx.planKick) {
        ctx.planKick = false
        const concluding = new Set(toolsList.filter((t) => t.concludesTurn === true).map((t) => t.name))
        if (concluding.size > 0) tools = tools.filter((t) => concluding.has(t.function.name))
      }
      // 把**这一轮真正发出去的 system + 工具面指纹**记一笔（spec/web-ui.md 决策 49 + `spec/llm-transport.md`
      // 演进3「缓存」节）：页面要显示的就该是真的那一份，而不是服务端"按同样输入再算一遍"（第二真相，会漂）。
      // **工具面也要记**（2026-09-21 加，对齐 dsh 的 `EpochHeader` 记 config + schemas）：从前日志只能看出
      // 发了哪份 system、看不出**这次用了哪套工具 schema** ⇒ ①审计缺口（"为什么这轮它没调 X"查不出来）；
      // ②缓存侧没法归因（schema 在 token 流前部，一变就从那里起全失效——现在日志里有指纹，能把
      // cache-read 的下降与它对照）。**放在 kick 收窄之后**：记的是**最终真发出去**那一套。
      // **与上一条不同才记**（内容或工具面任一变化）：同一次 run 里一般不变，逐轮记会把日志灌成几 KB × N。
      // `toolsChars`（2026-10-22 加，`P1-34` 的前提「先量」）：工具定义 JSON 的**字符数**。日志里只有工具名与
      // 指纹，读侧的 token 账因此一直扣不掉工具面那块（`session/token-meter.ts` 头注原来就这么写着）——
      // 而它恰恰是前缀里最大的一块。写侧本来就要序列化一遍算指纹，长度是白拿的；**不记全文**（日志会胖几 KB）。
      const 工具名 = tools.map((t) => t.function.name)
      const 工具JSON = JSON.stringify(tools)
      // 工具面**算进开销的字符数**：与下面 `overheadChars` 用**同一个变量**——空工具面时不发 `tools` 字段，
      // 那 2 个字符（`[]`）两侧都不该算；各写一遍 predicate 迟早有一侧漂（本刀治的就是这种漂）。
      const 工具面字符数 = tools.length > 0 ? 工具JSON.length : 0
      const 工具指纹 = fileHash(工具JSON)
      const 上一条 = (() => {
        const evs = log.snapshot()
        for (let i = evs.length - 1; i >= 0; i -= 1) {
          const e = evs[i] as { type?: string; seq?: number; content?: string; toolsFingerprint?: string }
          if (e.type === 'prompt/system') {
            return { seq: e.seq, content: typeof e.content === 'string' ? e.content : undefined, fingerprint: e.toolsFingerprint }
          }
        }
        return undefined
      })()
      if (上一条?.content !== systemContent || 上一条?.fingerprint !== 工具指纹) {
        await log.append({
          sessionId, seq: log.nextSeq(), ts: new Date().toISOString(),
          type: 'prompt/system', content: systemContent, tools: 工具名, toolsFingerprint: 工具指纹, toolsChars: 工具面字符数,
        })
      }
      // 工具结果的图 → 请求里的图像分片（spec/mcp-client.md 演进节）：每次重建都重算
      // （折态变了、压缩把某些 tool 结果遮蔽了，图也跟着变）。模型没声明视觉 ⇒ 一张都不发，只留说明。
      // 用户自己贴的图（刀72）走同一套口径，但**独立预算**（理由见 `planUserImages` 头注释）。
      const buildMessages = async (): Promise<ChatMessage[]> => {
        const 工具图片 = await planToolImages(log.state, { vision: llm?.supportsVision === true })
        const 用户图片 = await planUserImages(log.state, { vision: llm?.supportsVision === true })
        // 逐轮把**整段历史**投影成 provider 形状 —— 会话一大这就是同步热路径，包进慢操作探针（G8-31）
        return [systemMessage, ...measureSync('foldToLlmMessages', () => foldToLlmMessages(log.state, 工具图片, 用户图片))]
      }
      let chatMessages = await buildMessages()

      // 动态 context 块：**落日志**（spec/system-prompt.md 决策 7）。从前是每轮重建 + 插在「最后一个
      // user 消息之前」——循环内位置稳定（命中 99%），但**跨用户轮新 user 消息一到块就跳位**，位置比上一轮
      // 整段历史还早 ⇒ 前缀从那儿断、上一轮整段历史被重算（实测首请求 87%，会话越长越糟）。
      // 现在：块作为 `context/injected` 事件追加进日志（**整块逐字去重**——相同就不追加），
      // 位置从此固定 ⇒ 请求重新是「日志的纯函数 + 只在尾部追加」。
      // 仍**先于压缩检查**建块：压缩摘要那次调用要发与主请求逐字节相同的消息序列，暖前缀复用才成立。
      const parts: ContextPart[] = []
      // memory autoRecall 的重入安全由 memorySession.injected 去重保证（重跑时 fresh 为空、无副作用）
      {
        if (ctx.date) parts.push({ kind: 'date', text: `当前日期：${ctx.date}` })
        // 技能目录（spec/skill.md 阶段一）：只列 name + description，body 由 skill 工具按需加载。
        // 走动态 context 块（**不进静态 system**——技能随文件变化，静态前缀须字节稳定）。
        if (ctx.skillListing) parts.push({ kind: 'skill', text: ctx.skillListing })
        if (ctx.workspace) {
          const ws: string[] = []
          // 起点根恒定行（会话内不变 ⇒ 块内容不变就不新追块）；**当前目录只在切过时才多一行**
          //（`G3-43`）：内容一变，既有「整块逐字去重」就会把新块追到日志尾部 = 模型可见的通知。
          const 根 = 起点根(ctx)
          const 当前 = await 当前执行目录(ctx, log)
          const 切过 = log.state.workingDirectorySeq !== undefined
          if (根) ws.push(`工作目录：${根}`)
          // 切过的会话**每一条块都带本次切换的 seq**：块的去重是「和最近 5 条相等/为前缀就跳过」，
          // 不带上这个标记，切回**用过的**目录（含「目录没了回根」）会产生与历史相同的块被吞掉，
          // 模型于是仍以为自己在旧目录里（`G3-43` 的「模型可见通知」就断了）。
          if (切过 && 当前 !== undefined) {
            ws.push(`当前工作目录：${当前}（自 seq ${log.state.workingDirectorySeq} 起；相对路径与 bash 按它解析，可及范围仍是上面那个根）`)
          }
          if (ctx.workspace.gitStatus) ws.push(ctx.workspace.gitStatus)
          if (ws.length) parts.push({ kind: 'workspace', text: ws.join('\n') })
        }
        // 权限档 / 沙箱事实（2026-11-25）：装配层 provide 的 service，**每轮现读**（切档立刻生效）。
        const 权限 = ctx.decision?.get(POLICY_FACTS_SERVICE) as (() => PolicyFacts) | undefined
        if (权限 !== undefined) parts.push({ kind: 'policy', text: policyContextText(权限(), ctx.askPermission !== undefined || ctx.askUser !== undefined) })
        /**
         * 子目录规范懒注入（`M-02`，`nested-docs.ts`）：从 fold 态的调用历史推「我刚读过哪些目录」，
         * 把那些目录里的 `AGENTS.md`/`CLAUDE.md` 注入。**只读触发**（`write`/`edit` 不算），
         * 且**不新增状态**——块文本只取决于历史 + 磁盘，稳定 ⇒ 走下面既有的前缀去重。
         *
         * **必须排在记忆块之前**（第三轮独立审查指出）：记忆块的前缀去重不变量依赖
         * 「正文消失 = 尾部缩短 = 仍是前缀」（`memory-context-parts.ts` 文件头）。把会**增长**的
         * 嵌套块放到记忆之后，正文一消失新旧块就不再是前缀关系 ⇒ 白追加一条整块（含几 k 嵌套规范）。
         */
        // 与根规范**同一个开关**：优先用装配方算好的生效值；只有未声明时才落回 process.env
        const 规范关 = ctx.projectDocsDisabled ?? projectDocsDisabled(process.env)
        if (ctx.workspace?.cwd !== undefined && !规范关) {
          const 调用们 = [...log.state.toolCalls.values()]
          parts.push(...nestedDocParts({
            cwd: ctx.workspace.cwd,
            calls: 调用们,
            // 相对路径只在「没切过目录」时才按根解析。判据是 **seq 有没有出现过**（切过就跳过），
            // 不是「当前值是否等于根」——后者在 `working_directory reset` 之后会被误判成没切过。
            ...(log.state.workingDirectorySeq !== undefined ? { 切过目录: true } : {}),
          }))
          // 条件规则（spec/project-docs.md 决策 9）：按**读写触碰**的路径匹配 frontmatter `paths`。
          // 与嵌套规范同处动态块、排在记忆之前（同一套前缀去重不变量）。
          parts.push(...conditionalDocParts({
            cwd: ctx.workspace.cwd,
            calls: 调用们,
            ...(ctx.projectDocsExcludes !== undefined ? { excludes: ctx.projectDocsExcludes } : {}),
            ...(log.state.workingDirectorySeq !== undefined ? { 切过目录: true } : {}),
          }))
        }
      // 记忆块（正文 top-N + 常驻索引）整段在 `memory-context-parts.ts`——request-step 顶在 800 行硬线上，
      // 而「这一轮给模型看哪些记忆」本来就是一个内聚单元。重入安全由 `memorySession.injected` 去重保证。
      // **顺序**：排在子目录规范之后（记忆块的前缀去重不变量要求「后面那块的尾部会缩短」，嵌套块会增长）。
      parts.push(...memoryContextParts(ctx, log.state.messages))
      /**
       * 后台任务完成通知（`N-01`，`background-notice.ts`）：任务在**两次请求之间**结束时，这里注入一条
       * 完成通知（只一次、只发给本会话）。为什么放在请求边界：模型下一轮自然看到，省掉一次 `task_list` 往返。
       *
       * **排在记忆块之后**（第一轮审查 P2）：记忆块的前缀去重不变量是「后块尾部会缩短」；通知是**偶发**的，
       * 放它前面会让记忆块从「有通知」回到「没通知」时不再是前缀 ⇒ 白追加一条并断一次暖前缀。
       */
      const 后台通知 = backgroundNoticeParts({
        tasks: backgroundRegistry().list({ ...(currentHost() === undefined ? {} : { owner: currentHost() }) }),
        sessionId: log.state.sessionId,
        ...(currentHost() === undefined ? {} : { owner: currentHost() }),
      })
      parts.push(...后台通知)
        if (ctx.extraSystem && ctx.extraSystem.trim() !== '') parts.push(contextNotePart(ctx.extraSystem))
        // 计划模式 + 目标（spec/plan-mode.md + spec/goal.md）：走动态 context 块，不进静态 system（前缀字节稳定）
if (log.state.planMode) {
          // 实时预算（spec/plan-mode.md 演进节「指引层」）：轮数从事件日志算（planTurnsSinceEnter 单一来源，
          // 与 plan-guard 的止损判据同源）。探针 3 证据：模型无视两条一次性提醒 → 每轮可见的消耗更显眼。
          const planTurns = planTurnsSinceEnter(log.snapshot(), true)
          // 计划文件（spec/plan-mode.md 演进节）：plan 模式下**唯一**可写对象——上游的收敛机制。
          // 路径由装配方给的 cwd 推导；拿不到 cwd 就不提（不给模型指不存在的路径）。
          // agent 面路径统一 POSIX 形态（与 grep-glob/read 的既有约定一致）：
          // `join()` 在 Windows 给反斜杠，模型看到的路径会与其它工具的回显不一致
          const planFile = ctx.workspace?.cwd
            ? join(起点根(ctx) ?? ctx.workspace.cwd, '.daluo', 'plans', `${log.state.sessionId ?? 'session'}.md`).replaceAll('\\', '/')
            : undefined
          parts.push({
            kind: 'plan-mode',
            text: `当前处于计划模式：只读探索（${READ_FILE}/${GREP}/${GLOB}/${LSP}），不写文件不改代码。`
              + (planFile
                ? `\n**计划文件**：${planFile} —— 这是计划模式里你**唯一能写**的文件。把计划**增量**写进去`
                  + `（想到一段就写一段，可反复 ${EDIT} 补齐），写完用 ${EXIT_PLAN_MODE} 提交。`
                : '')
              + `\n已探索 ${planTurns} 轮（上限 ${DEFAULT_PLAN_MAX_TURNS}）——信息够支撑计划就立刻 ${EXIT_PLAN_MODE} 提交`
              + `（含：改哪些文件 / 分几步 / 怎么验证 / 风险）；超限会被停掉且拿不到计划。`,
          })
        }
        if (log.state.goal) parts.push({ kind: 'goal', text: `当前目标：${log.state.goal.objective}（状态 ${log.state.goal.status}${log.state.goal.criteria ? `，完成判据：${log.state.goal.criteria}` : ''}）` })
      }
      // 重复工具调用提醒 + 承诺账本：自包含块在 `reminder-parts.ts`（本文件贴着 800 行硬线）。
      const reminderParts: ContextPart[] = 提醒块(ctx, log)
      // **外部文件改动**（issue #90，spec/file-change-reminder.md）：完整读过的文件被外部改了，
      // 下一轮主动告知（不等写的时候才被 mtime 门拒一次）；报过即刷新基线，随后 edit 不会被陈旧门拒。
      if (ctx.fileState !== undefined) {
        for (const 提醒 of await 扫描文件变动({ state: ctx.fileState })) parts.push({ kind: 'file-change', text: 提醒 })
      }
      const block = buildContextBlock([...parts, ...reminderParts])
      if (block !== undefined) {
        // 去重：与 fold 态里**最近 K 条** source='context' 的消息逐字比对（`shouldInjectContext`）。
        // **为什么不是「只比最后一条」**（2026-09-22 自审轻项）：提醒进出会让块在 `A+提醒` 与 `A`
        // 之间来回 ⇒ 每次都追加一条、**前缀从该点起重算**（缓存白炸一次）。看窗口内的任何一条即可。
        const 历史 = log.state.messages
          .filter((m) => m.role === 'user' && m.source === 'context')
          .map((m) => (m as { content: string }).content)
        if (shouldInjectContext(历史, block)) {
          await log.append({
            sessionId: log.state.sessionId ?? '',
            seq: log.nextSeq(),
            ts: new Date().toISOString(),
            type: 'context/injected',
            content: block,
          })
        }
      }
      /**
       * **上下文压力档位**（`V-02`，spec/system-prompt.md 演进「上下文压力档位」）——**独立小事件**，
       * 不并进主 parts 块（P1 审查修复）：主块是 date/skill/workspace/记忆的合成体，把压力并进去，
       * 跨 60→80 时新块与旧块不是前缀关系 ⇒ 会**整段重新追加**（静态块每跨一档重发一次，最多 3 次）。
       * 独立事件只有档位+建议几十字，跨档的增量就真的只是这几十字。
       *
       * 口径与发送前压缩**同一套**：`measureContextTokens().promptTokens`（历史 + 静态 system + 工具定义）
       * 比 `contextThresholdTokens`。没给 `compactBudget` = 窗口未知 ⇒ 零注入（不拿缺省窗口编档位）。
       * 开关**先校验**（坏值一律 fail loud），与有没有预算无关。
       */
      const 压力开着 = contextPressureEnabled(process.env)
      if (压力开着 && ctx.compactBudget !== undefined) {
        const 压力预算 = ctx.compactBudget
        const 首条系统 = chatMessages[0]
        const systemChars = 首条系统?.role === 'system' && typeof 首条系统.content === 'string' ? 首条系统.content.length : 0
        const 压力锚点 = contextAnchorTokens(log.snapshot())
        const 压力账 = measureContextTokens({
          messages: chatMessages,
          ...(压力锚点 === undefined ? {} : { lastPromptTokens: 压力锚点 }),
          // 开销字符 = 静态 system + 工具定义 JSON（与下面发送前预算那段同一算式）
          overheadChars: systemChars + 工具面字符数,
          estimateChars: (chars) => (ctx.tokenEstimator ? ctx.tokenEstimator.estimateChars(chars) : estimateTokens(chars)),
        })
        const 压力档 = contextPressureBand(压力账.promptTokens, contextThresholdTokens(压力预算))
        if (压力档 !== undefined) {
          const 压力块 = buildContextBlock([contextPressurePart(压力档, contextThresholdTokens(压力预算))])
          if (压力块 !== undefined) {
            // 去重沿用既有逐字窗口（同一档+同一阈值 ⇒ 同文本 ⇒ 不重复追加）
            const 历史 = log.state.messages
              .filter((m) => m.role === 'user' && m.source === 'context')
              .map((m) => (m as { content: string }).content)
            if (shouldInjectContext(历史, 压力块)) {
              await log.append({
                sessionId: log.state.sessionId ?? '',
                seq: log.nextSeq(),
                ts: new Date().toISOString(),
                type: 'context/injected',
                content: 压力块,
              })
            }
          }
        }
      }
      // 无论追加与否都从日志重建一次：追加了就是「块进历史」，没追加就是原样（幂等）。
      chatMessages = await buildMessages()

      // 发送前上下文预算（spec/compaction.md 演进）：按 token 估算超阈值 → compact 再重建再发。
      // breaker 上限 3（防连续压缩死循环）；enableLlmSummary 用 llm+9 段模板摘要，否则规则摘要兜底。
      const budget = ctx.compactBudget
      // 本轮（这次请求之前）压了几次——`context/report` 要如实报出去：压过的水位不能与上一行直接比
      // （历史刚被重写）。声明在 if 外就是为了让报告那段读得到。
      let 本轮压缩数 = 0
      /**
       * 发送前的**历史口径** token 数（issue #43）：`measureContextTokens` 的账，**与 `threshold` 同源同刻**。
       * `context/report.tokens` 是 provider 的**整请求** `promptTokens`（含静态 system + 工具定义），
       * 两者常年差一个静态开销（实测 6k–30k）——同一行里并排展示时读者会以为它们是同一把尺子。
       * 声明在 if 外：报告那段（预算块之后）要读它；没有预算就没有账，那时也不带这个字段。
       */
      let 历史tokens: number | undefined
      if (budget && llm) {
        const threshold = contextThresholdTokens(budget)
        const estTokens = (chars: number): number =>
          ctx.tokenEstimator ? ctx.tokenEstimator.estimateChars(chars) : estimateTokens(chars)
        let compacted = 0
        let summarize: (() => Promise<string | SummarizeResult>) | undefined
        if (budget.enableLlmSummary) {
          summarize = async () => {
            // **复用暖前缀**（spec/llm-transport.md 缓存节 + spec/compaction.md 演进）：把与主请求
            // **逐字节相同**的消息序列再发一次（含静态 system、动态 context 块、全部工具往返），只在
            // 尾部追加一条摘要指令 ⇒ provider 的前缀缓存命中几乎全部输入。
            // 旧写法（另拼 system + 把历史拍平）必然 0 命中，而压缩恰在「上下文最贵」时触发。
            // **tools 也必须照传**（schema 在 token 流前部，变了就从那里起全失效）；`toolChoice: 'none'`
            // 把「不许调用工具」变成**结构化**约束——此前只靠指令，真调了 ⇒ 正文拿不到 ⇒ 回落
            // ruleSummary（compactSession 既有兜底），**降级路径被当成正常路径**（spec/llm-transport.md
            // 「请求体生成参数」演进节，G7-03）。摘要**不**设 max_tokens：截断同样会把它逼回 ruleSummary。
            // 压缩摘要也要能被中断打断（同 auto-memory：中途调用不该"停不下来"）
            // **max_tokens 按剩余窗口夹紧**（2026-10-31，上游 kimi `68a283894`）：此前一律不传
            // （旧决策：怕截断把关键路径逼回 ruleSummary）。但它漏了另一头：接近窗口上限时 provider
            // 默认上限可能**超过剩余上下文** ⇒ 400 ⇒ 静默回落规则摘要（恰在最需要智能摘要时降级，
            // 还白付一次请求）。两段式：剩余充裕 ⇒ 仍不设上限（旧决策逐字保留）；窄于 8K ⇒ 夹到剩余；
            // 连一次像样的摘要都放不下 ⇒ **别发**（直接走 compactSession 的规则兜底 + 降级出声）。
            const 窗口 = budget.contextWindowTokens
            const 剩余窗口 = 窗口 === undefined
              ? undefined
              : 窗口 - estTokens(chatMessages.reduce((n, m) => n + chatMessageChars(m), 0) + SUMMARY_INSTRUCTION.length + 工具面字符数) - SUMMARY_WINDOW_SAFETY_TOKENS
            const maxTokens = 剩余窗口 === undefined ? undefined : 摘要maxTokens(剩余窗口)
            if (maxTokens === 0) {
              throw new Error(`剩余上下文不足以生成语义摘要（剩余约 ${剩余窗口} token）——改走规则摘要`)
            }
            const res = await llm.complete(
              [...chatMessages, { role: 'user', content: SUMMARY_INSTRUCTION }],
              {
                model: llm.model,
                toolChoice: 'none',
                ...(tools.length > 0 ? { tools } : {}),
                // 只在窄窗口带（`undefined` = 正常路径，与改动前逐字相同）
                ...(maxTokens !== undefined ? { maxTokens } : {}),
                ...(ctx.signal ? { signal: ctx.signal } : {}),
              },
            )
            // 摘要那次调用的**账**（2026-10-31，spec/session-event.md 演进节）：带上 usage + 实际模型，
            // 由 `compactSession` 落进 `compaction/summary`（缺省 = provider 没回，不补零）
            return {
              summary: extractSummary(res.content),
              ...(res.usage !== undefined ? { usage: res.usage } : {}),
              ...(res.servedModel !== undefined ? { model: res.servedModel } : {}),
            }
          }
        }
        // 上下文账**来源分级**（G1-26）：provider 实测 usage 当锚点 > 字符估算。
        // 锚点由 `contextAnchorTokens` 从日志算（**只认最后一次压缩之后**的 usage——压缩改写历史头，
        // 之前的锚点不再对应当前投影）。循环里每次重算：压缩刚落的那条事件会让老锚点自动作废，
        // 不需要（也不该）靠一句手工作废——手工作废没有判据钉，而它「看起来」的效果还能被 reclaim 闸的
        // break 冒充（2026-09-21 自审实测：删掉那行，E2E 判据照样绿）。判据在 `context-budget` 的单测里。
        let 锚点 = contextAnchorTokens(log.snapshot())
        // 开销字符 = 静态 system + 工具定义 JSON（`promptTokens` 含它们；`P1-d` 起阈值比的就是整请求估算）
        const 首条 = chatMessages[0]
        const systemChars = 首条?.role === 'system' && typeof 首条.content === 'string' ? 首条.content.length : 0
        const overheadChars = systemChars + 工具面字符数
        const 账 = (): ReturnType<typeof measureContextTokens> =>
          measureContextTokens({
            messages: chatMessages,
            ...(锚点 === undefined ? {} : { lastPromptTokens: 锚点 }),
            overheadChars,
            estimateChars: estTokens,
          })
        let account = 账()
        // **临界预警**（issue #2 后半）：快到阈值时让**模型**知道「历史要被压缩了，快把结论落盘」。
        // 此前压缩对模型和宿主都是静默的——模型只会看到历史突然变短，然后重复读同样的文件。
        // 注入走既有 `context/injected` 通道（模型可见 + 落日志，spec/system-prompt.md 决策 7），
        // 并用 `shouldInjectContext` 去重（静态文案 ⇒ 一次 run 内只注入一次，压缩后历史被重写也仍去重，
        // 这是**有意**的保守：宁可少提醒一次，也不要把预警变成每轮重写前缀的噪声源）。
        // **阈值比整请求估算**（`P1-d`）：历史 + 静态 system + 工具定义——窗口是模型的窗口，
        // 静态开销同样吃它。（``account.promptTokens``；`account.tokens` 仍是历史口径，见 issue #43。）
        if (account.promptTokens > threshold * CONTEXT_WARN_RATIO) {
          const 历史 = log.state.messages
            .filter((m) => m.role === 'user' && m.source === 'context')
            .map((m) => (m as { content: string }).content)
          if (shouldInjectContext(历史, CONTEXT_WARN_BLOCK)) {
            await log.append({
              sessionId: log.state.sessionId ?? '',
              seq: log.nextSeq(),
              ts: new Date().toISOString(),
              type: 'context/injected',
              content: CONTEXT_WARN_BLOCK,
            })
            chatMessages = await buildMessages()
            account = 账()
          }
        }
        while (compacted < MAX_COMPACTIONS && account.promptTokens > threshold) {
          // reclaim 闸（G1-32）：候选回收不够时**不提交**（历史原样保留、等下个边界）——
          // 省几百 token 却炸掉热前缀是负收益。没提交就**别再压**：同一份历史再压一次只会得到同一结论，
          // 而每轮重复调用还会白烧摘要那次 LLM 调用。
          await preCompactHooksForDecision({
            decision: ctx.decision,
            log,
            sessionId: log.state.sessionId ?? '',
            cwd: ctx.workspace?.cwd ?? '',
            info: { attempt: compacted + 1, keepMessages: keepForBudget(budget.keepMessages) },
          })
          const verdict = await compactOnce(log, {
            // 重注的可及根（issue #51）：工作区边界 = policy 的 cwd 同源；没有 workspace 快照就不重注（fail-closed）
            ...(ctx.workspace?.cwd === undefined ? {} : { cwd: ctx.workspace.cwd }),
            keepMessages: keepForBudget(budget.keepMessages),
            // token 预算（`G1-53`）：条数是条数、预算是预算 —— 两者取小，防「一条大 tool result 顶满保留窗口」
            ...(budget.keepTokens === undefined ? {} : { keepTokens: budget.keepTokens }),
            summarize,
          })
          if (!verdict.committed) break
          compacted += 1
          // 压缩后重建（含摘要 + 保留窗口）：块已在日志里（追加在尾部、压缩不遮蔽它）⇒ 直接重建即可，
          // 不再"补回" —— 这正是决策 7 换来的性质（块是历史的一部分，位置不随轮次漂）。
          chatMessages = await buildMessages()
          // 重算：刚落的 `compaction/summary` 会让压缩前的锚点作废（规则在 `contextAnchorTokens` 里）
          锚点 = contextAnchorTokens(log.snapshot())
          account = 账()
        }
        // compaction 后重置自动记忆去重/会话预算（对齐 claudecode：压缩清场后可再 surface）
        if (compacted > 0) resetMemoryAfterCompaction(ctx.memorySession)
        本轮压缩数 = compacted
        // 账的最终值 = **这次请求真正携带的历史**（压缩/预警注入都落定之后的最后一次重算）
        历史tokens = account.tokens
      }

      // 动态上下文块**不在这一步就地注入**（旧写法「纯进程内、前置到当前 user turn」已随决策 7 撤掉）：
      // 它是日志里的 `context/injected` 事件（spec/system-prompt.md 决策 7），位置固定、随 fold 出现在
      // chatMessages 里 —— 这也正是下面那条严格比对能成立的前提。
      // **请求内容从这里起只认 `request`**（决策点派发后的那一份）：`chatMessages` 是派发**前**的投影，
      // 派发之后还用它就是「插件改的东西静默丢弃」——改 `model` 生效、改 `messages` 不生效，
      // 而两处代码长得一模一样，这种半生效最难发现（`G1-04` 自审 M1 的真因，判据见
      // `test/session/extension-surface.test.ts`）。
      const pending = { messages: chatMessages, model: llm.model }
      const dispatched = dispatchRequestPoint(decision, pending)
      const request = dispatched
      // **缓存断裂归因**（spec/llm-transport.md 演进「断裂归因」，G1-04）：位置在这里是有讲究的——
      // ① 必须在**决策点派发之后**、且读**派发后的那一份**（`request.messages` / `request.model`）：
      //    插件可以改 messages/model，而 transport 还会因 capacity 错逐模型 fallback 重发
      //    ⇒ 「声明的」不等于「真发出去的」，指纹取错一份就归错了因（`G1-04` 自审 M1）；
      // ② 必须在**压缩之后**算：压缩本身就是一次「历史被重写」，那正是要归因的事之一；
      // ③ 一个字都不改 `request.messages`/`tools`/`systemContent`（判据：请求体与声明逐字相同）。
      // 指纹要把**整段历史** stringify 一遍（逐轮同步跑）——同属慢操作探针的观测面（G8-31）
      const fingerprint = measureSync('fingerprintPrompt', () =>
        fingerprintPrompt({ system: systemContent, tools, model: request.model, messages: request.messages }),
      )
      // **先量后解释**（G1-54）：这里只算「相对上一轮指纹差在哪」并**攒着**，不落事件、**也不写基线** ——
      // 指纹变了不等于缓存断了（改的部分可能落在新分块里、服务端照样全命中）；而「攒着的差异」
      // 只有在真拿到响应之后（`measuredCacheBreak` 有数可用）才成为解释，见下面 usage 那一段。
      const 缓存态 = cacheBreakStateFor(sessionId)
      const 待解释 = 缓存态 === undefined ? [] : diffPromptFingerprints(缓存态.fingerprint, fingerprint).findings
      // 无基线 ⇒ 这一轮**归因不了**（进程首轮 / 被 fan-out 挤掉 / 上一轮没回 cachedTokens）。落一位标记：
      // 缺了它，「归因过、结论是没断」与「根本没归因」在日志里逐字相同（`G1-04` 自审 M5）。
      const 未归因 = 缓存态?.prevCacheRead === undefined ? { cacheUnattributed: true as const } : {}
      const 距上条assistantMs = sinceLastAssistantMs(log.snapshot(), Date.now())

      // 请求不变式检查（spec/llm-transport.md 演进3；对齐 dsh `agent-loop/src/invariant.ts`）。
      // 拿一份**全新 restore 的日志**独立重建，与**真发出去的那一份**逐条比 —— 让活跃内存态
      // 不能给自己背书（此前的缓存判据全是「按同一份状态再算一遍」，对「状态被就地改过」不敏感）。
      // ① **严格比对、不剥动态上下文块**：决策 7 之后块本身也在日志里（`context/injected`）⇒
      //    重建结果里有它（这正是决策 7 换来的性质之一）；
      // ② `slice(1)` 去掉静态 system —— 它不在 fold 投影里，走 `prompt/system` 事件；
      // ③ **缺省关**（`DALUO_INVARIANTS=1` 开）：一次检查 = 一次全量 JSONL IO/每请求。
      // ④ 位置在下面那个 `try` **之外** ⇒ `on/error` 决策点吞不掉它（对齐 dsh 那条「防短路监听器
      //    把检查静音」的 `prepend`）：这是硬信号，不许被插件降级成静默。
      if (ctx.invariants === true) {
        await assertRequestRebuildable({
          file: log.file,
          sent: request.messages.slice(1),
          vision: llm.supportsVision === true,
        })
      }

      // LLM 调用错误经 on/error 决策点（plugin 可拦/改/吞）——spec/scheduler.md §5 + decision-points
      // **显式缓存断点**（`G1-03`，`spec/llm-transport.md` 演进「显式断点」）：只装饰**发出去的那一份**
      // —— 不进指纹、不进日志、不进 fold（否则每轮指纹都变，断裂归因会天天报假阳）。
      // 两档门：① 宿主显式开（缺省关：只有 Anthropic 系要断点）；② 前缀够大到值得挂（<1024 挂它没意义）。
      const 带断点 =
        ctx.cacheBreakpoints === true &&
        worthCacheBreakpoint(
          estimateTokens(request.messages.reduce((n, m) => n + chatMessageChars(m), 0) + (tools.length > 0 ? JSON.stringify(tools).length : 0)),
        )
      /**
       * **协议自证**（`G2-64`）：每条 `tool_call` 都要有 tool 结果（投影层会给断头调用补一条如实说明）、
       * 不能有孤儿 tool 消息、首条必须是 system。**与上面那条不同：这条不做任何 IO**（纯 O(n) 扫描）
       * ⇒ **每请求都跑**。违反它的代价是 **provider 直接 400**（那一段对话再也发不出去，
       * 用户只看到一句莫名其妙的协议错误），而检查的代价可以忽略。
       *
       * 查的是**派发后**那一份：插件改了 messages 之后，要按**改后的形状**自证——
       * 按原件自证等于既没拦住插件的破坏、又对原件做了无用检查。
       */
      const 协议违规 = 请求协议违规(request.messages)
      if (协议违规 !== undefined) throw new Error(`请求协议自证失败（形状违反 provider 协议）：${协议违规}`)
      const 发送消息 = 带断点 ? withCacheBreakpoint(request.messages) : request.messages
      /**
       * 本轮请求的**墙钟起点**（GitHub issue #9）：从这里到「拿到完整响应」的毫秒数落进
       * `message/assistant.durationMs`。口径：**含**进程内重试与流式聚合，**不含**工具执行、
       * 也不含上面那些本地步骤（压缩/指纹/契约检查）——宿主问的是「慢在模型还是慢在工具」。
       */
      const 请求起 = Date.now()
      /** 拿到响应的那一刻扣一次（`try` 内赋值、`try` 外的 emit 读它 ⇒ 声明在这里）。 */
      let 请求耗时Ms = 0
      /**
       * **当轮真发出去的那个模型**（唯一真源 = transport 回的 `servedModel`）：请求方声明的
       * `request.model` 只是「要发哪个」，capacity 错后 `withModelFallback` 会换成链上的另一个。
       * 日志模型身份 / 成本计价 / 断裂归因**三处共用这一个变量**——三处各写一份就会各自漂
       * （2026-10-23 之前它们都按声明值记，fallback 一发生就全都记错）。
       * 声明在 `try` 之外：成功路径（`try` 之后的 emit）也要用它。
       */
      let 实际模型 = request.model
      let response
      try {
        // 流式渲染路径（B2）：ctx.useStream → completeStream 逐块聚合 + onDelta 实时外发 assistant 文本；
        // 否则非流式 complete。两者返回同形 LlmResponse（含 tool_calls 聚合），事件落盘一致。
        if (ctx.useStream && typeof llm.completeStream === 'function') {
          response = await llm.completeStream(发送消息, {
            model: request.model,
            ...(tools.length > 0 ? { tools } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
            onDelta: (d) => {
              ctx.onModelDelta?.({ kind: d.kind, text: d.text }) // 正文与思维链**同一条通道**（kind 在载荷里）
            },
          })
        } else {
          response = await llm.complete(发送消息, {
            model: request.model,
            ...(tools.length > 0 ? { tools } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          })
        }
        // 耗时结算紧跟「拿到响应」之后：中间那些 append/累计也算进来就不是「模型有多慢」了
        请求耗时Ms = Date.now() - 请求起
        实际模型 = response.servedModel ?? request.model
        // 预算：真实 usage 累计（spec/budget.md；与下面的估算器校准同源于 response.usage）
        if (ctx.budgetState && response.usage) {
          ctx.budgetState.tokens += response.usage.promptTokens + response.usage.completionTokens
          // 缓存可观测性（spec/llm-transport.md 演进3）：**只累计、不改预算口径**——
          // 预算仍按全价算（保守），这两项只在撞预算时告诉用户「有多少其实是缓存命中」。
          ctx.budgetState.promptTokens = (ctx.budgetState.promptTokens ?? 0) + response.usage.promptTokens
          if (response.usage.cachedTokens !== undefined) {
            ctx.budgetState.cachedTokens = (ctx.budgetState.cachedTokens ?? 0) + response.usage.cachedTokens
          }
          // 成本累计（spec/budget.md 演进 / G7-31）：与上面的 token 累计**同一处、同一份真 usage**。
          // 只有配了定价表且**这个模型有价**才算；**设了 `maxCost` 时**装配期已按整条 chain（含 fallback）
          // 校验过定价（见 runner）——所以「有上限却恒 0」不会发生；没设上限时中途撞上无价模型则如实不计
          // （账上由 `pricing.ts` 的 `unpriced` 标注，`daluo usage` 印「未定价 N 轮」，边界见 spec）。
          // **按实际模型定价**（不是声明的那个）：A 无价、fallback 到有价的 B 时，按 A 查会把这一轮
          // 记成「不计成本」；反过来 A 有价、B 无价则会把 B 的账按 A 的单价算 —— 两种都是错账。
          const price = ctx.pricing?.models[实际模型]
          if (price !== undefined) {
            ctx.budgetState.cost = (ctx.budgetState.cost ?? 0) + usageCost(price, response.usage)
            ctx.budgetState.costCurrency = ctx.pricing?.currency
          }
        }
        // 缓存断裂归因（G1-54/55/56）：**实测**命中真降才算断裂，指纹只当解释；紧随其后的
        // 压缩/回收是「我们自己造的下降」，如实标 `expected`（不是故障，但不能不说）。
        const 实测 = measuredCacheBreak(缓存态?.prevCacheRead, response.usage?.cachedTokens)
        if (实测 !== undefined) {
          const 预期 = expectedDropReason(log.snapshot())
          // **transport 可能换过模型**（capacity 429/529 ⇒ 逐模型 fallback 重发）：那也是一次
          // 「暖前缀不复用」，而且是最容易漏的一维——请求方声明的 model 与真发出去的 model 不同，
          // 光看上面那份指纹永远看不出来（`servedModel` 是 transport 自己报的唯一真源）。
          const 换过模型 =
            实际模型 !== request.model
              ? [{ field: 'model' as const, before: request.model, after: 实际模型, detail: 'capacity 错后 transport 逐模型重发，真发出去的是这个' }]
              : []
          await log.append({
            sessionId,
            seq: log.nextSeq(),
            ts: new Date().toISOString(),
            type: 'prompt/cache-break',
            // 事件里带 `ignorable: true`（纯遥测，不进 fold）：旧版读到它跳过即可（spec/session-lifecycle.md）
            ignorable: true,
            findings: [...待解释, ...换过模型],
            measured: 实测,
            ...(距上条assistantMs === undefined ? {} : { sinceLastAssistantMs: 距上条assistantMs }),
            ...(预期 === undefined ? {} : { expected: true, expectedReason: 预期 }),
            ...(上一条?.seq === undefined ? {} : { prevSystemSeq: 上一条.seq }),
          })
        }
        // **基线只在这里提交**（`G1-04` 自审 M4）：请求没发出去（插件抛错）、被 abort、或没拿到响应
        // 的那一轮**不写基线** —— 否则下一轮是跟「一个没发出去的请求」比，归因对象错位。
        // 指纹与命中由同一次提交更新 ⇒ 两个维度同源（都来自「上一次拿到实测的请求」）。
        commitPromptFingerprint(sessionId, fingerprint, response.usage?.cachedTokens)

        // **每次请求报一行水位**（GitHub issue #2 后半，`spec/cli-structured-output.md`）：
        // 流式/结构化档下这一行就是宿主在 run 中途能拿到的唯一水位读数。三个数各有单一来源
        // （见 schema 上那段注释），这里**不做任何新计算**——`tokens` 直接用 provider 回的实测值。
        // `historyTokens`（issue #43）是**另一把尺子**：与 `threshold` 同源的历史口径，见上面那个变量。
        // 实测 usage 外发（2026-11-25）：子运行用它把 token 账带回宿主的活动面板。
        // 与下面那条 `context/report` 同一份 `response.usage`，不再各算一遍。
        if (response.usage !== undefined) {
          ctx.onUsage?.({
            promptTokens: response.usage.promptTokens,
            completionTokens: response.usage.completionTokens,
            ...(response.usage.cachedTokens !== undefined ? { cachedTokens: response.usage.cachedTokens } : {}),
          })
        }
        if (response.usage !== undefined) {
          const 预算 = ctx.compactBudget
          await log.append({
            sessionId,
            seq: log.nextSeq(),
            ts: new Date().toISOString(),
            type: 'context/report',
            // 纯遥测（不进 fold）⇒ 旧版跳过即可，不必抬日志格式版本头
            ignorable: true,
            tokens: response.usage.promptTokens,
            ...(历史tokens === undefined ? {} : { historyTokens: 历史tokens }),
            ...(预算 === undefined
              ? {}
              : { window: contextWindowOf(预算), threshold: contextThresholdTokens(预算) }),
            ...(本轮压缩数 > 0 ? { compactions: 本轮压缩数 } : {}),
          })
        }

        // token 自校准：实测 usage.promptTokens ÷ 本轮发送字符 → 更新下一轮阈值估算
        if (ctx.tokenEstimator && response.usage?.promptTokens) {
          const chars = request.messages.reduce((s, m) => s + chatMessageChars(m), 0)
          ctx.tokenEstimator.observe(chars, response.usage.promptTokens)
        }
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error))
        // 外部 abort（子代理 stop 真 abort）→ 静默结束（不落错误事件、不触发 overflow/error 自愈）。
        if (ctx.signal?.aborted) {
          return { next: 'end', reason: 'aborted' }
        }
        // 内置溢出恢复（spec/scheduler.md 决策 3 + overflow.ts 演进）：context-length 类 400 →
        // 置 ctx.overflow 信号 + outcome 路由 detect-overflow step（本 step 只路由不自己 compact，
        // 恢复动作在 detect-overflow → compact step）。绕开 on/error（内置自愈机制，plugin 不该拦）。
        if (isContextOverflowError(err)) {
          ctx.overflow = { triggered: true }
          return { next: 'detect-overflow', reason: 'context-overflow' }
        }
        const disposition = dispatchErrorPoint(decision, err)
        if (disposition.kind === 'handled') {
          // plugin 吞错（已自处理）——本 request 无产物，结束本轮
          return { next: 'end', reason: 'error-handled' }
        }
        throw err // propagate（默认）→ 上抛
      }

      const seq = log.nextSeq()
      const ts = new Date().toISOString()
      if (response.tool_calls && response.tool_calls.length > 0) {
        // LLM 要求调工具 → append assistant（**文本块 + tool-call 块**）→ 去 tool-dispatch
        // arguments 非 JSON = LLM 上游异常 → fail loud（不 append 坏 tool-call 污染会话真相）
        //
        // 文本块为什么必须记（2026-09-15 修）：同一轮里模型常先写一句（「我先查一下」），
        // 此前只记 tool-call 块 → ①重放看不到它当时的判断；②对**验证者**是真坑——它若把
        // `VERDICT:` 写在还要继续调工具的那一轮，这句话到不了 verify_work（完成门判 inconclusive，
        // 而模型以为自己已给结论）。下游本就准备好了：`to-llm.ts` 一直是 `content: text || null` + tool_calls。
        const toolCallParts = response.tool_calls.map((tc) => {
          let input: unknown
          try {
            input = JSON.parse(tc.arguments)
          } catch {
            // **类型化的抛法**（GitHub issue #5）：普通 Error 会被 classifyLlmError 兜底成 network（可重试）、
            // 再被 CLI 归成 unknown（`retryable: false`）—— 两条都不对。宿主据此只能正则 detail 猜。
            // 参数原文**截断**再进 message：真实事故里它是 600+ 字中文长句，整段塞进错误会淹没终端与日志。
            const 原文 = tc.arguments.length > 200
              ? `${tc.arguments.slice(0, 200)}…（共 ${tc.arguments.length} 字符）`
              : tc.arguments
            // `finish_reason` 一并带上（issue #9）：`length` 说明这次输出**是被 max_tokens 截断的**，
            // 那是「重采样还会截断」，与 model-output 的「重采样大概率就好」是两种处置（见 error-classify）。
            throw new LlmToolArgsError(
              `request step: tool_calls arguments 非 JSON（name=${tc.name}）：${原文}`,
              tc.name,
              response.finishReason === '' ? undefined : response.finishReason,
            )
          }
          // **工具名归一（T-05）**：模型可能带着别的 harness 的写法（`Read`/`Bash`/`Task`/`TodoWrite`）。
          // 精确名 → 旧名 → 跨 harness 别名 → 大小写不敏感且**唯一**命中；歧义/未知一律保留原名，
          // 让 dispatch 落「未注册工具」并给出可用清单——**不猜**（猜错会静默执行另一把工具）。
          // 归一后的规范名进日志（下游按名比对的子系统才一致），原始拼写留在 `rawToolName` 供追查。
          const 规范名 = ctx.tools?.resolveName(tc.name)
          const 归一 = 规范名 !== undefined && 规范名 !== tc.name
          return {
            type: 'tool-call' as const,
            toolCallId: tc.id,
            toolName: 规范名 ?? tc.name,
            ...(归一 ? { rawToolName: tc.name } : {}),
            input,
          }
        })
        // 有文本才加块（空串/缺省不塞空 text 块——形状与从前一致）。
        // **思维链排在最前**（spec/llm-transport.md 演进3，2026-09-20 顺序翻面）：阅读顺序=先想后答，
        // 也与流式那半截一致（liveThink 先插）。旧形状是「正文/工具卡在前、reasoning 追加在末尾」，
        // 渲染出来「思考」掉在正文下面，且和流式自相矛盾。
        const reasoningPart: ContentPart[] =
          response.reasoning !== undefined && response.reasoning !== ''
            ? [{ type: 'reasoning' as const, text: response.reasoning }]
            : []
        const content: ContentPart[] = [
          ...reasoningPart,
          ...(response.content ? [{ type: 'text' as const, text: response.content }] : []),
          ...toolCallParts,
        ]
        await log.append({
          sessionId,
          seq,
          ts,
          type: 'message/assistant',
          content,
          // 模型身份进日志（G8-30 第 1 段）：记**当轮实际发的 model** —— 含 before/request 改写，
          // 也含 transport 因 capacity 错做的 fallback（两者都走 `实际模型` 这一个来源）。
          model: 实际模型,
          // 真实 usage 落日志（spec/session-event.md 演进节）：provider 未回则缺省不写
          ...(response.usage ? { usage: { ...response.usage } } : {}),
          ...未归因,
          // 耗时与上游 finish_reason（issue #9）：空串 = provider 没回，**不写**（不编 'stop'）
          durationMs: 请求耗时Ms,
          ...(response.finishReason !== '' ? { finishReason: response.finishReason } : {}),
        })
        return { next: 'tool-dispatch' }
      }

      // 最终文本 → append → textNext（缺省 end；装配完成契约时去 completion-guard，A2b）
      // 思维链**同样落日志**（决策改判，spec/llm-transport.md 演进3）：文本轮的推理正是「想半天然后回答」
      // 那种最该被看见的东西。回传侧仍只在**带工具调用的轮**挂它（provider 的要求就是那一条）。
      await log.append({
        sessionId,
        seq,
        ts,
        type: 'message/assistant',
        // 顺序同上一支：**reasoning 在前**（阅读顺序=先想后答；见上条注释）
        content: [
          ...(response.reasoning !== undefined && response.reasoning !== ''
            ? [{ type: 'reasoning' as const, text: response.reasoning }]
            : []),
          { type: 'text', text: response.content },
        ],
        // 模型身份进日志（G8-30 第 1 段）：同工具轮，记当轮实际用的 model（同上：实测模型优先）。
        model: 实际模型,
        ...(response.usage ? { usage: { ...response.usage } } : {}),
        ...未归因,
        // 耗时与 finish_reason（issue #9）：与工具轮同口径。`length` 在这里意味着**正文被截断**
        // （此前这条是静默成功：宿主只看到「答完了」，看不出答案是半截）。
        durationMs: 请求耗时Ms,
        ...(response.finishReason !== '' ? { finishReason: response.finishReason } : {}),
      })
      return { next: textNext }
    },
  }
}

function toolToDef(tool: Tool): LlmToolDef {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }
}

