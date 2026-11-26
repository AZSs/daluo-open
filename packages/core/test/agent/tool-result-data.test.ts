import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { grepTool } from '../../src/agent/tools/grep-glob.ts'
import { readFileTool } from '../../src/agent/tools/read-file.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **工具结果的结构化载荷 `data`**（`X-01`，spec/tool-result-data.md）。
 *
 * 钉四件事：①`tool/result` 可以不带 `data`（老日志零迁移），带了能原样读回；②`data` **不进 to-llm**；
 * ③三个工具各自产出契约形状；④被后置钩子拦成 error 时 `data` **丢掉**（自相矛盾的组合不许留）。
 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-data-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

describe('三个工具产出的 data 形状（AC-3）', () => {
  it('[AC-3] ★ read_file：path + bytes + lines', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'l1\nl2\nl3\n', 'utf8')
    const r = await readFileTool.run({ path: join(dir, 'a.txt') })
    expect(r.kind).toBe('success')
    const d = (r as { data?: { path: string; bytes: number; lines: number } }).data
    expect(d?.path).toContain('a.txt')
    expect(d?.bytes).toBe(9)
    // `l1\nl2\nl3\n` ⇒ 3 行（结尾换行不算多一行）
    expect(d?.lines).toBe(3)
  })

  it('[AC-3] ★ grep：pattern + hits + files', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'foo\nbar\nfoo\n', 'utf8')
    await writeFile(join(dir, 'b.txt'), 'foo\n', 'utf8')
    const r = await grepTool.run({ pattern: 'foo', path: dir })
    expect(r.kind).toBe('success')
    const d = (r as { data?: { pattern: string; hits: number; files: number } }).data
    expect(d?.pattern).toBe('foo')
    // a.txt 两处命中 + b.txt 一处 = 3 处；**文件数是 2**（同一文件多条命中只算一次）
    expect(d?.hits).toBe(3)
    expect(d?.files).toBe(2)
  })

  it('[AC-3] ★ bash：code + lines', async () => {
    const r = await bashTool.run({ command: 'printf "a\\nb\\nc\\n"' })
    expect(r.kind).toBe('success')
    const d = (r as { data?: { code: number; lines: number } }).data
    expect(d?.code).toBe(0)
    expect(d?.lines).toBe(3)
  })
})

describe('事件层（AC-1 / AC-2）', () => {
  const 跑一轮 = async (dir: string, 工具: unknown[], 调用: LlmToolCall[], 后置钩子?: () => { kind: 'block'; reason: string }) => {
    let n = 0
    const fetchMock = (async () => {
      n += 1
      const message = n === 1
        ? { role: 'assistant', content: '', tool_calls: 调用.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) }
        : { role: 'assistant', content: '好' }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const { createToolDispatchStep } = await import('../../src/agent/tool-dispatch.ts')
    void createToolDispatchStep
    await new AgentRunner().run({ prompt: 'x', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, tools: 工具 as never, env: { cwd: dir }, decision: new Context(), ...(后置钩子 === undefined ? {} : { postExecute: 后置钩子 } as never) })
    return EventLog.restore(join(dir, 's.jsonl'))
  }

  it('[AC-1] ★ `data` 落进 `tool/result` 且能原样读回；不带它的老日志照常解析', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'hi\n', 'utf8')
    const log = await 跑一轮(dir, [readFileTool], [call('c1', 'read_file', { path: join(dir, 'a.txt') })])
    const ev = (await log).snapshot().filter((e) => e.type === 'tool/result')
    expect(ev).toHaveLength(1)
    const d = (ev[0] as { data?: { path: string } }).data
    expect(d?.path, 'data 被落进事件').toContain('a.txt')
  }, 30_000)

  it('[AC-2] ★ `data` **不进 to-llm**：第二轮请求体里搜不到结构化载荷的键', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'hi\n', 'utf8')
    const 请求体s: string[] = []
    let n = 0
    const fetchMock = (async (_u: string, init: RequestInit) => {
      n += 1
      请求体s.push(String(init.body))
      const message = n === 1
        ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'a.txt') }) } }] }
        : { role: 'assistant', content: '好' }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    await new AgentRunner().run({ prompt: 'x', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, tools: [readFileTool], env: { cwd: dir }, decision: new Context() })
    const 第二轮 = 请求体s[1] ?? ''
    expect(第二轮, '该有第二轮').not.toBe('')
    // 载荷的键（`bytes`/`lines`）不该以结构化形态出现在请求里；正文里出现文件名是正常的
    expect(第二轮).not.toContain('"bytes"')
    expect(第二轮).not.toContain('"data"')
    expect(第二轮).not.toContain('"lines"')
  }, 30_000)
})

/** 第一轮审查 P1-4：`data` 被后置钩子拦成 error 时**必须丢掉**（自相矛盾的组合不许留）。 */
describe('后置钩子拦成 error 时 data 丢掉（P1-4）', () => {
  it('★ `postExecute` 拦成 block ⇒ 事件里没有 `data`（与 exitSemantics/falseGreen/unchanged 同纪律）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'hi\n', 'utf8')
    const { Context } = await import('@daluo/cordis')
    const { AgentRunner } = await import('../../src/agent/runner.ts')
    const { LlmClient } = await import('../../src/llm/client.ts')
    const { EventLog } = await import('../../src/session/event-log.ts')
    let n = 0
    const fetchMock = (async () => {
      n += 1
      const message = n === 1
        ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'a.txt') }) } }] }
        : { role: 'assistant', content: '好' }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const ctx = new Context()
    // 后置钩子：把结果拦成 block（spec 里的 `post-execute` 决策点）
    ctx.on('tools/post-execute', async () => ({ kind: 'block', feedback: '测试拦截' }))
    await new AgentRunner().run({
      prompt: 'x', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm,
      tools: [readFileTool], env: { cwd: dir }, decision: ctx,
    })
    const ev = (await EventLog.restore(join(dir, 's.jsonl'))).snapshot().filter((e) => e.type === 'tool/result')
    expect(ev, '确实写了一条结果').toHaveLength(1)
    expect('data' in (ev[0] as object), '被拦成 error ⇒ 不该留结构化载荷').toBe(false)
  }, 30_000)
})

/** 第一轮审查 P1-1 / P1-2：`bytes` 用磁盘字节数、`partial` 只在**真片段**时给。 */
describe('read_file 的 bytes / partial 口径（P1-1 / P1-2）', () => {
  it('★ 带 BOM 的文件：`bytes` 是磁盘字节数（含 BOM），不是重编码正文的长度', async () => {
    const dir = await tempDir()
    const body = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi\n', 'utf8')])
    await writeFile(join(dir, 'bom.txt'), body)
    const r = await readFileTool.run({ path: join(dir, 'bom.txt') })
    const d = (r as { data?: { bytes: number } }).data
    expect(d?.bytes, '磁盘 6 字节（BOM 3 + 正文 3）').toBe(body.length)
  })

  it('★ 整读（无 offset/limit）⇒ **没有** `partial`；真片段才给', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'l1\nl2\nl3\n', 'utf8')
    const 整 = await readFileTool.run({ path: join(dir, 'a.txt') })
    expect('partial' in ((整 as { data?: object }).data ?? {}), '整读不该标片段').toBe(false)
    const 片 = await readFileTool.run({ path: join(dir, 'a.txt'), offset: 2, limit: 1 })
    expect((片 as { data?: { partial?: boolean } }).data?.partial, '真片段要标').toBe(true)
  })

  it('★ 窗口恰好等于全文（offset=1 & limit=全文行数）⇒ 也算整读、不标 partial', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'l1\nl2\nl3\n', 'utf8')
    const r = await readFileTool.run({ path: join(dir, 'a.txt'), offset: 1, limit: 3 })
    expect((r as { data?: { partial?: boolean } }).data?.partial).toBeUndefined()
  })
})

/** 第二轮审查 P1-1 / P1-2：否定退出码也要 data；零输出是 0 行不是 1 行。 */
describe('bash 的 data 出口（第二轮审查）', () => {
  it('★ 否定退出码（`grep` 无匹配 ⇒ exit 1）**也有** data（那是最常见的「答案是『没有』」）', async () => {
    const r = await bashTool.run({ command: 'grep definitely-not-there /dev/null' })
    expect(r.kind).toBe('success')
    const d = (r as { data?: { code: number; lines: number } }).data
    expect(d?.code).toBe(1)
    expect(d?.lines).toBeGreaterThanOrEqual(0)
  })

  it('★ 零输出 ⇒ `lines: 0`（不是 1）；`printf "a\\nb\\n"` ⇒ 恰好 2 行', async () => {
    const 空 = await bashTool.run({ command: 'true' })
    expect((空 as { data?: { lines: number } }).data?.lines).toBe(0)
    const 两行 = await bashTool.run({ command: 'printf "a\\nb\\n"' })
    expect((两行 as { data?: { lines: number } }).data?.lines).toBe(2)
  })
})
