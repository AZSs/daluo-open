/**
 * daluo TUI（B2）：入口——
 * `daluo tui "<prompt>"` = 一次性 headless（无 tty，供冒烟/自动化，纯行输出）；
 * `daluo tui` = 交互面板（官方 ink 渲染，react-reconciler；壳可依赖、核心自研）。
 * 流式统一走 AgentRunner stream（onModelDelta）→ screen 模型 applyStreamDelta/finishAssistant。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { render } from 'ink'
import { Context } from '@daluo/cordis'
import {
  AgentRunner, LlmClient, TokenEstimator, type IgnoredEventInfo, type MemoryStores,
} from '@daluo/core'
import { interruptedCallsReport, type CloseInterruptedTurnResult } from '@daluo/core/internal'
import { setupSession, createConfirmChannel, charsPerTokenOf } from '../cli-shared.ts'
import { parseCliArgs, resolveResumeTarget } from '../args.ts'
import { InterruptController } from '../interrupt.ts'
import { resolveResumeAcrossWorktrees } from '../resume.ts'
import { emptyTui, pushTool, renderLines } from './screen.ts'
import { createTuiApp } from './app.ts'

interface Session {
  /** 目标模式（spec/a2-plan-goal.md 演进）：缺省关。 */
  requireGoalCompletion?: boolean
  runner: AgentRunner
  llm: LlmClient
  decision: Context
  memory: MemoryStores
  memorySession: { injected: Set<string>; used: number }
  tokenEstimator: TokenEstimator
  assemblyClose: () => Promise<void> // LSP + MCP 外部资源 close（spec/c3-lsp.md + mcp-client.md 演进）
  logFile: string
  sessionId: string
  cwd: string
  tools: never[]
  /** 确认通道（G4）：无 tty 时 undefined——传给 runner 的 askUser。 */
  confirm?: (question: string) => Promise<boolean>
  /** 技能注册表（spec/skill.md）。 */
  skills: import('@daluo/core').SkillRegistry
  /** 项目规范（`AGENTS.md`/`CLAUDE.md`）：进静态 system（spec/system-prompt.md 决策 6）。 */
  projectDocs?: import('@daluo/core/internal').ProjectDocs
  /** 运行预算（spec/budget.md「产品入口缺省」）：主会话缺省 maxTurns 200。 */
  budget: import('@daluo/core').RunBudget
  /** 定价表（spec/pricing.md，G7-31）：`budget.maxCost` 的计价依据（没配就没有）。 */
  pricing?: import('@daluo/core/internal').PricingTable
  /** 长会话压缩预算（spec/compaction.md 演进节）：此前 tui 完全没有。 */
  compact: { contextWindowTokens: number; keepMessages: number }
  /** 计划模式档（spec/plan-mode.md 演进节）。 */
  planMode: import('@daluo/core').PlanModeChoice
  /** 请求不变式检查（spec/llm-transport.md 演进3）：缺省关，`DALUO_INVARIANTS=1` 开。 */
  invariants: boolean
}

async function buildSession(cwd: string, resumeLog?: string): Promise<Session> {
  // 会话装配（G4 收口）：policy + guardian + escalation + 工具 + 确认通道一处装配，三入口共用
  const s = await setupSession({
    cwd,
    sessionId: `t-${Date.now()}`,
    confirm: createConfirmChannel({ isTTY: Boolean(process.stdin.isTTY) }),
  })
  const memorySession = { injected: new Set<string>(), used: 0 }
  const tokenEstimator = new TokenEstimator(1 / charsPerTokenOf(s.llmConfig)) // 初始密度来自配置声明（spec/token-meter.md）
  return {
    runner: new AgentRunner(),
    llm: s.llm,
    decision: s.decision,
    memory: s.memory,
    memorySession,
    tokenEstimator,
    assemblyClose: s.assembly.close,
    logFile: resumeLog ?? s.logFile, // 续跑（G5）：用既有日志，runner restore 后沿用历史 sessionId
    sessionId: s.sessionId,
    cwd,
    tools: s.tools as never[], // 内置 + 插件（spec/plugin-tools.md）
    requireGoalCompletion: s.goalMode, // 目标模式（缺省关）
    ...(s.confirm ? { confirm: s.confirm } : {}),
    skills: s.skills,
    budget: s.budget,
    ...(s.pricing !== undefined ? { pricing: s.pricing } : {}),
    compact: s.compact,
    planMode: s.planMode,
    invariants: s.invariants,
  }
}

function runOpts(s: Session) {
  return {
    llm: s.llm,
    decision: s.decision,
    tools: s.tools,
    skills: s.skills, // 技能注册表（spec/skill.md）
    budget: s.budget, // 运行预算（spec/budget.md）：主会话缺省 maxTurns 200
    ...(s.pricing !== undefined ? { pricing: s.pricing } : {}), // 成本预算要用的定价表（spec/pricing.md，G7-31）
    compact: s.compact, // 长会话压缩预算（spec/compaction.md 演进节）
    planMode: s.planMode, // 计划模式档（spec/plan-mode.md 演进节）
    enableSubagent: true,
    enableWorkflow: true, // 声明式 DAG 编排（spec/workflow.md）
    enableTeam: true, // Agent Teams 对等协作（spec/agent-team.md）
    ...(s.confirm ? { askUser: s.confirm } : {}), // 权限 ask 确认通道（G4——此前 tui 完全没有）
    autoRecall: { store: s.memory.projects, limit: 5, session: s.memorySession },
    // 工作区 cwd：动态上下文块（date/workspace）与**文件变更前自动打点**（spec/workspace-rewind.md）都用它。
    // 此前 tui 不传 ⇒ 这两件在 TUI 里静默不生效（判据查不到那种「跑了但没接」）。
    env: { cwd: s.cwd },
    autoExtract: { store: s.memory.projects }, // 自动记忆提取（run 结束后 LLM 提取四类）
    tokenEstimator: s.tokenEstimator,
    toolResultsDir: join(s.cwd, '.daluo', 'tool-results'),
    invariants: s.invariants, // 请求不变式检查（缺省关，DALUO_INVARIANTS=1 开）
    ...(s.projectDocs ? { projectDocs: s.projectDocs } : {}), // 项目规范（AGENTS.md/CLAUDE.md）进静态 system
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

/** 一次性 headless：跑一轮并输出纯行（无 tty 依赖）。 */
export async function tuiOnce(prompt: string, cwd: string): Promise<{ reply: string; output: string }> {
  const s = await buildSession(cwd)
  try {
    let model = emptyTui(`daluo TUI · model ${s.llm.model} · ${s.sessionId}`)
    const result = await s.runner.run({
      prompt,
      sessionId: s.sessionId,
      logFile: s.logFile,
      ...runOpts(s),
      onModelDelta: () => undefined,
      // 工具进度（G2）：headless 这条路此前**不画工具行**（只有交互面板传了 onToolCall）——
      // 一次性运行的输出就是「它在干什么」的全部证据，少了这两条只剩「等一会儿 → 突然有回复」。
      // 推进**同一份模型**（`pushTool`），不往 stdout 侧写：输出仍然只从 `renderLines` 一处来。
      onToolCall: (e) => { model = pushTool(model, `⚙ ${e.toolName}${e.summary ? ` ${e.summary}` : ''}`) },
      onToolResult: (e) => { if (!e.ok) model = pushTool(model, `⚠ ${e.toolName} 失败`) },
    })
    model.entries.push({ role: 'user', text: prompt }, { role: 'assistant', text: result.reply })
    return { reply: result.reply, output: renderLines(model).join('\n') }
  } finally {
    await s.assemblyClose()
    await s.decision.fiber.dispose()
  }
}

/** 交互面板（ink）。 */
export async function tuiChat(argv: string[]): Promise<void> {
  const parsed = parseCliArgs(['tui', ...argv])
  const oncePrompt = parsed.positional[0]
  const cwd = process.cwd()
  // 续跑（G5）：--resume <会话文件>（裸文件名补 .daluo/sessions 前缀）
  const resumeRaw = parsed.options.get('resume')
  // G3-20：跨 worktree / 跨项目寻址（本地优先；提示走 stderr）
  const resolved = resumeRaw ? await resolveResumeAcrossWorktrees(resumeRaw, cwd) : undefined
  if (resolved?.note !== undefined) process.stderr.write(`${resolved.note}\n`)
  const resumeLog = resolved?.file
  if (oncePrompt) {
    const { output } = await tuiOnce(oncePrompt, cwd)
    process.stdout.write(`${output}\n`)
    return
  }
  if (resumeLog && !existsSync(resumeLog)) {
    throw new Error(`daluo tui: --resume 文件不存在：${resumeLog}`)
  }
  const s = await buildSession(cwd, resumeLog)
  const header = `daluo TUI · model ${s.llm.model} · ${s.sessionId} · cwd ${cwd}`
  // 中断（G1）：Ctrl-C 中断进行中的回合（回空闲态）；空闲时 Ctrl-C 退出。dispose 由控制器统一走。
  let disposeFn: (() => Promise<void>) | undefined
  const interrupt = new InterruptController({
    exit: () => void (disposeFn?.() ?? Promise.resolve()).then(() => process.exit(0)),
  })
  const run = async (prompt: string, onDelta: (t: string) => void, onTool: (line: string) => void): Promise<string> => {
    const signal = interrupt.beginTurn()
    try {
      const r = await s.runner.run({
        prompt, sessionId: s.sessionId, logFile: s.logFile, ...runOpts(s), onModelDelta: (d) => { if (d.kind === 'text') onDelta(d.text) }, signal,
        // 工具进度（G2）：接上 pushTool——此前该 API 零调用，TUI 工具行永远空
        onToolCall: (e) => onTool(`${e.toolName}${e.summary ? ` ${e.summary}` : ''}`),
        onToolResult: (e) => { if (!e.ok) onTool(`${e.toolName} 失败`) },
      })
      return r.reply
    } finally {
      interrupt.endTurn()
    }
  }
  const { unmount } = render(createTuiApp({ header, run }))
  const dispose = async (): Promise<void> => {
    try { unmount() } catch { /* ignore */ }
    await s.assemblyClose()
    await s.decision.fiber.dispose()
  }
  disposeFn = dispose
  interrupt.attach() // Ctrl-C：回合中 → 中断；空闲 → dispose + 退出
  process.once('SIGTERM', () => void dispose().then(() => process.exit(0))) // SIGTERM 始终为终止（非交互中断）
}
