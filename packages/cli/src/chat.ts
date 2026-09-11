#!/usr/bin/env node
/**
 * daluo chat（spec/chat-continue.md）：交互式多轮会话，同一 session 续跑。
 * 用法：daluo chat [--resume <logFile>]
 *
 * chatLoop 与 readline I/O 解耦：接收 ask（返回输入行；null = EOF/退出）。
 * 主循环是纯逻辑（可测），readline 由 readlineChat 包装。
 */
import { createInterface } from 'node:readline/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import {
  AgentRunner, LlmClient, loadLlmConfig, TokenEstimator, createEscalationTool,
} from '@daluo/core'
import type { Tool } from '@daluo/core'
import { loadDotEnv, makeNewSessionLogFile, restoreMemoryStores, applyDefaultPolicy, applyGuardian, applyPostExecuteDiag, toolResultsDirOf, assembleTools, parseProfileEnv, setupEscalation } from './cli-shared.ts'
import { InterruptController } from './interrupt.ts'

function parseResume(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--resume' && argv[i + 1]) return argv[i + 1]
  }
  return undefined
}

export interface ChatLoopOptions {
  logFile: string
  /** 会话 id（新会话用 s-<ts>；续跑时 runner 自动用历史 sessionId，此值仅新会话生效）。 */
  sessionId?: string
  llm: LlmClient
  decision: Context
  tools?: readonly Tool[]
  /** 长会话上下文预算（缺省开启，见 chatMain）：request 发送前按 token 估算自动压缩。 */
  compact?: {
    contextWindowTokens?: number
    reserveOutputTokens?: number
    bufferTokens?: number
    keepMessages?: number
    enableLlmSummary?: boolean
  }
  /** 装配 subagent 工具（spec/a3-subagent.md）：chat 是主会话，可派子代理；缺省 true。 */
  enableSubagent?: boolean
  /** 装配 workflow 工具（spec/workflow.md）：声明式 DAG 编排；缺省 true。 */
  enableWorkflow?: boolean
  /** 取下一行输入；返回 null = 退出（EOF 或用户 exit/quit）。 */
  ask: () => Promise<string | null>
  /** 权限确认通道（spec/c1-permission-ask.md）：policy ask 命中 → confirm 问用户 allow/deny；缺省无通道 fail-safe deny。 */
  confirm?: (question: string) => Promise<boolean>
  /** 问答通道（spec/ask-user-question.md）：LLM 主动问用户；缺省不提供（工具不注册）。 */
  askQuestion?: (q: import('@daluo/core').UserQuestion) => Promise<import('@daluo/core').UserAnswer>
  /** 工具结果溢出产物根（spec/result-budget.md）：超大结果落盘目录，须在 agent 可读处（policy cwd 内）。 */
  toolResultsDir?: string
  /** 本次会话附加系统指令（per-run，如角色/约束；经动态 context 块前置 user）。 */
  extraSystem?: string
  /** 自动相关记忆注入（动态 context kind=memory）：装配方传项目记忆 store + 会话共享去重状态。 */
  autoRecall?: {
    store: { recallRanked(query: string): readonly { key: string; content: string }[] }
    limit?: number
    session?: { injected: Set<string>; used: number }
  }
  /** 自动记忆提取（spec/a4-memory.md Phase 4/5）：run 结束后 LLM 提取四类记忆写入 store。 */
  autoExtract?: {
    store: import('@daluo/core').MemoryLog
    llm?: import('@daluo/core').LlmClient
  }
  /** 环境/工作区快照（动态 context：date 自动 + cwd/gitStatus）。 */
  env?: { date?: string; cwd?: string; gitStatus?: string }
  /** 自适应 token 估算器（chat 共享单例，跨轮累积实测 tokens/字符 比值）。 */
  tokenEstimator?: TokenEstimator
  /** 流式渲染（B2）：request 走 completeStream，assistant 文本增量经 writeDelta 实时打印。 */
  stream?: boolean
  /** 流式文本增量回调（配合 stream；true 时 chatLoop 不再整段补打 reply）。 */
  writeDelta?: (text: string) => void
  write?: (s: string) => void
  /** 中断控制器（spec/agent-complete.md G1）：一次 Ctrl-C 中断当前 turn，两次退出。缺省新建（测试可注入）。 */
  interrupt?: InterruptController
}

/** 主循环（纯逻辑，readline 已解耦）：逐行 ask → AgentRunner.run 续跑 → 输出。 */
export async function chatLoop(opts: ChatLoopOptions): Promise<void> {
  const write = opts.write ?? ((s: string) => process.stdout.write(s))
  const runner = new AgentRunner()
  // 中断：一次 Ctrl-C 中断当前 turn（优雅收尾、回提示符），两次退出。signal 每 turn 换新（aborted 不可复用）。
  const interrupt = opts.interrupt ?? new InterruptController({ exit: () => process.exit(0) })
  const detach = interrupt.attach()
  write(`daluo chat 开始。输入问题，Ctrl-D / exit / quit 退出；Ctrl-C 中断当前回合（连按两次退出）。\n`)
  write(`会话日志: ${opts.logFile}\n\n`)

  try {
    for (;;) {
      const prompt = await opts.ask()
      if (prompt === null) break // EOF / exit / quit
      if (!prompt) continue
      const signal = interrupt.beginTurn() // 该 turn 专用 signal
      try {
        const result = await runner.run({
          prompt,
          sessionId: opts.sessionId ?? opts.logFile, // 续跑时 runner 用历史 sessionId
          logFile: opts.logFile,
          llm: opts.llm,
          decision: opts.decision,
          tools: opts.tools,
          enableSubagent: opts.enableSubagent ?? true,
          enableWorkflow: opts.enableWorkflow ?? true,
          signal, // 主会话可中断（G1）
          // 工具进度（G2）：非流式下也把工具执行外发（流式时 delta 已实时打印，工具行仍要显示）
          onToolCall: (e) => write(`  ⚙ ${e.toolName}${e.summary ? ` ${e.summary}` : ''}\n`),
          onToolResult: (e) => { if (!e.ok) write(`  ⚠ ${e.toolName} 失败\n`) },
          ...(opts.compact ? { compact: opts.compact } : {}),
          ...(opts.confirm ? { askUser: opts.confirm } : {}), // 权限 ask 确认通道（C1）
          ...(opts.askQuestion ? { askQuestion: opts.askQuestion } : {}), // LLM 主动问用户通道
          ...(opts.extraSystem ? { extraSystem: opts.extraSystem } : {}),
          ...(opts.autoRecall ? { autoRecall: opts.autoRecall } : {}),
          ...(opts.autoExtract ? { autoExtract: opts.autoExtract } : {}),
          ...(opts.env ? { env: opts.env } : {}),
          ...(opts.tokenEstimator ? { tokenEstimator: opts.tokenEstimator } : {}),
          ...(opts.stream
            ? { stream: true, onAssistantText: opts.writeDelta ?? ((s: string) => write(s)) }
            : {}),
          ...(opts.toolResultsDir ? { toolResultsDir: opts.toolResultsDir } : {}), // 结果溢出产物根
        })
        // 流式：assistant 增量已实时打印（writeDelta），这里只收尾；非流式整段打印 reply
        if (opts.stream) write('\n\n')
        else write(`\n${result.reply}\n\n`)
      } finally {
        interrupt.endTurn() // 回空闲态（此后 Ctrl-C 直接退出）
      }
    }
  } finally {
    detach()
  }
}

/** readline 包装：把 Ctrl-D / exit / quit 归一为 ask 返回 null；ask.confirm 提供权限确认二次提问；ask.askQuestion 提供问答通道。 */
function readlineChat(opts: {
  stdin?: NodeJS.ReadableStream
  stdout?: NodeJS.WritableStream
}): (() => Promise<string | null>) & {
  close(): void
  confirm(q: string): Promise<boolean>
  askQuestion(q: import('@daluo/core').UserQuestion): Promise<import('@daluo/core').UserAnswer>
} {
  const rl = createInterface({ input: opts.stdin ?? process.stdin, output: opts.stdout ?? process.stdout })
  const ask = async (): Promise<string | null> => {
    try {
      const line = await rl.question('你 > ')
      if (line === 'exit' || line === 'quit') return null
      return line
    } catch {
      return null // EOF（Ctrl-D）
    }
  }
  // 权限确认（spec/c1-permission-ask.md）：policy ask 命中 → y/yes 放行，n/no/空 拒绝（fail-safe 偏拒）
  const confirm = async (question: string): Promise<boolean> => {
    for (;;) {
      const line = await rl.question(`权限确认｜${question} [y/N] `)
      const t = line.trim().toLowerCase()
      if (t === 'y' || t === 'yes') return true
      if (t === '' || t === 'n' || t === 'no') return false
      // 其他输入重新问
    }
  }
  // 问答通道（spec/ask-user-question.md）：有 options 时编号选；否则自由文本；EOF → 抛（工具回 error result）
  const askQuestion = async (q: import('@daluo/core').UserQuestion): Promise<import('@daluo/core').UserAnswer> => {
    const opts = q.options ?? []
    if (opts.length > 0) {
      const lines = opts.map((o, i) => `  ${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ''}`).join('\n')
      const prompt = `提问｜${q.question}\n${lines}\n选择编号${q.multiSelect ? '（逗号分隔多选）' : ''} > `
      for (;;) {
        const line = await rl.question(prompt)
        const picks = line.split(',').map((s) => s.trim()).filter(Boolean)
        const selected = picks.map((p) => opts[Number(p) - 1]?.label).filter((x): x is string => !!x)
        if (selected.length > 0) return { answer: selected.join('、'), selected }
        // 空/无效输入重新问（EOF 会 throw 到工具转 error）
      }
    }
    const line = await rl.question(`提问｜${q.question}\n答 > `)
    return { answer: line.trim() }
  }
  const fn = ask as (() => Promise<string | null>) & {
    close(): void
    confirm(q: string): Promise<boolean>
    askQuestion(q: import('@daluo/core').UserQuestion): Promise<import('@daluo/core').UserAnswer>
  }
  fn.close = () => rl.close()
  fn.confirm = confirm
  fn.askQuestion = askQuestion
  return fn
}

export async function chatMain(argv: string[]): Promise<void> {
  const resume = parseResume(argv)
  const streaming = argv.includes('--stream') // B2：流式渲染（completeStream 增量实时打印）
  const cwd = process.cwd()
  const env = loadDotEnv(join(cwd, '.env'))
  const config = loadLlmConfig({ ...process.env, ...env })
  const llm = new LlmClient(config)
  const decision = new Context()
  const profile = parseProfileEnv({ ...process.env, ...env })
  const esc = setupEscalation(profile) // 低档 profile 起步（DALUO_PROFILE），运行时 escalation 升级
  applyDefaultPolicy(decision, cwd, esc ? { profile, getProfile: () => esc.escalation.profile } : { profile })
  applyGuardian(decision, llm) // Guardian LLM 审查（高风险工具执行前，对齐 codex guardian）

  // --resume 路径不存在 → fail loud（不静默改道新文件，丢失 resume 意图）
  if (resume && !existsSync(resume)) {
    throw new Error(`daluo chat: --resume 文件不存在：${resume}`)
  }

  const ts = Date.now()
  // 新会话：s-<ts> 目录；续跑：resume 文件（sessionId 用历史值，input 仅新会话生效）
  const isNew = !resume
  const logFile = isNew ? makeNewSessionLogFile(cwd, ts) : resume
  const sessionId = isNew ? `s-${ts}` : logFile

  const ask = readlineChat({})
  // 项目记忆（spec/a4-memory.md）：跨会话共享约定；chat 循环复用同一 tools（MemoryLog 单例跨 run）
  const memory = await restoreMemoryStores(cwd)
  const memorySession = { injected: new Set<string>(), used: 0 } // 自动相关记忆：跨轮去重 + 会话累计预算
  const tokenEstimator = new TokenEstimator() // 压缩阈值 token 估算：跨轮累积实测比值
  // 工具装配（spec/c3-lsp.md + mcp-client.md 演进）：会话级装配一次（LSP/MCP server 进程随整场聊天存活）
  const assembly = await assembleTools({ cwd, env: { ...process.env, ...env }, memory })
  if (assembly.probe) applyPostExecuteDiag(decision, assembly.probe) // 后置诊断挂 post-execute 决策点
  if (esc) assembly.tools.push(createEscalationTool(esc.escalation, ask.confirm)) // escalation 工具（低档起步时装配，confirm 通道审批）
  try {
    await chatLoop({
      logFile,
      sessionId,
      llm,
      decision,
      tools: assembly.tools,
      // 中断（G1）：一次 Ctrl-C 中断当前回合（打印提示），两次退出
      interrupt: new InterruptController({
        exit: () => process.exit(0),
        onInterrupt: () => process.stdout.write('\n[已中断当前回合，可继续输入；再按 Ctrl-C 退出]\n'),
      }),
      compact: { contextWindowTokens: 64_000, keepMessages: 8 }, // 长会话自愈：约 15 轮后按预算折叠旧历史
      confirm: ask.confirm, // 权限 ask 确认通道（C1）
      askQuestion: ask.askQuestion, // LLM 主动问用户通道
      toolResultsDir: toolResultsDirOf(cwd), // 工具结果溢出产物根
      autoRecall: { store: memory.projects, limit: 5, session: memorySession }, // 自动相关记忆注入（动态 context，项目 scope）
      autoExtract: { store: memory.projects }, // 自动记忆提取（run 结束后 LLM 提取四类，spec/a4-memory.md Phase 4/5）
      tokenEstimator, // 压缩阈值自校准
      env: { cwd }, // date 由 runner 自动锚定会话起点
      stream: streaming, // B2 流式渲染（--stream）
      ask: () => ask(),
    })
  } finally {
    ask.close()
    await assembly.close() // LSP + MCP 外部资源
    await decision.fiber.dispose()
  }
}
