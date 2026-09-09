#!/usr/bin/env node
/**
 * daluo CLI v1（薄壳）：读 env → 建 session 目录 → AgentRunner.run → 打印回复 + 日志路径。
 * 用法：daluo run "<prompt>"  或  daluo chat [--resume <log>]
 */
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import {
  AgentRunner, LlmClient, daluoTools, loadLlmConfig,
  MemoryLog, rememberTool, recallTool,
} from '@daluo/core'
import { loadDotEnv, makeNewSessionLogFile, projectMemoryFile, sessionsDirOf } from './cli-shared.ts'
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

  if (command === 'ls') {
    await printSessions(listSessions(sessionsDirOf(process.cwd())))
    return
  }

  if (command !== 'run' || !prompt) {
    console.error('用法: daluo run "<prompt>"  或  daluo chat [--resume <log>]  或  daluo ls')
    process.exit(2) // usage 错误稳定退出码 2
  }

  // 从 cwd 读 .env（本地 key 配置）
  const env = loadDotEnv(join(process.cwd(), '.env'))
  const config = loadLlmConfig({ ...process.env, ...env })
  const llm = new LlmClient(config)
  const decision = new Context()

  const ts = Date.now()
  const sessionId = `s-${ts}`
  const logFile = makeNewSessionLogFile(process.cwd(), ts)

  // 项目记忆（spec/a4-memory.md）：跨会话共享的约定，remember/recall 工具装配进主代理
  const memory = await MemoryLog.restore(projectMemoryFile(process.cwd()))
  const tools = [...daluoTools, rememberTool(memory), recallTool(memory)]

  const runner = new AgentRunner()
  // enableSubagent：daluo run 是主会话，可派子代理（spec/a3-subagent.md）
  const result = await runner.run({ prompt, sessionId, logFile, llm, decision, tools, enableSubagent: true })

  console.log(`\n${result.reply}\n`)
  console.log(`日志: ${result.logFile}`)
  await decision.fiber.dispose()
}

main().catch((error) => {
  // 错误分类（spec/b1-cli.md）：可操作 hint + 稳定退出码
  const classified = classifyCliError(error)
  console.error(`daluo: ${error instanceof Error ? error.message : String(error)}`)
  if (classified.hint) console.error(`提示：${classified.hint}`)
  process.exit(classified.exitCode)
})
