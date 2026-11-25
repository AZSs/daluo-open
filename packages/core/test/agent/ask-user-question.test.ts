import { describe, expect, it, vi } from 'vitest'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { createAskUserQuestionTool } from '../../src/agent/tools/ask-user-question.ts'

/** ask_user_question 工具（spec/ask-user-question.md）：有问答通道才注册；回答进 tool/result（零新事件）。 */

describe('ask_user_question 工具', () => {
  it('自由文本回答 → output = answer', async () => {
    const tool = createAskUserQuestionTool(async () => ({ answer: '用 pnpm' }))
    const out = await tool.run({ question: '用哪个包管理器？' })
    expect(out).toEqual({ kind: 'success', output: '用 pnpm' })
  })

  it('options 单选 → output = 用户选择', async () => {
    const tool = createAskUserQuestionTool(async () => ({ answer: 'b', selected: ['方案 B'] }))
    const out = await tool.run({ question: '选哪个？', options: [{ label: '方案 A' }, { label: '方案 B' }] })
    expect(out).toEqual({ kind: 'success', output: '用户选择：方案 B' })
  })

  it('缺 question → error；通道抛错 → error result', async () => {
    const tool = createAskUserQuestionTool(async () => ({ answer: 'x' }))
    expect(await tool.run({})).toMatchObject({ kind: 'error' })
    const boom = createAskUserQuestionTool(async () => { throw new Error('通道关闭') })
    expect(await boom.run({ question: 'x' })).toMatchObject({ kind: 'error', message: '通道关闭' })
  })

  it('★ 多选 + 用户补充文本：两者都交给模型（刀58 起 TUI 有「自己回答」那一行）', async () => {
    const tool = createAskUserQuestionTool(async () => ({ answer: '再加一个 pnpm', selected: ['方案 A', '方案 B'] }))
    const out = await tool.run({ question: '要哪些？', options: [{ label: '方案 A' }, { label: '方案 B' }], multiSelect: true })
    // 只写 selected 会把用户打的字静默丢掉——那比不提供这一行更糟（用户以为说过了）。
    expect(out).toEqual({ kind: 'success', output: '用户选择：方案 A、方案 B（补充：再加一个 pnpm）' })
  })

  it('多选但没补充：输出与既有形状一致（不多出空括号）', async () => {
    const tool = createAskUserQuestionTool(async () => ({ answer: '', selected: ['方案 A'] }))
    const out = await tool.run({ question: '要哪些？', options: [{ label: '方案 A' }], multiSelect: true })
    expect(out).toEqual({ kind: 'success', output: '用户选择：方案 A' })
  })
})

// ---------------------------------------------------------------------------
// 参数校验（2026-10-31，P2 小加固，上游 wave `454a92b17`）：空 label 此前能过（只判 typeof string），
// 形状不对的 option 被 `filter` **静默丢弃**——用户能选的项悄悄变少，模型却以为选项都在。
// 现在：一次报全所有违规项（模型一轮就能改对），不静默丢任何一项。
// ---------------------------------------------------------------------------

describe('ask_user_question 参数校验（2026-10-31）', () => {
  const 哨兵 = (): { 调用: number } => ({ 调用: 0 })
  it('★ 空 label（含只有空白）⇒ error，且**不**发起询问', async () => {
    const 记 = 哨兵()
    const tool = createAskUserQuestionTool(async () => { 记.调用 += 1; return { answer: 'x' } })
    const out = await tool.run({ question: '选哪个？', options: [{ label: '' }, { label: '方案 A' }] })
    expect(out).toMatchObject({ kind: 'error' })
    expect((out as { message: string }).message).toContain('label')
    expect(记.调用, '参数都不合法就不该去打扰用户').toBe(0)
  })

  it('★ 形状不对的 option 不许静默丢弃：一次报全所有违规项', async () => {
    const tool = createAskUserQuestionTool(async () => ({ answer: 'x' }))
    const out = await tool.run({
      question: '选哪个？',
      options: [{ label: '方案 A' }, { label: 42 }, { description: '没有 label' }, '不是对象'],
    })
    const message = (out as { message: string }).message
    expect(out).toMatchObject({ kind: 'error' })
    expect(message, '逐项点名（下标在）').toMatch(/options\[1\]/)
    expect(message).toMatch(/options\[2\]/)
    expect(message).toMatch(/options\[3\]/)
    expect(message, '一轮报全（不挤牙膏）').toMatch(/label/)
  })

  it('合法选项原样进通道（description 可选、空白 label 拒绝）', async () => {
    let seen: unknown
    const tool = createAskUserQuestionTool(async (q) => { seen = q; return { answer: 'A', selected: ['方案 A'] } })
    const out = await tool.run({ question: '选哪个？', options: [{ label: '方案 A', description: '快的那个' }] })
    expect(out).toMatchObject({ kind: 'success' })
    expect(seen).toEqual({ question: '选哪个？', options: [{ label: '方案 A', description: '快的那个' }] })
  })
})

describe('ask_user_question 装配（真 AgentRunner + mock LLM）', () => {
  function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): LlmClient {
    let i = 0
    const fetchMock = vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
  }

  const dirs: string[] = []
  async function tempFile(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-askq-'))
    dirs.push(dir)
    return join(dir, 's.jsonl')
  }
  const after = async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); dirs.length = 0 }

  it('注入 askQuestion → 工具被注册，回答进 tool/result（零新事件）', async () => {
    const logFile = await tempFile()
    const decision = new Context()
    const asked: string[] = []
    const llm = llmWith([
      { toolCalls: [{ id: 'c1', type: 'function', name: 'ask_user_question', arguments: JSON.stringify({ question: '用哪个包管理器？' }) }] },
      { content: '知道了，用 pnpm' },
    ])
    const result = await new AgentRunner().run({
      prompt: '确认', sessionId: 's1', logFile, llm, decision,
      askQuestion: async (q) => { asked.push(q.question); return { answer: 'pnpm' } },
    })
    expect(result.reply).toContain('pnpm')
    expect(asked).toEqual(['用哪个包管理器？'])
    const log = await EventLog.restore(logFile)
    const r = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c1')
    expect(r?.type === 'tool/result' ? r.output : null).toBe('pnpm')
    /**
     * **行为模块接线**（spec/ask-user-question.md 演进，2026-11-25）：有提问通道 ⇒ 静态 system 里必须
     * 带「什么时候才该问」的口径。判据读的是**日志里那一轮真发出去的 prompt/system**（不是源码扫描）。
     */
    const 系统 = log.snapshot().filter((e) => e.type === 'prompt/system').at(-1)
    expect(系统?.type === 'prompt/system' ? 系统.content : '', '有通道 ⇒ system 带提问口径').toContain('对话澄清不要用它')
    await after()
    await decision.fiber.dispose()
  })

  it('不注入 askQuestion → 工具集里没有 ask_user_question', async () => {
    const logFile = await tempFile()
    const decision = new Context()
    const llm = llmWith([{ content: '直接干' }])
    await new AgentRunner().run({ prompt: 'x', sessionId: 's1', logFile, llm, decision })
    // 无通道：模型不该被提供该工具——通过日志重放可见工具集（此断言靠：不注入时 runner 不注册，dispatch 未注册会 error；
    // 这里用一个直接触发 ask_user_question 的 LLM 验证「未注册 → 工具不存在 error result」）
    const llm2 = llmWith([
      { toolCalls: [{ id: 'c2', type: 'function', name: 'ask_user_question', arguments: JSON.stringify({ question: 'x' }) }] },
      { content: 'ok' },
    ])
    await new AgentRunner().run({ prompt: 'y', sessionId: 's1', logFile, llm: llm2, decision })
    const log = await EventLog.restore(logFile)
    const r = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    expect(r?.type === 'tool/result' ? r.output : null).toMatchObject({ error: expect.stringContaining('未注册') })
    // 无通道 ⇒ 也不该教「怎么提问」（反面判据：模块是按工具在场装配的，不是恒在）
    const 系统 = log.snapshot().filter((e) => e.type === 'prompt/system').at(-1)
    expect(系统?.type === 'prompt/system' ? 系统.content : '', '无通道 ⇒ 不追加提问口径').not.toContain('对话澄清不要用它')
    await after()
    await decision.fiber.dispose()
  })
})
