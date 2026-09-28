import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { PermissionRequest } from '../../src/session/ask-channel.ts'

/** S-06 勘察探针（临时，非判据）：子代理命中 ask 规则时，权限请求到底走不走得出去？ */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-s06-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]) {
  let n = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch), fetchMock }
}

it('PROBE: 子代理命中 ask 规则时的实际行为', async () => {
  const dir = await tempDir()
  const { llm } = sequencedLlm([
    // 主首轮：派子代理
    { toolCalls: [{ id: 'call_main', type: 'function' as const, name: 'subagent', arguments: JSON.stringify({ task: '跑一条要确认的命令' }) }] },
    // 子首轮：bash 命中 ask 规则
    { toolCalls: [{ id: 'call_sub', type: 'function' as const, name: 'bash', arguments: JSON.stringify({ command: 'echo alpha' }) }] },
    // 子次轮：看到结果后回报
    { content: '子代理收尾' },
    // 主 resume
    { content: '主汇总' },
  ])
  const decision = new Context()
  decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [], ask: { commands: ['echo alpha'] } }))
  const logFile = join(dir, 'main.jsonl')

  const 请求: PermissionRequest[] = []
  const runner = new AgentRunner()
  const result = await runner.run({
    prompt: '派子代理',
    sessionId: 'main_1',
    logFile,
    llm,
    decision,
    tools: [bashTool, readFileTool],
    enableSubagent: true,
    requireGoalCompletion: false,
    // 父运行有通道；子代理是否拿到同一个通道是本次探针要问的
    askPermission: async (req) => { 请求.push(req); return { kind: 'deny' } },
  })

  const mainLog = await EventLog.restore(logFile)
  const start = mainLog.snapshot().find((e) => e.type === 'subagent/start')
  const subagentId = (start as { subagentId: string }).subagentId
  const { SUBAGENTS_DIR } = await import('../../src/agent/async-agent.ts')
  const subLog = await EventLog.restore(join(SUBAGENTS_DIR, `${subagentId}.jsonl`))

  const 主ask事件 = mainLog.snapshot().filter((e) => e.type === 'ask/requested')
  const 子ask事件 = subLog.snapshot().filter((e) => e.type === 'ask/requested')
  const bash结果 = subLog.snapshot().find((e) => e.type === 'tool/result' && (e as { toolName?: string }).toolName === 'bash')

  console.log('=== PROBE 结果 ===')
  console.log('子代理 id:', subagentId)
  console.log('子会话 id（事件里的 sessionId）:', subLog.snapshot()[0]?.sessionId)
  console.log('父运行时 askPermission 被调用次数:', 请求.length, 请求.map((r) => r.toolName))
  console.log('主日志 ask/requested 条数:', 主ask事件.length)
  console.log('子日志 ask/requested 条数:', 子ask事件.length)
  console.log('子日志逐条事件：')
  for (const e of subLog.snapshot()) {
    const 摘要 = JSON.stringify(e).slice(0, 260)
    console.log('  -', e.type, 摘要)
  }
  console.log('主 reply:', result.reply)
  console.log('主日志事件类型:', mainLog.snapshot().map((e) => e.type).join(','))
}, 60_000)
