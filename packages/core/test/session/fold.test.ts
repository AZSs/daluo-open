import { describe, expect, it } from 'vitest'

import type { SessionEvent } from '../../src/session/event/schema.ts'
import { foldSession, emptySession } from '../../src/session/fold.ts'

/** 会话真相投影 fold v1 — 纯函数重放（spec: spec/fold.md）。 */

describe('foldSession 空态与确定性', () => {
  it('空事件数组 fold 得到 emptySession', () => {
    const result = foldSession([])
    expect(result).toEqual(emptySession())
  })

  it('确定性：同一事件序列 fold 两次深比较相等', () => {
    const events: SessionEvent[] = [
      {
        sessionId: 's1',
        seq: 1,
        ts: '2026-09-07T00:00:00.000Z',
        type: 'session/created',
      },
    ]
    expect(foldSession(events)).toEqual(foldSession(events))
  })
})

describe('foldSession 消息投影', () => {
  it('session/created + message/user + message/assistant 折叠出有序消息', () => {
    const result = foldSession([
      {
        sessionId: 's1',
        seq: 1,
        ts: '2026-09-07T00:00:00.000Z',
        type: 'session/created',
      },
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/user',
        content: '帮我写个脚本',
      },
      {
        sessionId: 's1',
        seq: 3,
        ts: '2026-09-07T00:00:02.000Z',
        type: 'message/assistant',
        content: [{ type: 'text', text: '我先看看' }],
      },
    ])

    expect(result.sessionId).toBe('s1')
    expect(result.messages).toEqual([
      { role: 'user', content: '帮我写个脚本' },
      { role: 'assistant', content: [{ type: 'text', text: '我先看看' }] },
    ])
  })

  it('assistant 的 tool-call 块被扫描进 toolCalls', () => {
    const result = foldSession([
      {
        sessionId: 's1',
        seq: 1,
        ts: '2026-09-07T00:00:00.000Z',
        type: 'session/created',
      },
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/assistant',
        content: [
          { type: 'tool-call', toolCallId: 'call_1', toolName: 'read', input: { path: 'a.ts' } },
        ],
      },
    ])

    expect(result.toolCalls.get('call_1')).toEqual({
      toolCallId: 'call_1',
      toolName: 'read',
      input: { path: 'a.ts' },
    })
  })

  it('tool/result 补进对应 toolCalls 的 output', () => {
    const result = foldSession([
      {
        sessionId: 's1',
        seq: 1,
        ts: '2026-09-07T00:00:00.000Z',
        type: 'session/created',
      },
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/assistant',
        content: [
          { type: 'tool-call', toolCallId: 'call_1', toolName: 'read', input: { path: 'a.ts' } },
        ],
      },
      {
        sessionId: 's1',
        seq: 3,
        ts: '2026-09-07T00:00:02.000Z',
        type: 'tool/result',
        toolCallId: 'call_1',
        output: { ok: true },
      },
    ])

    expect(result.toolCalls.get('call_1')?.output).toEqual({ ok: true })
  })
})

describe('foldSession fail loud 与增量忽略', () => {
  const validPrefix: SessionEvent[] = [
    {
      sessionId: 's1',
      seq: 1,
      ts: '2026-09-07T00:00:00.000Z',
      type: 'session/created',
    },
  ]

  it('未知事件 type → throw', () => {
    const bad = {
      ...validPrefix[0],
      seq: 2,
      type: 'mystery/nope',
    } as unknown as SessionEvent
    expect(() => foldSession([...validPrefix, bad])).toThrow(/未知事件/)
  })

  it('tool/result 先于对应 tool-call → throw', () => {
    const orphanResult: SessionEvent = {
      sessionId: 's1',
      seq: 2,
      ts: '2026-09-07T00:00:01.000Z',
      type: 'tool/result',
      toolCallId: 'never_called',
      output: { ok: true },
    }
    expect(() => foldSession([...validPrefix, orphanResult])).toThrow(/找不到对应 tool-call/)
  })

  it('assistant/delta 不改变投影（前后深比较相等）', () => {
    const facts: SessionEvent[] = [
      ...validPrefix,
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/user',
        content: 'hi',
      },
    ]
    const withoutDelta = foldSession(facts)
    const withDelta = foldSession([
      ...facts,
      {
        sessionId: 's1',
        seq: 3,
        ts: '2026-09-07T00:00:02.000Z',
        type: 'assistant/delta',
        delta: { kind: 'text', text: '正在输出' },
      },
    ])
    expect(withDelta).toEqual(withoutDelta)
  })

  it('subagent/start + report 不改变投影（生命周期注解只进日志，不投影主消息流——spec/a3-subagent.md）', () => {
    const facts: SessionEvent[] = [
      ...validPrefix,
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/user',
        content: '派个子代理',
      },
    ]
    const before = foldSession(facts)
    const withSubagent = foldSession([
      ...facts,
      {
        sessionId: 's1',
        seq: 3,
        ts: '2026-09-07T00:00:02.000Z',
        type: 'subagent/start',
        subagentId: 'sub_1',
        task: '探索 a.ts',
      },
      {
        sessionId: 's1',
        seq: 4,
        ts: '2026-09-07T00:00:03.000Z',
        type: 'subagent/report',
        subagentId: 'sub_1',
        result: '发现 a.ts 有 bug',
      },
    ])
    expect(withSubagent).toEqual(before) // 不投影：主会话 messages 无需子代理中间态
  })
})
