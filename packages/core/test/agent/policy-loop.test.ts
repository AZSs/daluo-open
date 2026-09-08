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

/** 权限策略 + tool 循环集成（spec/policy.md）：policy 挂 before/tool → 逃逸路径被拒 → tool/result error 回 LLM。 */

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
  it('逃逸 cwd 的 read_file 被拒 → tool/result 带权限 error → LLM 看错给最终答复', async () => {
    const dir = await tempDir() // cwd（策略白名单）
    const cwd = dir
    const outside = await tempDir() // cwd 外（独立 mkdtemp，victim 逃逸目标）
    const victim = join(outside, 'secret.txt')
    await writeFile(victim, 'TOP_SECRET', 'utf8')

    const llm = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: victim }) }] },
      { content: '我没有权限读那个文件，它在工作目录之外' },
    ])
    const decision = new Context()
    decision.on('before/tool', createPolicy({ cwd, forbiddenCommands: [] }))
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '读 secret.txt',
      sessionId: 's1', logFile, llm, decision,
      tools: [readFileTool],
    })

    // LLM 收到权限错误后正确回应（没读到内容）
    expect(result.reply).toContain('没有权限')
    const log = await EventLog.restore(logFile)
    const denied = log.snapshot().find((e) => e.type === 'tool/result')
    expect(denied?.type === 'tool/result' ? denied.output : null).toMatchObject({
      error: expect.stringContaining('权限拒绝'),
    })
    await decision.fiber.dispose()
  })
})
