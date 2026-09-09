#!/usr/bin/env node
/**
 * daluo CLI v1（薄壳）：读 env → 建 session 目录 → AgentRunner.run → 打印回复 + 日志路径。
 * 用法：daluo run "<prompt>"  或  daluo chat [--resume <log>]
 */
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner, LlmClient, daluoTools, loadLlmConfig } from '@daluo/core'
import { loadDotEnv, makeNewSessionLogFile } from './cli-shared.ts'

async function main() {
  const args = process.argv.slice(2)
  const command = args[0]
  const prompt = args[1]

  if (command === 'chat') {
    const { chatMain } = await import('./chat.ts')
    await chatMain(args.slice(1))
    return
  }

  if (command !== 'run' || !prompt) {
    console.error('用法: daluo run "<prompt>"  或  daluo chat [--resume <log>]')
    process.exit(1)
  }

  // 从 cwd 读 .env（本地 key 配置）
  const env = loadDotEnv(join(process.cwd(), '.env'))
  const config = loadLlmConfig({ ...process.env, ...env })
  const llm = new LlmClient(config)
  const decision = new Context()

  const ts = Date.now()
  const sessionId = `s-${ts}`
  const logFile = makeNewSessionLogFile(process.cwd(), ts)

  const runner = new AgentRunner()
  // enableSubagent：daluo run 是主会话，可派子代理（spec/a3-subagent.md）
  const result = await runner.run({ prompt, sessionId, logFile, llm, decision, tools: daluoTools, enableSubagent: true })

  console.log(`\n${result.reply}\n`)
  console.log(`日志: ${result.logFile}`)
  await decision.fiber.dispose()
}

main().catch((error) => {
  console.error(`daluo: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
