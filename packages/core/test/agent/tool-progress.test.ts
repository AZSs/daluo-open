import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'

/**
 * 工具执行进度可见（spec/agent-complete.md G2）：run 期间经 onToolCall/onToolResult
 * 外发工具执行事件——用户能看到 agent 在 grep 还是在跑测试（此前只有 onAssistantText）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-toolprog-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应的 mock LLM（首次回 tool_calls，其后回最终文本）。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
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
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('工具进度回调（G2）', () => {
  it('成功工具调用 → onToolCall（开始）+ onToolResult（结束，含成败）各一次', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.txt')
    await writeFile(file, '内容', 'utf8')

    const events: { kind: 'call' | 'result'; toolName: string; ok?: boolean }[] = []
    const runner = new AgentRunner()
    const decision = new Context()
    await runner.run({
      prompt: '读文件',
      sessionId: 's1',
      logFile: join(dir, 's.jsonl'),
      llm: sequencedLlm([
        { toolCalls: [{ id: 'c1', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: file }) }] },
        { content: '读完了' },
      ]),
      decision,
      tools: [readFileTool],
      onToolCall: (e) => events.push({ kind: 'call', toolName: e.toolName }),
      onToolResult: (e) => events.push({ kind: 'result', toolName: e.toolName, ok: e.ok }),
    })
    await decision.fiber.dispose()

    expect(events).toEqual([
      { kind: 'call', toolName: 'read_file' },
      { kind: 'result', toolName: 'read_file', ok: true },
    ])
  })

  it('工具失败（参数校验错）→ onToolResult ok=false（用户能看到失败而非静默）', async () => {
    const dir = await tempDir()
    const events: { ok?: boolean; summary?: string }[] = []
    const runner = new AgentRunner()
    const decision = new Context()
    await runner.run({
      prompt: '读不存在的文件',
      sessionId: 's1',
      logFile: join(dir, 's.jsonl'),
      llm: sequencedLlm([
        { toolCalls: [{ id: 'c1', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: '/nope/missing' }) }] },
        { content: '失败' },
      ]),
      decision,
      tools: [readFileTool],
      onToolResult: (e) => events.push({ ok: e.ok, summary: e.summary }),
    })
    await decision.fiber.dispose()

    expect(events).toHaveLength(1)
    expect(events[0]!.ok).toBe(false) // 失败被外发（不静默）
  })

  it('onToolCall 收到工具名与参数摘要（供 UI 显示「在做什么」）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.txt')
    await writeFile(file, 'x', 'utf8')
    const calls: { toolName: string; summary: string }[] = []
    const runner = new AgentRunner()
    const decision = new Context()
    await runner.run({
      prompt: '读',
      sessionId: 's1',
      logFile: join(dir, 's.jsonl'),
      llm: sequencedLlm([
        { toolCalls: [{ id: 'c1', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: file }) }] },
        { content: 'ok' },
      ]),
      decision,
      tools: [readFileTool],
      onToolCall: (e) => calls.push({ toolName: e.toolName, summary: e.summary }),
    })
    await decision.fiber.dispose()

    expect(calls).toHaveLength(1)
    expect(calls[0]!.toolName).toBe('read_file')
    expect(calls[0]!.summary).toContain('a.txt') // 摘要含路径，人能看懂
  })

  it('未传回调 → 不炸（可选接缝，缺省静默）', async () => {
    const dir = await tempDir()
    const runner = new AgentRunner()
    const decision = new Context()
    await expect(
      runner.run({
        prompt: '直接答',
        sessionId: 's1',
        logFile: join(dir, 's.jsonl'),
        llm: sequencedLlm([{ content: '答' }]),
        decision,
        tools: [],
      }),
    ).resolves.toBeDefined()
    await decision.fiber.dispose()
  })

  it('并行多工具 → 每个都有 call/result（不丢事件）', async () => {
    const dir = await tempDir()
    const f1 = join(dir, 'a.txt')
    const f2 = join(dir, 'b.txt')
    await writeFile(f1, 'a', 'utf8')
    await writeFile(f2, 'b', 'utf8')

    const calls: string[] = []
    const results: string[] = []
    const runner = new AgentRunner()
    const decision = new Context()
    await runner.run({
      prompt: '读两个',
      sessionId: 's1',
      logFile: join(dir, 's.jsonl'),
      llm: sequencedLlm([
        {
          toolCalls: [
            { id: 'c1', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: f1 }) },
            { id: 'c2', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: f2 }) },
          ],
        },
        { content: 'done' },
      ]),
      decision,
      tools: [readFileTool],
      onToolCall: (e) => calls.push(e.toolName),
      onToolResult: (e) => results.push(e.toolName),
    })
    await decision.fiber.dispose()

    expect(calls).toEqual(['read_file', 'read_file'])
    expect(results).toEqual(['read_file', 'read_file'])
  })
})
