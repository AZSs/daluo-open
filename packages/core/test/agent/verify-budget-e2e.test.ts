import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
      // （「截断 + 同轮已写 VERDICT」这条路径现在 E2E 可覆盖了：request-step 已不再丢弃同轮文本，
      //  见 assistant-text-with-toolcalls.test.ts 的第三例。）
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
      requireVerifiedCompletion: false, // 上面那条只关目标模式（2026-09-16 拆开）——验证核验要单独关才是真隔离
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
    expect(v.artifacts).toEqual(['/p/src/a.ts']) // 主体 = 显式 artifacts ∪ 会话中最后改动的非文档文件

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
      requireGoalCompletion: false, // 只关目标模式；验证核验另行关掉（本用例要的是契约整体静默）
      requireVerifiedCompletion: false,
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

describe('去重 / 复用 + 进度转发（A2b-6 决策 3；真 AgentRunner）', () => {
  it('★ 同主张 + 主体未变 → 第二次 verify_work 复用（不新建验证者会话）', async () => {
    const dir = await tempDir()
    const target = join(dir, 'a.ts')
    await writeFile(target, 'export const x = 1\n', 'utf8') // 主体指纹取自磁盘内容 → 必须真存在
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: target, old_string: 'a', new_string: 'b' })] },
      { toolCalls: [call('c2', 'verify_work', { claim: 'a.ts 的改动已实现' })] },
      { content: 'VERDICT: verified\n证据：独立跑过测试 → 3 passed' }, // 验证者 1 轮给结论
      { toolCalls: [call('c3', 'verify_work', { claim: 'a.ts 的改动已实现' })] }, // 同一主张、主体未变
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
      requireGoalCompletion: false, // 只关目标模式；验证核验另行关掉（本用例要的是契约整体静默）
      requireVerifiedCompletion: false,
    })

    const log = await EventLog.restore(logFile)
    const starts = log.snapshot().filter((e) => e.type === 'subagent/start')
    expect(starts).toHaveLength(1) // 两次调用只起了一个验证者会话
    const verdicts = log.snapshot().filter((e) => e.type === 'verify/verdict')
    expect(verdicts).toHaveLength(2)
    const second = verdicts[1]!
    if (second.type !== 'verify/verdict') throw new Error('类型收窄')
    expect(second.reused).toBe(true)
    expect(second.verdict).toBe('verified')
    expect(second.subjectHash).toBeTruthy()

    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    const text = (id: string) => {
      const r = results.find((e) => e.type === 'tool/result' && e.toolCallId === id)
      return r?.type === 'tool/result' ? String(r.output) : ''
    }
    expect(text('c3')).toContain('未重跑')
    expect(text('c3')).toContain('独立验证结果：verified')
    await decision.fiber.dispose()
  }, 30_000)

  it('验证者的工具进度转发到主会话（不再 30 分钟一片空白）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] },
      { toolCalls: [call('c2', 'verify_work', { claim: 'x' })] },
      { toolCalls: [call('r1', 'read_file', { path: '/p/src/a.ts' })] }, // 验证者在读——应被转发
      { content: 'VERDICT: verified\n证据：ok' },
      { content: '改好了' },
    ])
    const seen: string[] = []
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '把 a.ts 改一下',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [fakeTool('edit', '已写入'), fakeTool('read_file', 'a')],
      enableSubagent: true,
      requireGoalCompletion: false, // 只关目标模式；验证核验另行关掉（本用例要的是契约整体静默）
      requireVerifiedCompletion: false,
      onToolCall: (e) => { seen.push(e.toolName) },
    })
    // 父级自己的调用 + **验证者**的 read_file 都在同一条进度流里（对齐 peer 的既有做法）
    expect(seen).toContain('edit')
    expect(seen).toContain('verify_work')
    expect(seen).toContain('read_file')
    await decision.fiber.dispose()
  }, 30_000)
})
