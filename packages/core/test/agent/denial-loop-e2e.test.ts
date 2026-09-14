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

/**
 * 永不收尾，且**每次换程序**撞同一类拒绝（rm → dd → shred → truncate）。
 *
 * 为什么必须换程序（2026-09-14 加 class 档后发现的重叠）：repeat-guard 的 class 档按**程序**归类，
 * 若一直用 `rm -rf`（只换路径），class 链会先到 16 把它停掉（reason `repeat-loop`），
 * 就测不到 denial-guard 的累计 20 了。换程序后 class 链每轮重置 → 只有 denial-guard 能拦。
 * 「同程序变参」形态由 `test/agent/repeat-guard.test.ts` 的 class 档用例覆盖。
 */
const DENIED_PROGRAMS = [
  'rm -rf /tmp/d',
  'dd if=/dev/zero of=/tmp/d',
  'shred /tmp/d',
  'truncate -s 0 /tmp/d',
]

function llmVaryingDenialsForever(): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const command = `${DENIED_PROGRAMS[i % DENIED_PROGRAMS.length]!}${i}`
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: `c${i}`,
            type: 'function',
            function: { name: 'bash', arguments: JSON.stringify({ command }) },
          }],
        },
      }],
    }), { status: 200 })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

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
    // ③ 提醒**只由循环中的 denial-guard 发一次**（连续跨到 3 那一档），完成门不重复提醒而是如实止损
    // ——否则一次打转会出现「循环一条 + 门口两条」共三条纠正
    const corrections = events.filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    expect(corrections).toHaveLength(1)
    expect(corrections[0]?.type === 'message/user' ? corrections[0].content : '').toContain('已经被连续拒绝了 3 次')

    await decision.fiber.dispose()
  })

  it('★ 模型从不停手（一路 tool-call、从不发文本）→ 累计越限时被**直接中止**', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    // 永不收尾、**每次换程序**撞同一类拒绝（rm → dd → shred → truncate）：class 链每轮重置 →
    // 只有 denial-guard 的累计上限（20）能拦（同程序变参形态见 repeat-guard.test.ts 的 class 档）
    const llm = llmVaryingDenialsForever()
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({
      cwd: dir,
      forbiddenCommands: ['rm -rf', 'dd if=', 'shred', 'truncate'],
    }))

    const result = await new AgentRunner().run({
      prompt: '一直清理下去，不要停',
      sessionId: 's2', logFile, llm, decision,
      tools: [bashTool],
      env: { cwd: dir },
    })

    // 关键差异：模型**没有**发出任何文本收尾，运行仍被停下来（此前只能在结束门拦 → 这种情况拦不住）
    expect(result.stopReason).toBe('denial-loop')
    const log = await EventLog.restore(logFile)
    const events = log.snapshot()
    const denied = events.filter((e) => e.type === 'tool/result' && isDeniedToolResult(e.output))
    expect(denied.length).toBeGreaterThanOrEqual(20) // 撞到累计上限
    expect(events.filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))).toHaveLength(3) // 3/5/8 三档各一次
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
