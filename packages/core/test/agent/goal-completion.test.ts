import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * 显式完成契约 E2E（spec/a2-plan-goal.md A2b，真 AgentRunner + LLM mock）。
 *
 * 层1 探测暴露的真实缺口：agent 改完就「宣布完成」，而完成是**推断**出来的
 * （模型不调工具 = 干完了）。本契约把完成变成**显式动作**：目标挂着 active 时，
 * 文本出口回归 request 要求 `goal update status=completed`（或 blocked）。
 *
 * 四个判据：①显式表态后才放行；②一直不表态 → 有界提醒后**如实**收尾（不谎报完成）；
 * ③无目标（问答）零打扰、零额外 LLM 往返；④`requireGoalCompletion:false` 可关。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-goal-completion-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应（超出后重复最后一条）的 mock LLM。 */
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

/** 假工具：核验只看日志里的工具名 + 结果，不需要真执行（bash 绝不能真跑）。 */
function fakeTool(name: string, output: string): Tool {
  return {
    name,
    description: 'test stub',
    parameters: { type: 'object', properties: {} },
    readOnly: false,
    run: async () => ({ kind: 'success', output }),
  }
}

/** [system 纠正] 前缀的 user 事件数（契约触发的提醒）。 */
function correctionCount(log: EventLog): number {
  return log.snapshot().filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]')).length
}

describe('显式完成契约 E2E（goal 活跃期文本出口不算完成）', () => {
  it('★ 敷衍「做完了」被拦下 → 显式 goal update completed 才放行（完成声明进日志）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      // ① 立目标（活跃）
      { toolCalls: [call('c1', 'goal', { operation: 'create', objective: '实现 divide', criteria: 'test.mjs 全绿' })] },
      // ② 只有文本、没有完成声明 → 应被拦下
      { content: '我做完了' },
      // ③ 被提醒后显式声明完成
      { toolCalls: [call('c2', 'goal', { operation: 'update', status: 'completed' })] },
      // ④ 最终汇报
      { content: '完成：divide 已实现（验证：node test.mjs 3 passed 0 failed）' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '让 test.mjs 全过', sessionId: 's1', logFile, llm, decision,
    })

    // 4 次 LLM 调用 = 立目标 / 敷衍文本 / 声明完成 / 汇报；多出的往返正来自契约
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(result.stopReason).toBeUndefined() // 显式完成 → 正常结束
    expect(result.reply).toBe('完成：divide 已实现（验证：node test.mjs 3 passed 0 failed）')

    const log = await EventLog.restore(logFile)
    expect(log.state.goal?.status).toBe('completed')
    // 提醒真落了日志（可审计：模型是被结构性提醒过的，不是自己想起来）
    expect(correctionCount(log)).toBe(1)
    await decision.fiber.dispose()
  })

  it('★ 始终不表态 → 有界提醒后如实收尾（stopReason=goal-incomplete，绝不谎报完成）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'goal', { operation: 'create', objective: '实现 divide' })] },
      { content: '做完了' },
      { content: '真的做完了' },
      { content: '就这样' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '让 test.mjs 全过', sessionId: 's1', logFile, llm, decision,
    })

    // 立目标 / 三句文本 = 4 次；两次提醒后放弃（默认上限 2）
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(result.stopReason).toBe('goal-incomplete')
    expect(result.reply).toContain('就这样')
    expect(result.reply).toContain('完成未被确认') // 如实告知，不谎报完成

    const log = await EventLog.restore(logFile)
    expect(log.state.goal?.status).toBe('active') // 目标确实没完成
    expect(correctionCount(log)).toBe(2)
    await decision.fiber.dispose()
  })

  it('无目标（问答）→ 零打扰、零额外往返（契约只在有目标时生效）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([{ content: '你好' }])
    const decision = new Context()
    const result = await new AgentRunner().run({ prompt: '你好', sessionId: 's1', logFile, llm, decision })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.reply).toBe('你好')
    expect(result.stopReason).toBeUndefined()
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(0)
    await decision.fiber.dispose()
  })

  it('计划模式中不触发（规划期本就还没进入执行）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      { toolCalls: [call('c2', 'goal', { operation: 'create', objective: '修 bug' })] },
      { content: '计划好了' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({ prompt: '规划', sessionId: 's1', logFile, llm, decision })

    expect(result.stopReason).toBeUndefined()
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(0)
    await decision.fiber.dispose()
  })

  it('requireGoalCompletion:false → 契约关闭（嵌入方自管完成语义）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      { toolCalls: [call('c1', 'goal', { operation: 'create', objective: '修 bug' })] },
      { content: '做完了' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '修 bug', sessionId: 's1', logFile, llm, decision, requireGoalCompletion: false,
    })

    expect(result.reply).toBe('做完了')
    expect(result.stopReason).toBeUndefined() // 关闭后连「未确认」的如实告知也不给
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(0)
    await decision.fiber.dispose()
  })
})

describe('验证核验 + 动过手必须声明（A2b-2/A2b-3：harness 判，不靠模型自觉）', () => {
  const editAndBash = (): Tool[] => [fakeTool('edit', '已写入'), fakeTool('bash', '3 passed 0 failed')]

  it('★ 改完不验证就宣布完成 → 被拦下；补跑验证 + 显式声明才放行', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] },
      { content: '改好了' }, // 未验证、未声明 → 应被拦
      { toolCalls: [call('c2', 'bash', { command: 'npx vitest run' })] },
      // A2b-5：改过文件还要**独立验证**（verify_work → verified）；验证者是自己一个会话
      { toolCalls: [call('c3', 'verify_work', { claim: 'a.ts 的改动已实现且 npx vitest run 全绿' })] },
      { content: 'VERDICT: verified 证据：独立跑过测试 → 全绿' },
      { toolCalls: [call('c4', 'goal', { operation: 'update', status: 'completed' })] },
      { content: '完成：a.ts 已改，验证通过（3 passed 0 failed）+ 独立验证 verified' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '把 a.ts 改一下', sessionId: 's1', logFile, llm, decision, tools: editAndBash(),
      enableSubagent: true, // CLI 缺省：verify_work 随 subagent 能力注册（A2b-5 的门只在有手段时才开）
    })

    expect(fetchMock).toHaveBeenCalledTimes(7) // 改动 / 敷衍 / 验证 / 独立验证 / 验证者判定 / 声明 / 汇报
    expect(result.stopReason).toBeUndefined() // 验证 + 独立验证 + 声明都齐 → 正常结束
    expect(result.reply).toBe('完成：a.ts 已改，验证通过（3 passed 0 failed）+ 独立验证 verified')
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(1)
    const msg = log.snapshot().find((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    const text = msg?.type === 'message/user' ? msg.content : ''
    expect(text).toContain('验证')
    expect(text).toContain('显式声明完成')
    await decision.fiber.dispose()
  })

  it('★ 验证过了但没声明完成 → 仍被拦（harness 代建目标，不许悄悄收尾）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] },
      { toolCalls: [call('c2', 'bash', { command: 'npm test' })] },
      { content: '都绿了，收工' }, // 只是自验证、且没声明 → 被拦（独立验证缺失 + 声明缺失）
      { toolCalls: [call('c3', 'verify_work', { claim: 'a.ts 已改并 npm test 全绿' })] },
      { content: 'VERDICT: verified 证据：独立跑过测试 → 全绿' },
      { toolCalls: [call('c4', 'goal', { operation: 'update', status: 'completed' })] },
      { content: '完成：a.ts 已改并验证（含独立验证 verified）' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '把 a.ts 改一下', sessionId: 's1', logFile, llm, decision, tools: editAndBash(),
      enableSubagent: true, // CLI 缺省：verify_work 随 subagent 能力注册（A2b-5 的门只在有手段时才开）
    })

    expect(fetchMock).toHaveBeenCalledTimes(7)
    expect(result.stopReason).toBeUndefined()
    expect(result.reply).toBe('完成：a.ts 已改并验证（含独立验证 verified）')
    const log = await EventLog.restore(logFile)
    // 目标由 harness 从本轮 prompt 代建（模型没 create goal，契约照样生效）
    expect(log.state.goal).toMatchObject({ status: 'completed', objective: '把 a.ts 改一下' })
    expect(log.state.goal?.goalId).toMatch(/^g-auto-/)
    expect(correctionCount(log)).toBe(1)
    await decision.fiber.dispose()
  })

  it('★ 始终不验证也不声明 → 有界提醒后如实收尾（verification-missing，不谎报完成）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] },
      { content: '改好了' },
      { content: '真的改好了' },
      { content: '就这样' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '把 a.ts 改一下', sessionId: 's1', logFile, llm, decision, tools: editAndBash(),
    })

    expect(fetchMock).toHaveBeenCalledTimes(4) // 改动 + 三句文本（两次提醒后放弃）
    expect(result.stopReason).toBe('verification-missing')
    expect(result.reply).toContain('就这样')
    expect(result.reply).toContain('未检测到') // 如实告知，不谎报完成
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(2)
    await decision.fiber.dispose()
  })

  it('纯文档改动 → 不要求可执行验证（但仍要声明完成）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'write_file', { path: '/p/README.md', content: '# hi' })] },
      { content: '文档写好了' },
      { toolCalls: [call('c2', 'goal', { operation: 'update', status: 'completed' })] },
      { content: '完成：README 已补' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '补个 README', sessionId: 's1', logFile, llm, decision,
      tools: [fakeTool('write_file', '已写入'), fakeTool('bash', 'ok')],
    })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(result.stopReason).toBeUndefined()
    const log = await EventLog.restore(logFile)
    const msg = log.snapshot().find((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    const text = msg?.type === 'message/user' ? msg.content : ''
    expect(text).toContain('显式声明完成')
    expect(text).not.toContain('可执行验证') // 文档改动不要求跑验证
    await decision.fiber.dispose()
  })

  it('验证命令失败（非零退出）不算核验 → 仍被拦', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] },
      { toolCalls: [call('c2', 'bash', { command: 'npm test' })] }, // 会失败
      { content: '改好了' },
    ])
    const failing = fakeTool('bash', 'boom')
    const bashFails: Tool = { ...failing, run: async () => ({ kind: 'error', message: 'exit code: 1' }) }
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '把 a.ts 改一下', sessionId: 's1', logFile, llm, decision,
      tools: [fakeTool('edit', '已写入'), bashFails],
    })

    // 失败验证后仍要求重试（提醒 1 次即因 mock 不响应而耗尽）
    expect(result.stopReason).toBe('verification-missing')
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBeGreaterThan(0)
    await decision.fiber.dispose()
  })

  it('requireVerifiedCompletion:false → 只关验证核验，声明契约仍在', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] },
      { content: '改好了' },
      { toolCalls: [call('c2', 'goal', { operation: 'update', status: 'completed' })] },
      { content: '完成：改好了（未跑验证）' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '把 a.ts 改一下', sessionId: 's1', logFile, llm, decision,
      tools: editAndBash(), requireVerifiedCompletion: false,
    })

    expect(result.stopReason).toBeUndefined()
    const log = await EventLog.restore(logFile)
    const msg = log.snapshot().find((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    const text = msg?.type === 'message/user' ? msg.content : ''
    expect(text).toContain('显式声明完成')
    expect(text).not.toContain('可执行验证') // 验证核验已关
    await decision.fiber.dispose()
  })
})

describe('动作 → 必须显式声明完成（A2b-3：不创建目标也绕不过契约）', () => {
  const bashOnly = (): Tool[] => [fakeTool('bash', 'main.go:12 ok')]

  it('★ 只跑命令不声明完成 → harness 代建目标 + 拦下；声明后才放行', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'bash', { command: 'npm run build' })] },
      { content: '构建输出看过了，没问题' }, // 动过手却没声明 → 被拦
      { toolCalls: [call('c2', 'goal', { operation: 'update', status: 'completed' })] },
      { content: '完成：构建通过' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '看下构建有没有问题', sessionId: 's1', logFile, llm, decision, tools: bashOnly(),
    })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(result.stopReason).toBeUndefined()
    const log = await EventLog.restore(logFile)
    expect(log.state.goal).toMatchObject({ status: 'completed', objective: '看下构建有没有问题' })
    expect(log.state.goal?.goalId).toMatch(/^g-auto-/)
    expect(correctionCount(log)).toBe(1)
    await decision.fiber.dispose()
  })

  it('★ 始终不声明 → 有界提醒后如实收尾（goal-incomplete）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'bash', { command: 'git log --oneline -3' })] },
      { content: '看完了' },
      { content: '真看完了' },
      { content: '就这样' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '看下最近的提交', sessionId: 's1', logFile, llm, decision, tools: bashOnly(),
    })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(result.stopReason).toBe('goal-incomplete')
    expect(result.reply).toContain('完成未被确认')
    const log = await EventLog.restore(logFile)
    expect(log.state.goal?.status).toBe('active') // 代建的目标没被完成
    await decision.fiber.dispose()
  })

  it('只读轮次（read_file）不需要声明（正常问答，零打扰）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'read_file', { path: '/p/src/a.ts' })] },
      { content: '这个文件里是 a' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '看下 a.ts', sessionId: 's1', logFile, llm, decision,
      tools: [{ ...fakeTool('read_file', 'const a = 1'), readOnly: true, fileAccess: { op: 'read' } }],
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.stopReason).toBeUndefined()
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(0)
    await decision.fiber.dispose()
  })

  it('requireGoalCompletion:false → 整条契约关闭（动过手也不要求声明）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'bash', { command: 'git status' })] },
      { content: '看完了' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '看下状态', sessionId: 's1', logFile, llm, decision,
      tools: bashOnly(), requireGoalCompletion: false,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.reply).toBe('看完了')
    expect(result.stopReason).toBeUndefined()
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(0)
    await decision.fiber.dispose()
  })
})

describe('自述未验证 → 未确认完成（A2b-4：把免责变成待办）', () => {
  const bashOnly = (): Tool[] => [fakeTool('bash', 'ok')]

  it('★ 说「build 未实测」→ 被要求去跑；真跑了 build 才放行', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'bash', { command: 'git log --oneline -3' })] },
      { content: '结论：留 A（build 未实测）' }, // 自述未验证 → 被拦
      { toolCalls: [call('c2', 'bash', { command: 'npm run build' })] },
      { toolCalls: [call('c3', 'goal', { operation: 'update', status: 'completed' })] },
      { content: '结论：留 A（build 已实测通过，exit 0）' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '审一下两个仓库', sessionId: 's1', logFile, llm, decision, tools: bashOnly(),
    })

    expect(fetchMock).toHaveBeenCalledTimes(5)
    expect(result.stopReason).toBeUndefined() // 补上实测 + 声明 → 正常结束
    expect(result.reply).toBe('结论：留 A（build 已实测通过，exit 0）')
    const log = await EventLog.restore(logFile)
    const msg = log.snapshot().find((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    const text = msg?.type === 'message/user' ? msg.content : ''
    expect(text).toContain('declare_unverifiable')
    await decision.fiber.dispose()
  })

  it('★ 始终只说「未实测」→ 有界提醒后如实收尾（verification-missing）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    // 措辞逐轮不同（都不是逐字复读）——本用例只隔离 A2b-4；**「每次回逐字相同文本」是另一条判据**
    // （textLoop，见 test/agent/text-loop-recovery.test.ts）。若这里三句逐字相同，两条闸会同时触发，
    // 调用次数不再由 A2b-4 单独决定，用例就不再隔离它要测的东西。
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'bash', { command: 'git log --oneline -3' })] },
      { content: '结论：留 A（build 未实测）' },
      { content: '结论仍是留 A（build 未实测，无对照样本）' },
      { content: '最终结论：留 A（build 未实测）' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '审一下两个仓库', sessionId: 's1', logFile, llm, decision, tools: bashOnly(),
    })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(result.stopReason).toBe('verification-missing')
    expect(result.reply).toContain('未验证')
    expect(result.reply).toContain('declare_unverifiable')
    await decision.fiber.dispose()
  })

  it('已跑过成功验证后再自述未验证 → 不触发（自述被证据覆盖）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'bash', { command: 'npm run build' })] },
      // 一次调用就完成表态（create 直接给 completed）——本用例只隔离 A2b-4，不掺 A2b-3 的声明判据
      { toolCalls: [call('c2', 'goal', { operation: 'create', objective: '审两个仓库', status: 'completed' })] },
      { content: '结论：留 A（早期快照未验证的部分已补测）' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '审一下两个仓库', sessionId: 's1', logFile, llm, decision, tools: bashOnly(),
    })

    expect(fetchMock).toHaveBeenCalledTimes(3) // 无额外提醒轮次
    expect(result.stopReason).toBeUndefined()
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(0)
    await decision.fiber.dispose()
  })

  it('★ 确实不可验证 → 登记结构化豁免后放行（不靠文本猜：字段齐全才算）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decl = {
      what: 'A 仓的 build 与真机端到端',
      category: 'environment',
      why: '本机没有该仓依赖且不允许 install，无法执行构建命令。',
      attempted: '读过 task.md 的构建记录，未执行 pnpm build。',
    }
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'bash', { command: 'git log --oneline -3' })] },
      { toolCalls: [call('c2', 'declare_unverifiable', decl)] },
      // 先显式声明完成（A2b-3 的判据），再出最终文本——否则文本出口会先被 A2b-3 拦一次
      { toolCalls: [call('c3', 'goal', { operation: 'create', objective: '审两个仓库', status: 'completed' })] },
      { content: '结论：留 A（build 未实测——已登记豁免）' },
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '审一下两个仓库', sessionId: 's1', logFile, llm, decision, tools: bashOnly(),
    })

    expect(result.stopReason).toBeUndefined() // 有效豁免 → 自述不再算未确认
    expect(result.reply).toBe('结论：留 A（build 未实测——已登记豁免）')
    const log = await EventLog.restore(logFile)
    expect(correctionCount(log)).toBe(0)
    // 声明**结构化**落在日志里（可审计：是什么 / 分类 / 原因 / 试过什么）
    const declEvent = log.snapshot().find((e) => e.type === 'tool/result' && JSON.stringify(e.output).includes('"declared"'))
    expect(declEvent?.type === 'tool/result' ? (declEvent.output as { declared?: unknown }).declared : undefined).toEqual(decl)
    await decision.fiber.dispose()
  })
})
