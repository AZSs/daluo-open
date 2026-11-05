import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { 整份查看的文件 } from '../../src/agent/shell-views.ts'
import { bashTool, readFileTool, writeFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * `cat` 看过也算「读过」（`G2-10`，spec/tools.md 演进节）。
 *
 * 缺口：read-first 门只认 `read_file` —— 模型用 `bash cat` 看过内容后，`write_file` 仍被拒
 * （「需先 read_file」），于是它只好再 read 一遍（同一份内容进上下文两次）。
 *
 * 三条判据一起钉住「**只有整份、完整到达**才算」：纯 `cat <一个文件>` 且输出没被预算截断 ⇒ 算；
 * 被换 stub / 带管道 / 多参数 / 用 head ⇒ **不算**（保守方向 —— 局部视图当整份会让门形同虚设）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-catread-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

/** 跑一轮：bash 命令 → write_file（同一文件）。返回两个 tool/result 的 output。 */
async function 跑(cwd: string, 命令: string, 文件: string): Promise<Map<string, unknown>> {
  let i = 0
  const responses: { content?: string; toolCalls?: LlmToolCall[] }[] = [
    { toolCalls: [call('b1', 'bash', { command: 命令 })] },
    { toolCalls: [call('w1', 'write_file', { path: 文件, content: '改过了\n' })] },
    { content: '好' },
  ]
  const fetchMock = (async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant', content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  const decision = new Context()
  const logFile = join(cwd, 's.jsonl')
  await new AgentRunner().run({
    prompt: '看一眼再改', sessionId: 's1', logFile,
    llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
    decision, tools: [bashTool, writeFileTool, readFileTool], env: { cwd }, requireGoalCompletion: false,
  })
  await decision.fiber.dispose()
  const log = await EventLog.restore(logFile)
  const m = new Map<string, unknown>()
  for (const e of log.snapshot()) if (e.type === 'tool/result') m.set(e.toolCallId, e.output)
  return m
}

describe('整份查看的识别（纯函数）', () => {
  it('只认最朴素那一种：单段 cat + 恰好一个非选项参数', () => {
    expect(整份查看的文件('cat a.txt')).toBe('a.txt')
    expect(整份查看的文件('  cat /abs/path.ts  ')).toBe('/abs/path.ts')
    // 局部视图 / 组合 / 动态 —— 一律不算
    for (const c of ['cat a.txt | head -5', 'cat a.txt > b.txt', 'head -5 a.txt', 'grep x a.txt', 'cat a.txt b.txt', 'cat $F', 'cat a.txt && echo ok', 'cat <<EOF']) {
      expect(整份查看的文件(c), c).toBeUndefined()
    }
  })
})

describe.skipIf(!有可用POSIX壳()) ('整份 `cat` 之后 write_file 放行（G2-10）', () => {
  it('★ `cat <文件>`（输出完整）⇒ 之后 write 该文件**不再要求 read_file**，且内容真写进去了', async () => {
    const cwd = await tempDir()
    const 文件 = join(cwd, 'a.txt')
    await writeFile(文件, '原文\n', 'utf8')
    const 结果 = await 跑(cwd, `cat ${文件}`, 文件)
    expect(String(结果.get('w1')), 'write 该成功（不再被 read-first 拒）').toContain('已写入')
    expect(await (await import('node:fs/promises')).readFile(文件, 'utf8')).toBe('改过了\n')
  }, 30_000)

  it('★ 被预算截断的查看**不算读过**（`cat` 一个大文件 ⇒ write 仍被拒）', async () => {
    const cwd = await tempDir()
    const 文件 = join(cwd, 'big.txt')
    await writeFile(文件, `${'x'.repeat(120_000)}\n`, 'utf8')
    const 结果 = await 跑(cwd, `cat ${文件}`, 文件)
    const 写结果 = JSON.stringify(结果.get('w1'))
    expect(写结果, '截断的查看不当「读过整份」').toContain('需先 read_file')
  }, 30_000)

  it('★ 管道 / 局部视图 **不算读过**（`cat f | head` ⇒ write 仍被拒）', async () => {
    const cwd = await tempDir()
    const 文件 = join(cwd, 'a.txt')
    await writeFile(文件, '原文\n', 'utf8')
    const 结果 = await 跑(cwd, `cat ${文件} | head -1`, 文件)
    expect(JSON.stringify(结果.get('w1'))).toContain('需先 read_file')
  }, 30_000)

  it('★ shell 的戳**不参与 read 去重**：之后 `read_file` 仍返回正文（不是「内容未变」的 stub）', async () => {
    const cwd = await tempDir()
    const 文件 = join(cwd, 'a.txt')
    await writeFile(文件, '原文\n', 'utf8')
    // 一轮里：bash cat → read_file（整读）→ 收尾
    let i = 0
    const responses: { content?: string; toolCalls?: LlmToolCall[] }[] = [
      { toolCalls: [call('b1', 'bash', { command: `cat ${文件}` })] },
      { toolCalls: [call('r1', 'read_file', { path: 文件 })] },
      { content: '好' },
    ]
    const fetchMock = (async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{
          index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant', content: r.content ?? null,
            ...(r.toolCalls
              ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
              : {}),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const decision = new Context()
    const logFile = join(cwd, 's2.jsonl')
    await new AgentRunner().run({
      prompt: '看一眼再读', sessionId: 's2', logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision, tools: [bashTool, readFileTool], env: { cwd }, requireGoalCompletion: false,
    })
    await decision.fiber.dispose()
    const log = await EventLog.restore(logFile)
    const 读 = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'r1')
    const 正文 = String(读?.type === 'tool/result' ? 读.output : '')
    expect(正文, 'shell 的戳不该让 read_file 变成「内容未变」stub').toContain('原文')
  }, 30_000)
})
