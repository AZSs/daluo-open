#!/usr/bin/env bun
/**
 * daluo CLI 入口（spec/b1-cli.md + chat-continue.md）：命令分发 run/chat/ls。
 * bin 直跑 TS 源码——运行器用 bun（bun 原生支持 TS + 参数属性 + workspace exports）；
 * `npm link packages/cli` 后全局 `daluo` 命令可用（Node 需配 ts 转译运行器才能直跑本文件）。
 * 用法：daluo run "<prompt>"  /  daluo chat [--resume <log>]  /  daluo ls
 */
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import {
  AgentRunner, LlmClient, daluoTools, loadLlmConfig,
  MemoryLog, rememberTool, recallTool,
} from '@daluo/core'
import { loadDotEnv, makeNewSessionLogFile, projectMemoryFile, sessionsDirOf, applyDefaultPolicy, toolResultsDirOf, lspProbeFromEnv, mcpAssemblyFromEnv } from './cli-shared.ts'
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
  applyDefaultPolicy(decision, process.cwd()) // 默认安全装配：cwd 白名单 + bash 禁命令 + OS 沙箱
  // write/edit 后置诊断（spec/c3-lsp.md 演进）：DALUO_LSP_SERVERS 配了 LSP server → edit 后自动查诊断并回结果
  const probe = lspProbeFromEnv({ ...process.env, ...env })
  // MCP 多 server（spec/mcp-client.md 演进）：DALUO_MCP_SERVERS → mcp__<server>__<tool> 工具
  const mcp = await mcpAssemblyFromEnv({ ...process.env, ...env })

  const ts = Date.now()
  const sessionId = `s-${ts}`
  const logFile = makeNewSessionLogFile(process.cwd(), ts)

  // 项目记忆（spec/a4-memory.md）：跨会话共享的约定，remember/recall 工具装配进主代理
  const memory = await MemoryLog.restore(projectMemoryFile(process.cwd()))
  const tools = [...daluoTools, ...(mcp?.tools ?? []), rememberTool(memory), recallTool(memory)]

  const runner = new AgentRunner()
  try {
    // enableSubagent：daluo run 是主会话，可派子代理（spec/a3-subagent.md）
    const result = await runner.run({
      prompt, sessionId, logFile, llm, decision, tools,
      enableSubagent: true,
      toolResultsDir: toolResultsDirOf(process.cwd()), // 工具结果溢出产物根（spec/result-budget.md）
      autoRecall: { store: memory, limit: 5 }, // 自动相关记忆注入（动态 context）
      env: { cwd: process.cwd() }, // date 由 runner 自动锚定会话起点
      ...(probe ? { afterEditDiag: probe.probe } : {}),
    })

    console.log(`\n${result.reply}\n`)
    console.log(`日志: ${result.logFile}`)
  } finally {
    probe?.close()
    mcp?.close() // MCP server 进程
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
