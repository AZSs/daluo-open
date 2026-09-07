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
