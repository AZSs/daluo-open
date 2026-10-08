import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { createAgentSession } from '../../src/session/agent-session.ts'
import { loadEvents } from '../../src/session/storage/jsonl.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 可嵌入的最小面：`createAgentSession` + 内存 session + 会话级订阅（`spec/embedding-sdk.md`，`G9-14`）。
 *
 * 判据全部钉在**真数据**上：真 `AgentRunner` + 脚本化 `LlmClient` + 真事件（订阅拿到的那份 = 日志那一份）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-session-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应（超出后重复最后一条）的 mock LLM。 */
function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): LlmClient {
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
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

const decisions: Context[] = []
function newDecision(): Context {
  const ctx = new Context()
  decisions.push(ctx)
  return ctx
}
afterEach(async () => {
  await Promise.all(decisions.splice(0).map((d) => d.fiber.dispose()))
})

describe('createAgentSession：可嵌入的最小面', () => {
  it('★ 三行跑起来（上游形态的最小复现）：工厂 → subscribe → run', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '你好，我是 daluo' }]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    session.subscribe((e) => seen.push(e))
    const out = await session.run('你好')

    expect(out.reply).toBe('你好，我是 daluo')
    expect(seen.length).toBeGreaterThan(0)
  })

  it('★ 省略 logFile ⇒ 内存会话：RunOutput.logFile 是标签、且盘上真的没有那个文件', async () => {
    const dir = await tempDir()
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const out = await session.run('问')

    expect(session.logFile.startsWith('memory:')).toBe(true)
    expect(out.logFile).toBe(session.logFile)
    // 内存会话不落盘：标签不是路径，临时目录里也一个文件都不该有。
    expect(existsSync(session.logFile)).toBe(false)
    expect(existsSync(join(dir, session.logFile))).toBe(false)
    expect(await readdir(dir)).toEqual([])
  })
})

describe('会话级订阅', () => {
  it('★ 订阅事件与日志逐字同源：内存会话的事件序列 === 文件会话日志的事件序列', async () => {
    const dir = await tempDir()

    const mem = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const got: SessionEvent[] = []
    mem.subscribe((e) => got.push(e))
    await mem.run('问')

    const file = join(dir, 's1.jsonl')
    const onDisk = createAgentSession({
      sessionId: 's1',
      logFile: file,
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    await onDisk.run('问')

    const logged = await loadEvents(file)
    expect(got.map((e) => e.type)).toEqual(logged.map((e) => e.type))
    expect(got.length).toBeGreaterThan(0)
  })

  it('★ 订一次、跨多次 run 都收得到；seq 承接（单调、不重号）', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '第一次' }, { content: '第二次' }]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    session.subscribe((e) => seen.push(e))

    await session.run('第一问')
    const afterFirst = seen.length
    await session.run('第二问')

    expect(afterFirst).toBeGreaterThan(0)
    expect(seen.length).toBeGreaterThan(afterFirst)
    expect(seen.map((e) => e.seq)).toEqual(seen.map((_, i) => i + 1))
    expect(new Set(seen.map((e) => e.sessionId))).toEqual(new Set(['s1']))
  })

  it('订阅者抛错不影响 run（隔离语义，同 RunRegistry.subscribe）', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    session.subscribe(() => {
      throw new Error('订阅者自己炸了')
    })
    session.subscribe((e) => seen.push(e))
    const out = await session.run('问')
    expect(out.reply).toBe('答')
    expect(seen.length).toBeGreaterThan(0)
  })

  it('退订后不再收到', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '第一次' }, { content: '第二次' }]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    const off = session.subscribe((e) => seen.push(e))
    await session.run('第一问')
    const afterFirst = seen.length
    off()
    await session.run('第二问')
    expect(afterFirst).toBeGreaterThan(0)
    expect(seen.length).toBe(afterFirst)
  })
})

describe('文件会话（回归护栏）', () => {
  it('★ 给 logFile ⇒ 落盘、可续跑：第二次沿用日志里的历史 sessionId', async () => {
    const dir = await tempDir()
    const file = join(dir, 's1.jsonl')

    const first = createAgentSession({
      sessionId: 's-original',
      logFile: file,
      llm: llmWith([{ content: '第一答' }]),
      decision: newDecision(),
    })
    const r1 = await first.run('第一问')
    expect(r1.sessionId).toBe('s-original')

    // 另一个工厂实例打开同一份日志：入参 id 与历史 id 不同 ⇒ 必须沿用历史 id（--resume 语义）。
    const second = createAgentSession({
      sessionId: 's-新开的',
      logFile: file,
      llm: llmWith([{ content: '第二答' }]),
      decision: newDecision(),
    })
    const r2 = await second.run('第二问')

    expect(r2.sessionId).toBe(r1.sessionId)
    const logged = await loadEvents(file)
    expect(logged.length).toBeGreaterThan(0)
    expect(new Set(logged.map((e) => e.sessionId))).toEqual(new Set(['s-original']))
  })
})
