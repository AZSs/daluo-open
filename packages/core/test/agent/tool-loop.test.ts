import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'

/** tool 循环（spec/tool-loop.md）：mock LLM 先回 tool_calls → 工具执行 → 最终文本。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-loop-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应序列的 mock LLM。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): {
  llm: LlmClient
  fetchMock: ReturnType<typeof vi.fn>
} {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(callCount, responses.length - 1)]!
    callCount += 1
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
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

describe('tool 循环', () => {
  it('LLM 要求读文件 → 工具执行 → tool/result 落日志 → 再 request 得最终文本', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'SECRET_CONTENT', 'utf8')

    const { llm, fetchMock } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: target }) }] },
      { content: '文件内容是 SECRET_CONTENT' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '读 data.txt 并告诉我内容',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [readFileTool],
    })

    // 回复是最终文本
    expect(result.reply).toBe('文件内容是 SECRET_CONTENT')
    // LLM 被调两次（一次 tool_calls、一次看结果）
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // 第二次请求带了 tool role result
    const secondBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string)
    expect(secondBody.messages.some((m: { role: string }) => m.role === 'tool')).toBe(true)
    // 请求带了 tools 声明
    expect(secondBody.tools).toBeTruthy()

    // 日志含 created/user/assistant(tool-call)/tool/result/assistant(text)
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types).toEqual(['session/created', 'message/user', 'message/assistant', 'tool/result', 'message/assistant'])
    // fold 态 toolCalls 有结果
    expect(log.state.toolCalls.get('call_1')?.output).toBe('SECRET_CONTENT')
    await decision.fiber.dispose()
  })

  it('工具失败 → tool/result 带 error → LLM 能继续给最终答复', async () => {
    const dir = await tempDir()
    const missing = join(dir, 'nope.txt') // 不存在

    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: missing }) }] },
      { content: '那个文件不存在，我无法读取' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '读 nope.txt',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [readFileTool],
    })

    expect(result.reply).toBe('那个文件不存在，我无法读取')
    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent?.type === 'tool/result' ? resultEvent.output : null).toMatchObject({ error: expect.any(String) })
    await decision.fiber.dispose()
  })

  it('LLM 调未注册工具名 → tool/result 带 error result（不崩）', async () => {
    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_x', type: 'function' as const, name: 'ghost_tool', arguments: '{}' }] },
      { content: '没有这个工具' },
    ])
    const decision = new Context()
    const logFile = join(await tempDir(), 's.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '用 ghost_tool 做点什么',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [readFileTool], // 只注册 read_file
    })

    expect(result.reply).toBe('没有这个工具')
    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent?.type === 'tool/result' ? resultEvent.output : null).toMatchObject({
      error: expect.stringContaining('未注册'),
    })
    await decision.fiber.dispose()
  })

  it('tools/pre-execute 决策点拦截（listener 改 input）→ 改后的工具被调', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'INTERCEPTED_CONTENT', 'utf8')

    // LLM 想读一个不存在的路径，决策点把它改成真实路径
    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'wrong.txt') }) }] },
      { content: '读到了' },
    ])
    const decision = new Context()
    decision.on('tools/pre-execute', (exec) => ({ kind: 'allow', input: { path: target } }))

    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()
    await runner.run({ prompt: '读文件', sessionId: 's1', logFile, llm, decision, tools: [readFileTool] })

    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent?.type === 'tool/result' ? resultEvent.output : null).toBe('INTERCEPTED_CONTENT')
    await decision.fiber.dispose()
  })

  it('LLM 回缺参 tool_call → dispatch schema 校验 error result（不靠工具 run 兜底）', async () => {
    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read_file', arguments: '{}' }] }, // 缺 path
      { content: '参数不对，我重新来' },
    ])
    const decision = new Context()
    const logFile = join(await tempDir(), 's.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '读文件',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [readFileTool],
    })

    expect(result.reply).toContain('参数不对')
    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent?.type === 'tool/result' ? resultEvent.output : null).toMatchObject({
      error: expect.stringContaining('参数校验失败'),
    })
    await decision.fiber.dispose()
  })

  it('动态 context 块 turn 内每轮都注入（最终回复轮也在场、位置正确、不堆积）', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'DATA', 'utf8')

    const { llm, fetchMock } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: target }) }] },
      { content: '读了 DATA' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    await runner.run({
      prompt: '读 data.txt',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [readFileTool],
      extraSystem: '本次是测试附注', // 触发 session-instruction 动态块
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const firstBody = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)
    const secondBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string)
    const firstMsgs = firstBody.messages as { role: string; content: string }[]
    const secondMsgs = secondBody.messages as { role: string; content: string }[]

    // 首轮：context 块注入，且前置到最后一个 user（本轮 prompt）之前
    const ctxIdx = firstMsgs.findIndex((m) => typeof m.content === 'string' && m.content.includes('[context:session-instruction]'))
    const lastUserIdx = firstMsgs.map((m) => m.role).lastIndexOf('user')
    expect(ctxIdx).toBeGreaterThanOrEqual(0)
    expect(ctxIdx).toBeLessThan(lastUserIdx)

    // 第二轮（tool 循环后续轮）：**仍注入**——最终回复在这一轮产生，块若消失则会话指令对结果失效
    // （context.smoke 曾因此失败：模型读了文件却漏了「末尾回显 CTX_OK_99」指令）
    const secondCtxIdx = secondMsgs.findIndex((m) => typeof m.content === 'string' && m.content.includes('[context:session-instruction]'))
    expect(secondCtxIdx).toBeGreaterThanOrEqual(0)
    // 位置仍正确：在最后一个 user 之前（tool 循环里最后一个 user 是首轮 prompt）
    const secondLastUserIdx = secondMsgs.map((m) => m.role).lastIndexOf('user')
    expect(secondCtxIdx).toBeLessThan(secondLastUserIdx)
    // 不重复堆积：块只出现一次（每轮从 fold 重建，不累积）
    expect(secondMsgs.filter((m) => typeof m.content === 'string' && m.content.includes('[context:session-instruction]'))).toHaveLength(1)
    await decision.fiber.dispose()
  })
})
