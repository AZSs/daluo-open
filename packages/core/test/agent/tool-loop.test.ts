import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import type { Tool } from '../../src/agent/tool.ts'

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
          ...(r.toolCalls ? { reasoning_content: '测试工具调用思考' } : {}),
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

/** 工具自带呈现元数据（spec/tool-registry.md 演进）：dispatch 把 present(input) 写进 tool/result。 */
describe('工具自带人话标题（present）', () => {
  it('★ 工具声明的 present 落进 tool/result.present；没声明的不带这个字段（可选，不破老行为）', async () => {
    const dir = await tempDir()
    const 造工具 = (name: string, 带呈现: boolean): Tool =>
      ({
        name, description: '演示', readOnly: true,
        parameters: { type: 'object', properties: { x: { type: 'string' } } },
        ...(带呈现 ? { present: (input: Record<string, unknown>) => ({ title: `演示：${String(input.x ?? '')}`, kind: 'demo' }) } : {}),
        run: async () => ({ ok: true, output: 'done' }),
      }) as unknown as Tool
    // 跑两遍：一遍带 present、一遍不带（对照），各自读回 tool/result
    for (const 带呈现 of [true, false]) {
      const 名 = 带呈现 ? 'present_tool' : 'plain_tool'
      let call = 0
      const llm = {
        model: 'm',
        complete: async () => {
          call += 1
          return call === 1
            ? { content: '', finishReason: 'tool_calls', tool_calls: [{ id: `call_${名}`, name: 名, arguments: JSON.stringify({ x: '参数' }) }] }
            : { content: '好了', finishReason: 'stop' }
        },
      } as unknown as Parameters<AgentRunner['run']>[0]['llm']
      const decision = new Context()
      const logFile = join(dir, `${名}.jsonl`)
      await new AgentRunner().run({
        prompt: '跑', sessionId: 名, logFile, llm, decision,
        tools: [造工具(名, 带呈现)] as unknown as Parameters<AgentRunner['run']>[0]['tools'],
      })
      const log = await EventLog.restore(logFile)
      const 结果 = log.snapshot().find((e) => e.type === 'tool/result')
      expect(结果 !== undefined, `${名} 应当有 tool/result`).toBe(true)
      if (结果 !== undefined && 结果.type === 'tool/result') {
        if (带呈现) expect(结果.present, '声明了 present → 落进事件（呈现层优先用它）').toEqual({ title: '演示：参数', kind: 'demo' })
        else expect(结果.present, '没声明 → 不带这个字段（可选字段，老行为不破）').toBeUndefined()
      }
      await decision.fiber.dispose()
    }
  }, 60_000)
})

describe('tool 循环', () => {
  it('LLM 要求读文件 → 工具执行 → tool/result 落日志 → 再 request 得最终文本', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'SECRET_CONTENT', 'utf8')

    const { llm, fetchMock } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read', arguments: JSON.stringify({ path: target }) }] },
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
    // 2026-09-17 翻面：request 前先记 prompt/system（决策 49）
    // 2026-09-21 翻面：多一条 context/injected（决策 7：动态块落日志；**只在首轮**——块不变就不重复追加）
    // 2026-10-14 翻面：工具结果之前多一条 `tool/batch`（G8-33 批边界；记「哪些调用是一起跑的」）
    // 2026-11-19 翻面：工具执行前多一条 `tool/intent`（P0-1 执行意图；在批边界/结果之前）
    expect(types).toEqual(['session/created', 'message/user', 'prompt/system', 'context/injected', 'message/assistant', 'tool/intent', 'tool/batch', 'tool/result', 'message/assistant'])
    // fold 态 toolCalls 有结果
    expect(log.state.toolCalls.get('call_1')?.output).toBe('SECRET_CONTENT')
    await decision.fiber.dispose()
  })

  it('★ 执行意图先于执行与结果落盘（P0-1）：`tool/intent` 在 tool/batch / tool/result 之前，且只落参数摘要', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'X', 'utf8')
    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read', arguments: JSON.stringify({ path: target }) }] },
      { content: '看完了' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({ prompt: '读', sessionId: 's1', logFile, llm, decision, tools: [readFileTool] })

    const log = await EventLog.restore(logFile)
    const events = log.snapshot()
    const 意图位 = events.findIndex((e) => e.type === 'tool/intent')
    const 批位 = events.findIndex((e) => e.type === 'tool/batch')
    const 结果位 = events.findIndex((e) => e.type === 'tool/result')
    expect(意图位, '应当落 tool/intent').toBeGreaterThan(-1)
    expect(意图位, '意图在批边界之前（批边界是执行完之后才落的）').toBeLessThan(批位)
    expect(意图位, '意图在结果之前').toBeLessThan(结果位)

    const 意图 = events[意图位]!
    expect(意图.type).toBe('tool/intent')
    if (意图.type === 'tool/intent') {
      expect(意图.toolCallId).toBe('call_1')
      expect(意图.toolName).toBe('read')
      const 参数 = JSON.stringify({ path: target })
      expect(意图.inputDigest, '摘要 = 参数 JSON 的 sha256（确定性）').toBe(createHash('sha256').update(参数, 'utf8').digest('hex'))
      expect(意图.inputChars).toBe(参数.length)
      expect(意图, '不落原参数（意图只回答「开始过没有」）').not.toHaveProperty('input')
    }
    // 投影侧也认得它（恢复判据读的是 fold 态，不是原始事件）
    expect(log.state.toolCalls.get('call_1')?.intent?.inputChars).toBe(JSON.stringify({ path: target }).length)
    await decision.fiber.dispose()
  }, 60_000)

  it('工具失败 → tool/result 带 error → LLM 能继续给最终答复', async () => {
    const dir = await tempDir()
    const missing = join(dir, 'nope.txt') // 不存在

    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read', arguments: JSON.stringify({ path: missing }) }] },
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
      tools: [readFileTool], // 只注册 read
    })

    expect(result.reply).toBe('没有这个工具')
    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent?.type === 'tool/result' ? resultEvent.output : null).toMatchObject({
      error: expect.stringContaining('未注册'),
    })
    await decision.fiber.dispose()
  })

  it('工具名大小写归一（T-05）：模型写 Read ⇒ 按 read 执行，日志留 rawToolName', async () => {
    const dir = await tempDir()
    const target = join(dir, 'a.txt')
    await writeFile(target, 'hello', 'utf8')

    const { llm } = sequencedLlm([
      // 模型带的是 Claude Code 的写法（大写 R）
      { toolCalls: [{ id: 'call_c1', type: 'function' as const, name: 'Read', arguments: JSON.stringify({ path: target }) }] },
      { content: '读到了' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '读 a.txt', sessionId: 's1', logFile, llm, decision, tools: [readFileTool],
    })

    expect(result.reply).toBe('读到了')
    const 事件 = (await EventLog.restore(logFile)).snapshot()
    // 取**真正的 tool-call 块**再断言字段（不在整条事件 JSON 上做子串匹配——
    // 否则 input 里恰好含 `"toolName":"read"` 的文本会蒙混通过）。
    const 块 = 事件
      .filter((e) => e.type === 'message/assistant')
      .flatMap((e) => (e.type === 'message/assistant' ? e.content : []))
      .find((p) => p.type === 'tool-call') as { toolName?: string; rawToolName?: string } | undefined
    expect(块?.toolName).toBe('read')
    expect(块?.rawToolName).toBe('Read')
    // 且真的执行了（不是「未注册」）
    const 结果 = 事件.find((e) => e.type === 'tool/result')
    expect(JSON.stringify(结果)).toContain('hello')
    expect(JSON.stringify(结果)).not.toContain('未注册')
    await decision.fiber.dispose()
  })

  it('模型写的就是规范名 ⇒ 不写 rawToolName（反向自检）', async () => {
    const dir = await tempDir()
    const target = join(dir, 'a.txt')
    await writeFile(target, 'hello', 'utf8')

    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_c2', type: 'function' as const, name: 'read', arguments: JSON.stringify({ path: target }) }] },
      { content: '读到了' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()
    await runner.run({ prompt: '读 a.txt', sessionId: 's1', logFile, llm, decision, tools: [readFileTool] })

    const 事件 = (await EventLog.restore(logFile)).snapshot()
    const 块 = 事件
      .filter((e) => e.type === 'message/assistant')
      .flatMap((e) => (e.type === 'message/assistant' ? e.content : []))
      .find((p) => p.type === 'tool-call') as { toolName?: string; rawToolName?: string } | undefined
    expect(块?.toolName).toBe('read')
    expect(块, '没归一就不该有 rawToolName').not.toHaveProperty('rawToolName')
    await decision.fiber.dispose()
  })

  it('tools/pre-execute 决策点拦截（listener 改 input）→ 改后的工具被调', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'INTERCEPTED_CONTENT', 'utf8')

    // LLM 想读一个不存在的路径，决策点把它改成真实路径
    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read', arguments: JSON.stringify({ path: join(dir, 'wrong.txt') }) }] },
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
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read', arguments: '{}' }] }, // 缺 path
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
      { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read', arguments: JSON.stringify({ path: target }) }] },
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

    // **判据翻面**（2026-09-21，`spec/system-prompt.md` 决策 7）：从前块"前置到最后一个 user 之前"，
    // 实测那个位置是**跨用户轮的前缀杀手**（块随最后一个 user 消息跳位 ⇒ 上一轮整段历史被重算）。
    // 现在块**落日志**（`context/injected`）⇒ 位置固定、请求只追加。故断言改成钉「位置固定」这条新性质：
    const isCtx = (m: { content: unknown }): boolean =>
      typeof m.content === 'string' && m.content.includes('[context:session-instruction]')
    const ctxIdx = firstMsgs.findIndex(isCtx)
    const promptIdx = firstMsgs.findIndex((m) => m.content === '读 data.txt')
    expect(ctxIdx).toBeGreaterThanOrEqual(0)
    expect(promptIdx, '用户那句话在块之前（块是追加在尾部的一条历史）').toBeLessThan(ctxIdx)

    // 第二轮（tool 循环后续轮）：**仍在场**（最终回复在这一轮产生，块若消失会话指令对结果失效）
    const secondCtxIdx = secondMsgs.findIndex(isCtx)
    expect(secondCtxIdx).toBeGreaterThanOrEqual(0)
    // **位置固定** = 就在首轮那个下标上（后面新增的 assistant/tool 都排在它之后）⇒ 前缀整段可复用。
    // 这是决策 7 换来的核心性质，也是从前那个"前置"写法做不到的。
    expect(secondCtxIdx, '块的位置不随后续轮次漂移').toBe(ctxIdx)
    // 不重复堆积：仍只出现一次——**从前靠"每轮从 fold 重建、不累积"，现在靠 `context/injected` 的整块去重**。
    expect(secondMsgs.filter((m) => typeof m.content === 'string' && m.content.includes('[context:session-instruction]'))).toHaveLength(1)
    await decision.fiber.dispose()
  })
})
