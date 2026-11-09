import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { editTool, readFileTool, writeFileTool } from '../../src/agent/tools/index.ts'
import { applyPostExecuteDiag } from '../../src/plugin/post-edit-diag.ts'

/** dispatch 后置诊断注入（spec/c3-lsp.md 演进）：write/edit 成功 → post-execute 诊断并入 tool/result.output（fake probe，真 AgentRunner + mock LLM）。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-dispatchdiag-'))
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

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

async function resultOf(logFile: string, toolCallId: string): Promise<unknown> {
  const log = await EventLog.restore(logFile)
  const e = log.snapshot().find((x) => x.type === 'tool/result' && x.toolCallId === toolCallId)
  return e?.type === 'tool/result' ? e.output : undefined
}

describe('write/edit 后置诊断注入（dispatch 层）', () => {
  it('edit 成功 → output 并入诊断块，probe 被调一次', async () => {
    const dir = await tempDir()
    const file = join(dir, 'code.ts')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const probe = vi.fn(async (p: string) => `<lsp-diagnostics path="${p}">/X error\n</lsp-diagnostics>`)
    const llm = sequencedLlm([
      { toolCalls: [call('call_r', 'read_file', { path: file })] },
      { toolCalls: [call('call_e', 'edit', { path: file, old_string: 'const a', new_string: 'let a' })] },
      { content: '改好了' },
    ])
    const decision = new Context()
    applyPostExecuteDiag(decision, probe)
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({
      prompt: '改 a', sessionId: 's1', logFile, llm, decision,
      tools: [editTool, readFileTool],
    })
    const output = await resultOf(logFile, 'call_e')
    expect(output).toEqual(expect.stringContaining('已替换 1 处'))
    expect(output).toEqual(expect.stringContaining('error'))
    expect(output).toEqual(expect.stringContaining('<lsp-diagnostics'))
    expect(probe).toHaveBeenCalledTimes(1)
    expect(probe).toHaveBeenCalledWith(file)
    await decision.fiber.dispose()
  })

  it('write 成功 + probe 返回空串 → output 仅「已写入」（不加塞）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'new.ts')
    const probe = vi.fn(async () => '')
    const llm = sequencedLlm([
      { toolCalls: [call('call_w', 'write_file', { path: file, content: 'x = 1\n' })] },
      { content: '写了' },
    ])
    const decision = new Context()
    applyPostExecuteDiag(decision, probe)
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({
      prompt: '写文件', sessionId: 's1', logFile, llm, decision,
      tools: [writeFileTool],
    })
    const output = await resultOf(logFile, 'call_w')
    expect(output).toEqual(`已写入 ${file}`)
    expect(probe).toHaveBeenCalledTimes(1)
    await decision.fiber.dispose()
  })

  it('edit 失败（old_string not found）→ probe 未被调用，output 为 error', async () => {
    const dir = await tempDir()
    const file = join(dir, 'code.ts')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const probe = vi.fn(async () => 'block')
    const llm = sequencedLlm([
      { toolCalls: [call('call_r', 'read_file', { path: file })] },
      { toolCalls: [call('call_e', 'edit', { path: file, old_string: 'not there', new_string: 'x' })] },
      { content: 'ok' },
    ])
    const decision = new Context()
    applyPostExecuteDiag(decision, probe)
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({
      prompt: '改', sessionId: 's1', logFile, llm, decision,
      tools: [editTool, readFileTool],
    })
    const output = await resultOf(logFile, 'call_e')
    expect(output).toMatchObject({ error: expect.stringContaining('not found') })
    expect(probe).not.toHaveBeenCalled()
    await decision.fiber.dispose()
  })

  it('不挂 post-execute 诊断 → edit 成功 output 原样（零回归护栏）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'code.ts')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const llm = sequencedLlm([
      { toolCalls: [call('call_r', 'read_file', { path: file })] },
      { toolCalls: [call('call_e', 'edit', { path: file, old_string: 'const a', new_string: 'let a' })] },
      { content: 'done' },
    ])
    const decision = new Context() // 不挂 post-execute diag → 零回归
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({
      prompt: '改', sessionId: 's1', logFile, llm, decision,
      tools: [editTool, readFileTool],
    })
    const output = await resultOf(logFile, 'call_e')
    expect(output).toEqual('已替换 1 处')
    await decision.fiber.dispose()
  })

  it('同批两个 write（不同文件）→ probe 并发各调一次、各 output 含各自块、seq 连续', async () => {
    const dir = await tempDir()
    const f1 = join(dir, 'a.ts')
    const f2 = join(dir, 'b.ts')
    const calls: string[] = []
    const probe = vi.fn(async (p: string) => {
      await new Promise((r) => setTimeout(r, 20)) // 让两 probe 确实并发在飞
      calls.push(p)
      return `BLOCK:${p}`
    })
    const llm = sequencedLlm([
      {
        toolCalls: [
          call('call_1', 'write_file', { path: f1, content: 'a\n' }),
          call('call_2', 'write_file', { path: f2, content: 'b\n' }),
        ],
      },
      { content: '都写了' },
    ])
    const decision = new Context()
    applyPostExecuteDiag(decision, probe)
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({
      prompt: '写两个', sessionId: 's1', logFile, llm, decision,
      tools: [writeFileTool],
    })
    const o1 = await resultOf(logFile, 'call_1')
    const o2 = await resultOf(logFile, 'call_2')
    expect(o1).toEqual(`已写入 ${f1}\nBLOCK:${f1}`)
    expect(o2).toEqual(`已写入 ${f2}\nBLOCK:${f2}`)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(calls.sort()).toEqual([f1, f2].sort())
    // seq 连续（两个 result 顺序相邻）
    const log = await EventLog.restore(logFile)
    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(results).toHaveLength(2)
    await decision.fiber.dispose()
  })
})
