#!/usr/bin/env bun
/**
 * daluo CLI 入口（spec/b1-cli.md + chat-continue.md）：命令分发 run/chat/ls。
 * bin 直跑 TS 源码——运行器用 bun（bun 原生支持 TS + 参数属性 + workspace exports）；
 * `npm link packages/cli` 后全局 `daluo` 命令可用（Node 需配 ts 转译运行器才能直跑本文件）。
 * 用法：daluo run "<prompt>"  /  daluo chat [--resume <log>]  /  daluo ls
 */
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner, LlmClient, loadLlmConfig } from '@daluo/core'
import { loadDotEnv, makeNewSessionLogFile, restoreMemoryStores, sessionsDirOf, applyDefaultPolicy, applyGuardian, applyPostExecuteDiag, toolResultsDirOf, assembleTools, parseProfileEnv, setupEscalation } from './cli-shared.ts'
import { listSessions, printSessions } from './ls.ts'
import { classifyCliError } from './errors.ts'

async function main() {
  const args = process.argv.slice(2)
  const command = args[0]
  const prompt = args[1]

  if (command === 'chat') {
    const { chatMain } = await import('./chat.ts')
    await chatMain(args.slice(1))
    return
  }

  if (command === 'tui') {
    const { tuiChat } = await import('./tui/tui.ts')
    await tuiChat(args.slice(1))
    return
  }

  if (command === 'ls') {
    await printSessions(listSessions(sessionsDirOf(process.cwd())))
    return
  }

  if (command !== 'run' || !prompt) {
    console.error('用法: daluo run "<prompt>"  或  daluo chat [--resume <log>] [--stream]  或  daluo tui ["<prompt>"]  或  daluo ls')
    process.exit(2) // usage 错误稳定退出码 2
  }

  // 从 cwd 读 .env（本地 key 配置）
  const env = loadDotEnv(join(process.cwd(), '.env'))
  const config = loadLlmConfig({ ...process.env, ...env })
  const llm = new LlmClient(config)
  const decision = new Context()
  const profile = parseProfileEnv({ ...process.env, ...env })
  const esc = setupEscalation(profile) // 低档 profile 起步（DALUO_PROFILE）
  applyDefaultPolicy(decision, process.cwd(), esc ? { profile, getProfile: () => esc.escalation.profile } : { profile })
  applyGuardian(decision, llm) // Guardian LLM 审查（高风险工具执行前，对齐 codex guardian）
  const ts = Date.now()
  const sessionId = `s-${ts}`
  const logFile = makeNewSessionLogFile(process.cwd(), ts)

  // 工具装配（spec/c3-lsp.md + mcp-client.md 演进）：daluoTools + LSP 工具 + MCP 多 server + 记忆，一处收口
  const memory = await restoreMemoryStores(process.cwd())
  const assembly = await assembleTools({ cwd: process.cwd(), env: { ...process.env, ...env }, memory })

  if (assembly.probe) applyPostExecuteDiag(decision, assembly.probe) // 后置诊断挂 post-execute 决策点

  const runner = new AgentRunner()
  try {
    // enableSubagent：daluo run 是主会话，可派子代理（spec/a3-subagent.md）
    const result = await runner.run({
      prompt, sessionId, logFile, llm, decision, tools: assembly.tools,
      enableSubagent: true,
      enableWorkflow: true, // 声明式 DAG 编排（spec/workflow.md），同 subagent 主会话开启
      toolResultsDir: toolResultsDirOf(process.cwd()), // 工具结果溢出产物根（spec/result-budget.md）
      autoRecall: { store: memory.projects, limit: 5 }, // 自动相关记忆注入（动态 context，项目 scope）
      autoExtract: { store: memory.projects }, // 自动记忆提取（run 结束后 LLM 提取四类，spec/a4-memory.md Phase 4/5）
      env: { cwd: process.cwd() }, // date 由 runner 自动锚定会话起点
    })

    console.log(`\n${result.reply}\n`)
    console.log(`日志: ${result.logFile}`)
  } finally {
    await assembly.close() // LSP + MCP 外部资源
    await decision.fiber.dispose()
  }
}

main().catch((error) => {
  // 错误分类（spec/b1-cli.md）：可操作 hint + 稳定退出码
  const classified = classifyCliError(error)
  console.error(`daluo: ${error instanceof Error ? error.message : String(error)}`)
  if (classified.hint) console.error(`提示：${classified.hint}`)
  process.exit(classified.exitCode)
})
