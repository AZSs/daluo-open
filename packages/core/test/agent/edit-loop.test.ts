import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { editTool, readFileTool, writeFileTool } from '../../src/agent/tools/index.ts'

/** read-first 门集成（spec/edit-tool.md）：edit 未 read_file 被拦、read 后放行（AgentRunner + mock LLM）。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-editloop-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): {
  llm: LlmClient
} {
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
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock) }
}

describe('read-first 门（dispatch 层）', () => {
  it('未 read_file 直接 edit → 被拦（tool/result error 需先 read）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'code.ts')
    await writeFile(file, 'const a = 1\n', 'utf8')

    // mock LLM：第一轮直接发 edit（没先 read）
    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'edit', arguments: JSON.stringify({ path: file, old_string: 'const a', new_string: 'let a' }) }] },
      { content: '需要先读文件' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()

    const result = await runner.run({
      prompt: '把 const a 改成 let a', sessionId: 's1', logFile, llm, decision,
      tools: [editTool, readFileTool],
    })

    // edit 被 read-first 门拦 → tool/result 带需先 read error → LLM 承认需先读
    expect(result.reply).toContain('先读')
    const log = await EventLog.restore(logFile)
    const deniedEdit = log.snapshot().find(
      (e) => e.type === 'tool/result' && e.toolCallId === 'call_1',
    )
    expect(deniedEdit?.type === 'tool/result' ? deniedEdit.output : null).toMatchObject({
      error: expect.stringContaining('需先 read_file'),
    })
    // 文件未被改（edit 没执行）
    await expect(import('node:fs/promises').then((fs) => fs.readFile(file, 'utf8'))).resolves.toBe('const a = 1\n')
    await decision.fiber.dispose()
  })

  it('read_file 后 edit → 放行改成功', async () => {
    const dir = await tempDir()
    const file = join(dir, 'code.ts')
    await writeFile(file, 'const a = 1\n', 'utf8')

    // mock LLM：read_file 成功后 edit
    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_r', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: file }) }] },
      { toolCalls: [{ id: 'call_e', type: 'function' as const, name: 'edit', arguments: JSON.stringify({ path: file, old_string: 'const a', new_string: 'let a' }) }] },
      { content: '改好了' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()

    const result = await runner.run({
      prompt: '读后改 const a 为 let a', sessionId: 's1', logFile, llm, decision,
      tools: [editTool, readFileTool],
    })

    expect(result.reply).toContain('改好')
    // edit 成功执行（文件内容更新）
    await expect(import('node:fs/promises').then((fs) => fs.readFile(file, 'utf8'))).resolves.toBe('let a = 1\n')
    const log = await EventLog.restore(logFile)
    const editResult = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'call_e')
    expect(editResult?.type === 'tool/result' ? editResult.output : null).not.toMatchObject({ error: expect.anything() })
    await decision.fiber.dispose()
  })

  /**
   * **跨轮**（2026-10-22 改判，证据在真实会话日志里）：同一会话里第一轮 read 过、第二轮 edit 要放行。
   *
   * 从前 readSet 每 run 新建 ⇒ 这条会被拒「需先 read_file」。真日志里量到 10 次这类拒绝，其中 8 次
   * 是同路径**上一轮确实读过**（一份会话里 `read_file` 154 次、`cua-driver.ts` 整份读了 36 次）。
   * 判据钉的是**跨 run 的存活**：两轮之间没有任何 read，第二轮必须能改。
   */
  it('★ 跨 run：上一轮 read 过，这一轮 edit 不再被拒（会话级凭据）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'code.ts')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()

    // 第一轮：只 read
    const 一 = sequencedLlm([
      { toolCalls: [{ id: 'call_r', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: file }) }] },
      { content: '读到了' },
    ])
    await runner.run({ prompt: '读一下', sessionId: 's1', logFile, llm: 一.llm, decision, tools: [editTool, readFileTool] })

    // 第二轮：直接 edit（中间没有任何 read）
    const 二 = sequencedLlm([
      { toolCalls: [{ id: 'call_e', type: 'function' as const, name: 'edit', arguments: JSON.stringify({ path: file, old_string: 'const a', new_string: 'let a' }) }] },
      { content: '改好了' },
    ])
    await runner.run({ prompt: '改成 let', sessionId: 's1', logFile, llm: 二.llm, decision, tools: [editTool, readFileTool] })

    const log = await EventLog.restore(logFile)
    const editResult = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'call_e')
    expect(editResult?.type === 'tool/result' ? editResult.output : null, '★ 上一轮读过仍被拒：凭据没跨 run').not.toMatchObject({ error: expect.anything() })
    await expect(readFile(file, 'utf8'), '文件真被改了').resolves.toBe('let a = 1\n')
    await decision.fiber.dispose()
  })

  /** 凭据**按会话**分：另一个会话（同一个 runner 实例）没读过 ⇒ 照拒，不能串。 */
  it('★ 凭据不串会话：同一 runner 里另一个 sessionId 仍要 read', async () => {
    const dir = await tempDir()
    const file = join(dir, 'code.ts')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()

    const 一 = sequencedLlm([
      { toolCalls: [{ id: 'call_r', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: file }) }] },
      { content: '读到了' },
    ])
    await runner.run({ prompt: '读一下', sessionId: 's1', logFile, llm: 一.llm, decision, tools: [editTool, readFileTool] })

    const 二 = sequencedLlm([
      { toolCalls: [{ id: 'call_e2', type: 'function' as const, name: 'edit', arguments: JSON.stringify({ path: file, old_string: 'const a', new_string: 'let a' }) }] },
      { content: '没读' },
    ])
    // 另一个会话 = 另一份日志（同一个 logFile 会被 `ensureSession` 认成同一个会话，那正是它该做的）
    const logFile2 = join(dir, 's2.jsonl')
    await runner.run({ prompt: '另一个会话改', sessionId: 's2', logFile: logFile2, llm: 二.llm, decision, tools: [editTool, readFileTool] })

    const log = await EventLog.restore(logFile2)
    const denied = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'call_e2')
    expect(denied?.type === 'tool/result' ? denied.output : null, '★ 凭据串到了另一个会话').toMatchObject({
      error: expect.stringContaining('需先 read_file'),
    })
    await expect(readFile(file, 'utf8'), '文件不该被改').resolves.toBe('const a = 1\n')
    await decision.fiber.dispose()
  })

  it('write_file 覆盖已存在文件但未先 read_file → 被拦（dispatch 文件门）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'doc.txt')
    await writeFile(file, '旧内容\n', 'utf8')

    // mock LLM：第一轮直接 write（覆盖，没先 read）
    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_w', type: 'function' as const, name: 'write_file', arguments: JSON.stringify({ path: file, content: '新内容\n' }) }] },
      { content: '需要先读' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()

    const result = await runner.run({
      prompt: '覆盖 doc.txt', sessionId: 's1', logFile, llm, decision,
      tools: [editTool, readFileTool, writeFileTool],
    })

    expect(result.reply).toContain('先读')
    const log = await EventLog.restore(logFile)
    const denied = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'call_w')
    expect(denied?.type === 'tool/result' ? denied.output : null).toMatchObject({
      error: expect.stringContaining('需先 read_file'),
    })
    // 文件未被覆盖（旧内容保留）
    await expect(import('node:fs/promises').then((fs) => fs.readFile(file, 'utf8'))).resolves.toBe('旧内容\n')
    await decision.fiber.dispose()
  })
})
