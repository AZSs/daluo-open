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
  AgentRunner, LlmClient, loadLlmConfig, TokenEstimator, MemoryLog,
} from '@daluo/core'
import type { DiagnosticsProbeFn } from '@daluo/core'
import { loadDotEnv, makeNewSessionLogFile, projectMemoryFile, applyDefaultPolicy, assembleTools, type ToolAssembly } from '../cli-shared.ts'
import { emptyTui, renderLines } from './screen.ts'
import { createTuiApp } from './app.ts'

interface Session {
  runner: AgentRunner
  llm: LlmClient
  decision: Context
  memory: MemoryLog
  memorySession: { injected: Set<string>; used: number }
  tokenEstimator: TokenEstimator
  probe?: DiagnosticsProbeFn // write/edit 后置诊断（spec/c3-lsp.md 演进）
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
  applyDefaultPolicy(decision, cwd)
  const ts = Date.now()
  const logFile = makeNewSessionLogFile(cwd, ts)
  const sessionId = `t-${ts}`
  const memory = await MemoryLog.restore(projectMemoryFile(cwd))
  const assembly: ToolAssembly = await assembleTools({ cwd, env: { ...process.env, ...env }, memory })
  const tools = assembly.tools as never[]
  const memorySession = { injected: new Set<string>(), used: 0 }
  const tokenEstimator = new TokenEstimator()
  return { runner: new AgentRunner(), llm, decision, memory, memorySession, tokenEstimator, probe: assembly.probe, assemblyClose: assembly.close, logFile, sessionId, cwd, tools }
}

function runOpts(s: Session) {
  return {
    llm: s.llm,
    decision: s.decision,
    tools: s.tools,
    enableSubagent: true,
    autoRecall: { store: s.memory, limit: 5, session: s.memorySession },
    tokenEstimator: s.tokenEstimator,
    toolResultsDir: join(s.cwd, '.daluo', 'tool-results'),
    ...(s.probe ? { afterEditDiag: s.probe } : {}),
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
  const run = async (prompt: string, onDelta: (t: string) => void): Promise<string> => {
    const r = await s.runner.run({ prompt, sessionId: s.sessionId, logFile: s.logFile, ...runOpts(s), onAssistantText: onDelta })
    return r.reply
  }
  const { unmount } = render(createTuiApp({ header, run }))
  const dispose = async (): Promise<void> => {
    try { unmount() } catch { /* ignore */ }
    await s.assemblyClose()
    await s.decision.fiber.dispose()
  }
  process.once('SIGINT', () => void dispose().then(() => process.exit(0)))
  process.once('SIGTERM', () => void dispose().then(() => process.exit(0)))
}
