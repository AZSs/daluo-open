import { describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import type { FoldedSession } from '../../src/session/fold.ts'

/** fold 态 → LLM ChatMessage[] 纯函数映射（spec/tool-loop.md 决策 2）。 */

describe('foldToLlmMessages', () => {
  it('user + assistant 纯文本 → 两条消息', () => {
    const state = { messages: [
      { role: 'user' as const, content: 'hi' },
      { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'hello' }] },
    ] } as unknown as FoldedSession

    expect(foldToLlmMessages(state)).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ])
  })

  it('assistant 含 tool-call 块 → tool_calls 正确（arguments JSON）', () => {
    const state = { messages: [
      { role: 'user' as const, content: '读文件' },
      {
        role: 'assistant' as const,
        content: [
          { type: 'tool-call' as const, toolCallId: 'call_1', toolName: 'read_file', input: { path: '/a.txt' } },
        ],
      },
    ] } as unknown as FoldedSession

    const result = foldToLlmMessages(state)
    const assistant = result[1]
    expect(assistant).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"/a.txt"}' } }],
    })
  })

  it('tool result → tool role 消息（紧跟其 assistant tool-call 后）', () => {
    const state = {
      messages: [
        { role: 'user' as const, content: '读文件' },
        {
          role: 'assistant' as const,
          content: [
            { type: 'tool-call' as const, toolCallId: 'call_1', toolName: 'read_file', input: { path: '/a.txt' } },
          ],
        },
      ],
      toolCalls: new Map([['call_1', { toolCallId: 'call_1', toolName: 'read_file', input: { path: '/a.txt' }, output: 'CONTENT' }]]),
    } as unknown as FoldedSession

    const result = foldToLlmMessages(state)
    expect(result).toHaveLength(3)
    expect(result[2]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '"CONTENT"' })
  })

  it('工具 error result → tool role 带 error（LLM 看错继续）', () => {
    const state = {
      messages: [
        { role: 'user' as const, content: '读文件' },
        {
          role: 'assistant' as const,
          content: [
            { type: 'tool-call' as const, toolCallId: 'call_1', toolName: 'read_file', input: { path: '/a.txt' } },
          ],
        },
      ],
      toolCalls: new Map([['call_1', { toolCallId: 'call_1', toolName: 'read_file', input: { path: '/a.txt' }, output: { error: 'ENOENT' } }]]),
    } as unknown as FoldedSession

    const result = foldToLlmMessages(state)
    expect(result[2]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '{"error":"ENOENT"}' })
  })
})

// ---------------------------------------------------------------------------
// 空工具结果守卫（`spec/tool-loop.md` 决策 2 演进；事故形态见 `tool-result-budget.ts` 的
// `emptyToolResultText`：空 tool 结果会让 prompt 尾部出现可被读成回合边界的内容 ⇒ 整回合零输出；
// 本仓更硬的形态是 `content: undefined` 被 `JSON.stringify` 整个丢掉 ⇒ 协议层不合法）。
// ---------------------------------------------------------------------------

/** 造一条「assistant 要求调 tool + 该 tool 结果已落」的最小 fold 态。 */
function stateWithOutput(output: unknown, images?: readonly { dataUrl: string }[]): FoldedSession {
  return {
    messages: [
      { role: 'user' as const, content: '干活' },
      {
        role: 'assistant' as const,
        content: [
          { type: 'tool-call' as const, toolCallId: 'c1', toolName: 'read_file', input: { path: '/a.txt' } },
        ],
      },
    ],
    toolCalls: new Map([
      ['c1', {
        toolCallId: 'c1',
        toolName: 'read_file',
        input: { path: '/a.txt' },
        output,
        ...(images === undefined ? {} : { images }),
      }],
    ]),
  } as unknown as FoldedSession
}

function toolContentOf(state: FoldedSession): unknown {
  const tool = foldToLlmMessages(state).find((m) => m.role === 'tool') as { content?: unknown } | undefined
  return tool?.content
}

describe('空工具结果 → 注入带工具名的占位符（绝不发出空 content）', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['空字符串', ''],
    ['纯空白字符串', '   '],
  ])('output = %s ⇒ content 是非空 JSON 文本且含工具名', (_label, output) => {
    const content = toolContentOf(stateWithOutput(output))
    expect(typeof content).toBe('string')
    expect(content).not.toBe('')
    expect(content).toContain('read_file')
    // 形态与其它 tool 结果一致（本仓 tool content 一律 JSON.stringify 产物），且可解析
    expect(() => JSON.parse(content as string)).not.toThrow()
  })

  it('有图无文字（output=undefined + images 非空）⇒ 文案说清「结果在随附的图片里」', () => {
    const content = toolContentOf(stateWithOutput(undefined, [{ dataUrl: 'data:image/png;base64,AAAA' }]))
    expect(content).toContain('图片')
  })

  // 反向对照：这些**不是空**——它们是信息，通道不该吃掉（与本仓既有的 `(清单为空)` /
  // `(空 workflow)` / `(空文件——无内容可读)` 同一条纪律：空集由**工具自己**渲染成人话）
  it.each([
    ['0', 0, '0'],
    ['false', false, 'false'],
    ['空数组 []', [], '[]'],
    ['空对象 {}', {}, '{}'],
  ])('反例：output = %s 原样透传（不被当空吃掉）', (_label, output, expected) => {
    expect(toolContentOf(stateWithOutput(output))).toBe(expected)
  })

  it('tool-call 的 input 缺失 ⇒ arguments 是 "{}"（不让 arguments 字段整个消失）', () => {
    const state = {
      messages: [
        { role: 'user' as const, content: 'x' },
        {
          role: 'assistant' as const,
          content: [
            { type: 'tool-call' as const, toolCallId: 'c1', toolName: 'read_file', input: undefined },
          ],
        },
      ],
      toolCalls: new Map(),
    } as unknown as FoldedSession
    const sent = foldToLlmMessages(state) as unknown as { tool_calls?: { function: { arguments: string } }[] }[]
    expect(sent[1]?.tool_calls?.[0]?.function.arguments).toBe('{}')
  })
})
