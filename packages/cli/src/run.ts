#!/usr/bin/env node
/**
 * daluo CLI v1（薄壳）：读 env → 建 session 目录 → AgentRunner.run → 打印回复 + 日志路径。
 * 用法：daluo run "<prompt>"（从根 .env 读 LLM 配置）。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner, LlmClient, daluoTools, loadLlmConfig } from '@daluo/core'

/** 从根 .env 读配置（极简 dotenv——core 不依赖 dotenv 包）。 */
function loadDotEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(file)) return out
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/)
    if (m && m[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2]
  }
  return out
}

async function main() {
  const args = process.argv.slice(2)
  const command = args[0]
  const prompt = args[1]
  if (command !== 'run' || !prompt) {
    console.error('用法: daluo run "<prompt>"')
    process.exit(1)
  }

  // 从 cwd 读 .env（本地 key 配置）
  const env = loadDotEnv(join(process.cwd(), '.env'))
  const config = loadLlmConfig({ ...process.env, ...env })
  const llm = new LlmClient(config)
  const decision = new Context()

  const sessionId = `s-${Date.now()}`
  const sessionsDir = join(process.cwd(), '.daluo', 'sessions')
  mkdirSync(sessionsDir, { recursive: true })
  const logFile = join(sessionsDir, `${sessionId}.jsonl`)

  const runner = new AgentRunner()
  const result = await runner.run({ prompt, sessionId, logFile, llm, decision, tools: daluoTools })

  console.log(`\n${result.reply}\n`)
  console.log(`日志: ${result.logFile}`)
  await decision.fiber.dispose()
}

main().catch((error) => {
  console.error(`daluo: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
