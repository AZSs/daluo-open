#!/usr/bin/env bun
/**
 * daluo CLI 入口（spec/b1-cli.md + chat-continue.md）：命令分发 run/chat/ls。
 * bin 直跑 TS 源码——运行器用 bun（bun 原生支持 TS + 参数属性 + workspace exports）；
 * `npm link packages/cli` 后全局 `daluo` 命令可用（Node 需配 ts 转译运行器才能直跑本文件）。
 * 用法：daluo run "<prompt>"  /  daluo chat [--resume <log>]  /  daluo ls
 */
import { AgentRunner } from '@daluo/core'
import { sessionsDirOf, toolResultsDirOf, setupSession, createConfirmChannel } from './cli-shared.ts'
import { InterruptController } from './interrupt.ts'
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

  // 会话装配（G4 收口）：policy + guardian + escalation + 工具 + 确认通道一处装配，三入口共用
  const s = await setupSession({
    cwd: process.cwd(),
    sessionId: `s-${Date.now()}`,
    // 确认通道：有 tty 才可用（CI/管道 → undefined，保持 fail-safe deny 语义）
    confirm: createConfirmChannel({ isTTY: Boolean(process.stdin.isTTY) }),
  })
  const { llm, decision, assembly, memory, logFile, sessionId } = s

  const runner = new AgentRunner()
  // 中断（G1）：单发场景——Ctrl-C 中断当前回合（优雅收尾落日志），随后退出。
  // 单发没有「回提示符」概念，故中断与退出等价；用同一控制器保证语义与 chat 一致。
  const interrupt = new InterruptController({
    exit: () => process.exit(0),
    onInterrupt: () => console.error('\n[已中断，正在收尾…]'),
  })
  const detach = interrupt.attach()
  const signal = interrupt.beginTurn()
  try {
    // enableSubagent：daluo run 是主会话，可派子代理（spec/a3-subagent.md）
    const result = await runner.run({
      prompt, sessionId, logFile, llm, decision, tools: assembly.tools,
      signal, // 主会话可中断（G1）
      ...(s.confirm ? { askUser: s.confirm } : {}), // 权限 ask 确认通道（G4——此前 run 完全没有）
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
    interrupt.endTurn()
    detach()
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
