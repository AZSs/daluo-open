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
import { AgentRunner, LlmClient, daluoTools, loadLlmConfig } from '@daluo/core'
import type { Tool } from '@daluo/core'
import { loadDotEnv, makeNewSessionLogFile } from './cli-shared.ts'

function parseResume(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--resume' && argv[i + 1]) return argv[i + 1]
  }
  return undefined
}

export interface ChatLoopOptions {
  logFile: string
  llm: LlmClient
  decision: Context
  tools?: readonly Tool[]
  /** 取下一行输入；返回 null = 退出（EOF 或用户 exit/quit）。 */
  ask: () => Promise<string | null>
  write?: (s: string) => void
}

/** 主循环（纯逻辑，readline 已解耦）：逐行 ask → AgentRunner.run 续跑 → 输出。 */
export async function chatLoop(opts: ChatLoopOptions): Promise<void> {
  const write = opts.write ?? ((s: string) => process.stdout.write(s))
  const runner = new AgentRunner()
  write(`daluo chat 开始。输入问题，Ctrl-D / exit / quit 退出。\n`)
  write(`会话日志: ${opts.logFile}\n\n`)

  for (;;) {
    const prompt = await opts.ask()
    if (prompt === null) break // EOF / exit / quit
    if (!prompt) continue
    const result = await runner.run({
      prompt,
      sessionId: opts.logFile, // 会话身份 = logFile；runner 对续跑用历史 sessionId
      logFile: opts.logFile,
      llm: opts.llm,
      decision: opts.decision,
      tools: opts.tools,
    })
    write(`\n${result.reply}\n\n`)
  }
}

/** readline 包装：把 Ctrl-D / exit / quit 归一为 ask 返回 null。 */
function readlineChat(opts: {
  stdin?: NodeJS.ReadableStream
  stdout?: NodeJS.WritableStream
}): (() => Promise<string | null>) & { close(): void } {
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
  ask.close = () => rl.close()
  return ask as (() => Promise<string | null>) & { close(): void }
}

export async function chatMain(argv: string[]): Promise<void> {
  const resume = parseResume(argv)
  const cwd = process.cwd()
  const env = loadDotEnv(join(cwd, '.env'))
  const config = loadLlmConfig({ ...process.env, ...env })
  const llm = new LlmClient(config)
  const decision = new Context()

  const ts = Date.now()
  const logFile = resume && existsSync(resume) ? resume : makeNewSessionLogFile(cwd, ts)

  const ask = readlineChat({})
  try {
    await chatLoop({ logFile, llm, decision, tools: daluoTools, ask: () => ask() })
  } finally {
    ask.close()
    await decision.fiber.dispose()
  }
}
