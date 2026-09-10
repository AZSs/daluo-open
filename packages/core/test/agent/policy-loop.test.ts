import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { createPolicy } from '../../src/agent/policy.ts'

/** 权限策略 + tool 循环集成（spec/policy.md）：policy 挂 tools/pre-execute → 逃逸路径被拒 → tool/result error 回 LLM。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-pol-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant', content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('policy + tool 循环', () => {
  it('逃逸 cwd 的 read_file 被拒 → LLM 改允许路径 → 成功读到（spec 决策⑥）', async () => {
    const dir = await tempDir() // cwd（策略白名单）
    const cwd = dir
    const allowed = join(cwd, 'allowed.txt') // cwd 内（允许）
    await writeFile(allowed, 'ALLOWED_CONTENT', 'utf8')
    const outside = await tempDir() // cwd 外（victim 逃逸目标）
    const victim = join(outside, 'secret.txt')
    await writeFile(victim, 'TOP_SECRET', 'utf8')

    // 3 轮：逃逸路径被拒 → LLM 改 allowed 路径 → 成功 → 最终答复
    const llm = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: victim }) }] },
      { toolCalls: [{ id: 'call_2', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: allowed }) }] },
      { content: '读了 allowed 文件，内容是 ALLOWED_CONTENT' },
    ])
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd, forbiddenCommands: [] }))
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '读 secret.txt',
      sessionId: 's1', logFile, llm, decision,
      tools: [readFileTool],
    })

    // 最终 LLM 看到 allowed 内容（spec⑥：改允许路径→成功）
    expect(result.reply).toContain('ALLOWED_CONTENT')
    const log = await EventLog.restore(logFile)
    const toolResults = log.snapshot().filter((e) => e.type === 'tool/result')
    // 第一个 tool/result 是权限拒绝 error（逃逸 victim）
    expect(toolResults[0]?.type === 'tool/result' ? toolResults[0].output : null).toMatchObject({
      error: expect.stringContaining('权限拒绝'),
    })
    // 第二个 tool/result 是真读到 allowed（成功）
    expect(toolResults[1]?.type === 'tool/result' ? toolResults[1].output : null).toBe('ALLOWED_CONTENT')
    await decision.fiber.dispose()
  })
})
