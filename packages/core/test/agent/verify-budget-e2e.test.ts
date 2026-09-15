import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { independentVerificationPassed } from '../../src/session/scheduler/steps/completion-guard.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * 验证者预算 E2E（spec/a2-plan-goal.md A2b-6，真 AgentRunner + LLM mock）。
 *
 * 要锁死的性质：**被截断的验证不算通过**。
 * 实测背景：一次深度审计跑了 82–137 轮 / 16–37 分钟，而 `verify_work` 是**阻塞式**调用——
 * 父级全程在等（三次验证让父级挂了 84 分钟）。故给它一个更紧的缺省上限；
 * 截断时**即使验证者已经打过 `VERDICT: verified`**，结论也降级为 `inconclusive`——
 * 否则「跑到一半就下结论」会变成通过。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-verify-budget-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): {
  llm: LlmClient
  fetchMock: ReturnType<typeof vi.fn>
} {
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

const fakeTool = (name: string, output: string): Tool => ({
  name,
  readOnly: name === 'read_file',
  description: name,
  parameters: { type: 'object', properties: {}, required: [] },
  async run() { return { kind: 'success', output } },
})

describe('验证者预算（A2b-6：截断的验证不算通过）', () => {
  it('★ 验证者撞 maxTurns → 截断即降级 inconclusive + 如实写明原因', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] },
      { toolCalls: [call('c2', 'verify_work', { claim: 'a.ts 的改动已实现' })] },
      // 验证者（独立会话，同一个 mock）：第 1 轮调工具继续查——于是它在第 2 轮前撞上预算。
      // （注意：带工具调用的那一轮里写的文本会被 request-step 丢弃，所以「截断前已打 VERDICT」
      //  这条路径在 E2E 里到不了工具；它由 verify-tool.test.ts 的桩用例覆盖。）
      {
        content: '先读一眼再下结论',
        toolCalls: [call('r1', 'read_file', { path: '/p/src/a.ts' })],
      },
      { content: '改好了' },
    ])
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '把 a.ts 改一下',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [fakeTool('edit', '已写入'), fakeTool('read_file', 'a')],
      enableSubagent: true,
      requireGoalCompletion: false, // 与本用例主旨（验证者预算）正交，隔离掉完成契约的往返
      verifyBudget: { maxTurns: 1 }, // 一进第 2 轮就超限 → 走预算优雅停
    })

    const log = await EventLog.restore(logFile)
    const verdicts = log.snapshot().filter((e) => e.type === 'verify/verdict')
    expect(verdicts).toHaveLength(1)
    const v = verdicts[0]!
    if (v.type !== 'verify/verdict') throw new Error('类型收窄')
    expect(v.verdict).toBe('inconclusive') // 截断 → 不算通过
    expect(v.stopReason).toBe('budget-turns')
    expect(v.turns).toBe(1)
    expect(v.claim).toBe('a.ts 的改动已实现')
    expect(v.artifacts).toEqual([]) // 未指定 artifacts 时按空集记（主体由后续版本补指纹）

    // 模型看到的文本：判定行降级 + 明说「没跑完」并给出放宽旋钮
    const verifyResult = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    const text = verifyResult?.type === 'tool/result' ? String(verifyResult.output) : ''
    expect(text).toContain('独立验证结果：inconclusive')
    expect(text).toContain('未跑完')
    expect(text).toContain('DALUO_VERIFY_MAX_TURNS')
    expect(text).toContain('停止原因 budget-turns')

    // 完成门同样不认它（改过文件 + 只有一条被截断的结论 → 不算独立验证通过）
    expect(independentVerificationPassed(log.snapshot(), {
      mutationTools: ['write_file', 'edit', 'multiedit'],
      bashTool: 'bash',
      verifyTool: 'verify_work',
      requireIndependent: true,
    })).toBe(false)
    await decision.fiber.dispose()
  }, 30_000)

  it('对照：预算充足（缺省档够跑完）→ verdict 保持 verified、成本行如实', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] },
      { toolCalls: [call('c2', 'verify_work', { claim: 'a.ts 的改动已实现' })] },
      { content: 'VERDICT: verified\n证据：独立跑过测试 → 3 passed' },
      { content: '改好了' },
    ])
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '把 a.ts 改一下',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [fakeTool('edit', '已写入')],
      enableSubagent: true,
      requireGoalCompletion: false,
    })

    const log = await EventLog.restore(logFile)
    const verdicts = log.snapshot().filter((e) => e.type === 'verify/verdict')
    expect(verdicts).toHaveLength(1)
    const v = verdicts[0]!
    if (v.type !== 'verify/verdict') throw new Error('类型收窄')
    expect(v.verdict).toBe('verified')
    expect(v.stopReason).toBeUndefined() // 跑完了
    expect(v.turns).toBe(1) // mock 一轮就给了结论
    expect(v.logFile).toContain('verify-')

    const verifyResult = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    const text = verifyResult?.type === 'tool/result' ? String(verifyResult.output) : ''
    expect(text).toContain('独立验证结果：verified')
    expect(text).toContain('1 轮') // 成本可见：轮数打在结果里
    expect(independentVerificationPassed(log.snapshot(), {
      mutationTools: ['write_file', 'edit', 'multiedit'],
      bashTool: 'bash',
      verifyTool: 'verify_work',
      requireIndependent: true,
    })).toBe(true)
    await decision.fiber.dispose()
  }, 30_000)
})
