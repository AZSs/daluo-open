/**
 * daluo TUI（B2）：入口——
 * `daluo tui "<prompt>"` = 一次性 headless（无 tty，供冒烟/自动化，纯行输出）；
 * `daluo tui` = 交互面板（官方 ink 渲染，react-reconciler；壳可依赖、内核自研）。
 * 流式统一走 AgentRunner stream（onAssistantText）→ screen 模型 applyStreamDelta/finishAssistant。
 */
import { join } from 'node:path'
import { render } from 'ink'
import { Context } from '@daluo/cordis'
import {
  AgentRunner, LlmClient, loadLlmConfig, TokenEstimator, type MemoryStores,
} from '@daluo/core'
import { loadDotEnv, makeNewSessionLogFile, restoreMemoryStores, applyDefaultPolicy, applyGuardian, applyPostExecuteDiag, assembleTools, parseProfileEnv, setupEscalation, type ToolAssembly } from '../cli-shared.ts'
import { InterruptController } from '../interrupt.ts'
import { emptyTui, renderLines } from './screen.ts'
import { createTuiApp } from './app.ts'

interface Session {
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
}

async function buildSession(cwd: string): Promise<Session> {
  const env = loadDotEnv(join(cwd, '.env'))
  const config = loadLlmConfig({ ...process.env, ...env })
  const llm = new LlmClient(config)
  const decision = new Context()
  const profile = parseProfileEnv({ ...process.env, ...env })
  const esc = setupEscalation(profile) // 低档 profile 起步（DALUO_PROFILE）
  applyDefaultPolicy(decision, cwd, esc ? { profile, getProfile: () => esc.escalation.profile } : { profile })
  applyGuardian(decision, llm) // Guardian LLM 审查（高风险工具执行前，对齐 codex guardian）
  const ts = Date.now()
  const logFile = makeNewSessionLogFile(cwd, ts)
  const sessionId = `t-${ts}`
  const memory = await restoreMemoryStores(cwd)
  const assembly: ToolAssembly = await assembleTools({ cwd, env: { ...process.env, ...env }, memory })
  if (assembly.probe) applyPostExecuteDiag(decision, assembly.probe) // 后置诊断挂 post-execute 决策点
  const tools = assembly.tools as never[]
  const memorySession = { injected: new Set<string>(), used: 0 }
  const tokenEstimator = new TokenEstimator()
  return { runner: new AgentRunner(), llm, decision, memory, memorySession, tokenEstimator, assemblyClose: assembly.close, logFile, sessionId, cwd, tools }
}

function runOpts(s: Session) {
  return {
    llm: s.llm,
    decision: s.decision,
    tools: s.tools,
    enableSubagent: true,
    enableWorkflow: true, // 声明式 DAG 编排（spec/workflow.md）
    autoRecall: { store: s.memory.projects, limit: 5, session: s.memorySession },
    autoExtract: { store: s.memory.projects }, // 自动记忆提取（run 结束后 LLM 提取四类）
    tokenEstimator: s.tokenEstimator,
    toolResultsDir: join(s.cwd, '.daluo', 'tool-results'),
    stream: true,
  }
}

/** 一次性 headless：跑一轮并输出纯行（无 tty 依赖）。 */
export async function tuiOnce(prompt: string, cwd: string): Promise<{ reply: string; output: string }> {
  const s = await buildSession(cwd)
  try {
    const model = emptyTui(`daluo TUI · model ${s.llm.model} · ${s.sessionId}`)
    const result = await s.runner.run({
      prompt,
      sessionId: s.sessionId,
      logFile: s.logFile,
      ...runOpts(s),
      onAssistantText: () => undefined,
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
  const oncePrompt = argv[0]
  const cwd = process.cwd()
  if (oncePrompt) {
    const { output } = await tuiOnce(oncePrompt, cwd)
    process.stdout.write(`${output}\n`)
    return
  }
  const s = await buildSession(cwd)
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
        prompt, sessionId: s.sessionId, logFile: s.logFile, ...runOpts(s), onAssistantText: onDelta, signal,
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
