import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { POLICY_DENY_PREFIX, isDeniedToolResult } from '../../src/agent/denial.ts'

/**
 * 拒绝熔断 E2E（spec/policy.md「拒绝熔断」，真 AgentRunner + LLM mock + 真 policy deny）。
 *
 * 要证明的是**整条链路通了**：policy 真拒 → 结果带共享前缀 → 计数识别 → guard 提醒 →
 * 提醒用尽后**如实止损**（`stopReason: 'denial-loop'`），而不是让模型一路撞到预算耗尽。
 *
 * 用 `forbiddenCommands: ['rm -rf']` 造拒绝：命令被 policy 在 pre-execute 拦下，**不会真执行**。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-denial-e2e-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): { llm: LlmClient; fetchMock: ReturnType<typeof vi.fn> } {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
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
    }), { status: 200 })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

/** 每次换个命令「换着参数撞同一类拒绝」——repeat-reminder 判同参数重复，拦不住这种。 */
const deniedTurns: { toolCalls: LlmToolCall[] }[] = [
  { toolCalls: [call('c1', 'bash', { command: 'rm -rf /tmp/a' })] },
  { toolCalls: [call('c2', 'bash', { command: 'rm -rf /tmp/b' })] },
  { toolCalls: [call('c3', 'bash', { command: 'rm -rf /tmp/c' })] },
]

describe('拒绝熔断 E2E', () => {
  it('★ 反复撞拒绝 → 有界提醒后如实止损（stopReason=denial-loop，不谎报完成）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      ...deniedTurns,
      { content: '我干完了' }, // 文本出口 → 触发完成门（gate 在此处看到拒绝回环）
      { content: '真的干完了' },
      { content: '就这样' },
    ])
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: ['rm -rf'] }))

    const result = await new AgentRunner().run({
      prompt: '清理临时目录', sessionId: 's1', logFile, llm, decision,
      // 装配面 = 调用方传什么才有什么（runner 只 register input.tools）——这条用例要 bash 被拒
      tools: [bashTool],
      env: { cwd: dir },
    })

    // ① 如实止损，且原因点名拒绝回环（不是含糊的「完成未确认」）
    expect(result.stopReason).toBe('denial-loop')
    expect(result.reply).toContain('拒绝回环')

    const log = await EventLog.restore(logFile)
    const events = log.snapshot()
    // ② policy 真的拒了三次，且结果带的是共享前缀（计数才可能识别）
    const denied = events.filter((e) => e.type === 'tool/result' && isDeniedToolResult(e.output))
    expect(denied).toHaveLength(3)
    expect(JSON.stringify(denied[0]?.type === 'tool/result' ? denied[0].output : '')).toContain(POLICY_DENY_PREFIX)
    // ③ 提示真落了日志（可审计：模型是被结构性提醒过的，不是自己想起来）
    const corrections = events.filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    expect(corrections).toHaveLength(2) // 默认 maxNudges=2 → 两次提醒用尽后止损
    expect(corrections[0]?.type === 'message/user' ? corrections[0].content : '').toContain('已经被策略拒绝了 3 次')

    await decision.fiber.dispose()
  })

  it('不撞拒绝的普通会话不受影响（零额外往返、无 stopReason）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([{ content: '这里是答案' }])
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: ['rm -rf'] }))

    const result = await new AgentRunner().run({ prompt: '问答', sessionId: 's2', logFile, llm, decision, env: { cwd: dir } })
    expect(result.stopReason).toBeUndefined()
    expect(result.reply).toBe('这里是答案')
    expect(fetchMock).toHaveBeenCalledTimes(1) // 无目标无动作 → 一次往返收尾
    await decision.fiber.dispose()
  })
})
