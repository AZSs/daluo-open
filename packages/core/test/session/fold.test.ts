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
      { role: 'user', content: '帮我写个脚本', seq: 2 },
      { role: 'assistant', content: [{ type: 'text', text: '我先看看' }], seq: 3 },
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

  it('verify/verdict 不改变投影（独立验证结论只进日志，不投影主消息流——spec/a2-plan-goal.md A2b-6）', () => {
    const facts: SessionEvent[] = [
      ...validPrefix,
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/user',
        content: '改完验一下',
      },
    ]
    const before = foldSession(facts)
    const after = foldSession([
      ...facts,
      {
        sessionId: 's1',
        seq: 3,
        ts: '2026-09-07T00:00:02.000Z',
        type: 'verify/verdict',
        verifierId: 'verify-1',
        claim: 'a.ts 已改且测试全绿',
        verdict: 'verified',
        artifacts: ['src/a.ts'],
        subjectHash: 'abcdef0123456789',
        turns: 12,
        logFile: '/tmp/verify-1.jsonl',
      },
    ])
    // 投影不变（结论由**完成门**直接读事件，不经 messages）
    expect(after.messages).toEqual(before.messages)
    expect(after.toolCalls).toEqual(before.toolCalls)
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

describe('foldSession todo 投影（spec/todo.md 演进）', () => {
  const ev = (type: string, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type, ...extra }) as SessionEvent

  it('todo/update 整表覆盖 state.todos（最新一份胜出）', () => {
    const s = foldSession([
      ev('session/created', {}),
      ev('todo/update', { todos: [{ id: 'a', content: '1', status: 'pending' }] }),
      ev('todo/update', { todos: [{ id: 'a', content: '1', status: 'completed' }, { id: 'b', content: '2', status: 'pending' }] }),
    ])
    expect(s.todos).toEqual([
      { id: 'a', content: '1', status: 'completed' },
      { id: 'b', content: '2', status: 'pending' },
    ])
  })

  it('compaction 后 todos 仍在（不被折叠触碰——钉死「tool-call 反推会丢」的设计理由）', () => {
    const s = foldSession([
      ev('session/created', {}),
      ev('message/user', { content: 'hi' }),
      ev('message/assistant', { content: [{ type: 'text', text: 'ok' }] }),
      ev('todo/update', { todos: [{ id: 'a', content: '1', status: 'in_progress' }] }),
      ev('compaction/summary', { summary: '折叠', keepMessages: 1, shadowedToolCallIds: [] }),
    ])
    expect(s.todos).toEqual([{ id: 'a', content: '1', status: 'in_progress' }])
    expect(s.messages.length).toBeLessThan(3) // 确实折叠了
  })

  it('空态 todos 为 []', () => {
    expect(foldSession([]).todos).toEqual([])
  })
})

describe('foldSession plan/goal 投影（spec/plan-mode.md + spec/goal.md 演进）', () => {
  const ev = (type: string, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type, ...extra }) as SessionEvent

  it('plan/mode 投影 state.planMode；goal/set upsert 覆盖 state.goal', () => {
    const s = foldSession([
      ev('session/created', {}),
      ev('plan/mode', { active: true }),
      ev('goal/set', { goalId: 'g1', objective: '修复登录', status: 'active', criteria: '全绿' }),
      ev('goal/set', { goalId: 'g1', objective: '修复登录', status: 'completed' }),
      ev('plan/mode', { active: false }),
    ])
    expect(s.planMode).toBe(false)
    expect(s.goal).toEqual({ goalId: 'g1', objective: '修复登录', status: 'completed' })
  })

  it('compaction 后 planMode/goal 仍在（fold 自有字段不被触碰）', () => {
    const s = foldSession([
      ev('session/created', {}),
      ev('plan/mode', { active: true }),
      ev('goal/set', { goalId: 'g1', objective: 'x', status: 'active' }),
      ev('compaction/summary', { summary: '折叠', keepMessages: 1, shadowedToolCallIds: [] }),
    ])
    expect(s.planMode).toBe(true)
    expect(s.goal?.objective).toBe('x')
  })

  it('空态 planMode=false、goal undefined', () => {
    const s = foldSession([])
    expect(s.planMode).toBe(false)
    expect(s.goal).toBeUndefined()
  })
})

describe('foldSession workflow（spec/workflow.md 演进）', () => {
  const ev = (type: string, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type, ...extra }) as SessionEvent

  it('workflow/start + end 不改变投影（只记日志可审计，不投影主消息流）', () => {
    const base = foldSession([ev('message/user', { content: 'hi' })])
    const withWorkflow = foldSession([
      ev('message/user', { content: 'hi' }),
      ev('workflow/start', { workflowId: 'wf-1', nodes: [{ id: 'a', task: 't' }], dependsOn: {} }),
      ev('workflow/end', { workflowId: 'wf-1', results: [{ nodeId: 'a', status: 'completed' }] }),
    ])
    expect(withWorkflow.messages).toEqual(base.messages)
  })
})

describe('foldSession 生命周期投影（spec/session-lifecycle.md 演进）', () => {
  const ev = (type: string, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type, ...extra }) as SessionEvent

  it('session/renamed 投影 state.title（最新值胜出）；session/archived 投影 state.archived（同位翻转）', () => {
    const s = foldSession([
      ev('session/created', {}),
      ev('session/renamed', { title: '修登录' }),
      ev('session/renamed', { title: '修登录（二周目）' }),
      ev('session/archived', { archived: true }),
      ev('session/archived', { archived: false }),
    ])
    expect(s.title).toBe('修登录（二周目）')
    expect(s.archived).toBe(false) // 最新值（unarchive = 同一状态位翻转）
  })

  it('出生记录随 session/created 投影 state.forkedFrom（源文件名 / 切割 seq / 源 sessionId）', () => {
    const s = foldSession([
      ev('session/created', { forkedFrom: { file: 's-1000.jsonl', seq: 5, sessionId: 's-old' } }),
    ])
    expect(s.forkedFrom).toEqual({ file: 's-1000.jsonl', seq: 5, sessionId: 's-old' })
  })

  it('三个事件都是元数据：不进 messages（投影前后 messages 深比较相等）', () => {
    const facts = [ev('session/created', {}), ev('message/user', { content: 'hi' })]
    const withLifecycle = foldSession([
      ...facts,
      ev('session/renamed', { title: 't' }),
      ev('session/archived', { archived: true }),
    ])
    expect(withLifecycle.messages).toEqual(foldSession(facts).messages)
  })

  it('compaction 后 title/archived 仍在（fold 自有字段不被触碰，对齐 goal/todos）', () => {
    const s = foldSession([
      ev('session/created', {}),
      ev('message/user', { content: 'hi' }),
      ev('message/assistant', { content: [{ type: 'text', text: 'ok' }] }),
      ev('session/renamed', { title: '重要会话' }),
      ev('session/archived', { archived: true }),
      ev('compaction/summary', { summary: '折叠', keepMessages: 1, shadowedToolCallIds: [] }),
    ])
    expect(s.title).toBe('重要会话')
    expect(s.archived).toBe(true)
    expect(s.messages.length).toBeLessThan(3) // 确实折叠了
  })

  it('inbox：pending = queued − removed − delivered；编辑取最新值；投递即收敛', () => {
    const s = foldSession([
      ev('session/created', {}),
      ev('inbox/queued', { id: 'i1', content: '甲', placement: 'queued' }),
      ev('inbox/queued', { id: 'i2', content: '乙', placement: 'steering' }),
      ev('inbox/edited', { id: 'i1', content: '甲（改过）' }),
      ev('inbox/requeued', { id: 'i2', placement: 'queued' }),
      ev('inbox/removed', { id: 'i2' }),
      ev('message/user', { content: '甲（改过）', inboxId: 'i1' }), // 投递
    ])
    expect(s.inbox.pending).toEqual([]) // i1 已投递、i2 已移除
    expect(s.inbox.failures).toEqual([])
    expect(s.messages).toEqual([{ role: 'user', content: '甲（改过）', inboxId: 'i1', seq: 1 }])
  })

  it('空态：title/forkedFrom undefined、archived false', () => {
    const s = foldSession([])
    expect(s.title).toBeUndefined()
    expect(s.forkedFrom).toBeUndefined()
    expect(s.archived).toBe(false)
    expect(s.inbox).toEqual({ pending: [], failures: [] })
  })
})

describe('foldSession command 投影（spec/commands.md 演进：log-only，宿主动作不进对话投影）', () => {
  const ev = (type: string, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type, ...extra }) as SessionEvent

  it('command/run + command/done 是 no-op（messages 深比较不变）', () => {
    const facts = [ev('session/created', {}), ev('message/user', { content: 'hi' })]
    const withCommands = foldSession([
      ...facts,
      ev('command/run', { commandId: 'c-1', name: 'title', args: '新名', source: 'user' }),
      ev('command/done', { commandId: 'c-1', outcome: { kind: 'ok', message: '已改名' } }),
    ])
    expect(withCommands.messages).toEqual(foldSession(facts).messages)
  })

  it('prompt/system 是 no-op（system 不进 messages：它是元数据，页面从事件里取来显示）', () => {
    const facts = [ev('session/created', {}), ev('message/user', { content: 'hi' })]
    const before = foldSession(facts)
    const after = foldSession([...facts, ev('prompt/system', { content: '你是 daluo。' })])
    expect(after).toEqual(before) // 整个投影状态深比较不变
    // （"system 角色不进 messages" 这件事由**类型**保证：fold 的 messages 只有 user/assistant 两种角色
    //   —— 我原先写了一句 `m.role === 'system'` 的断言，tsc 直接报"两种类型无重叠"，
    //   说明那条断言是恒真的噪音。删掉它，深比较才是真判据。）
  })

  it('error 结局 + 无 args 的 run 同样是 no-op（两事件任何形态都不动投影状态）', () => {
    const facts = [ev('session/created', {}), ev('message/user', { content: 'hi' })]
    const before = foldSession(facts)
    const after = foldSession([
      ...facts,
      ev('command/run', { commandId: 'c-2', name: 'secret', source: 'user' }), // recordArgs:false → 无 args
      ev('command/done', { commandId: 'c-2', outcome: { kind: 'error', message: '炸了' } }),
    ])
    expect(after).toEqual(before) // 整个投影状态深比较不变（不只 messages）
  })
})

describe('foldSession：跨提供方切换（session/model-changed.provider）', () => {
  const 底 = { sessionId: 's1', ts: '2026-10-19T00:00:00.000Z' } as const

  it('★ 带 provider ⇒ state.provider 跟着换（与 model 同生同灭）', () => {
    const r = foldSession([
      { ...底, seq: 1, type: 'session/created' },
      { ...底, seq: 2, type: 'session/model-changed', model: 'strong-9', provider: 'pv-2' },
    ])
    expect(r.model).toBe('strong-9')
    expect(r.provider).toBe('pv-2')
  })

  it('★ 不带 provider ⇒ 沿用上一个提供方（老日志原样可读；同家换模型不该把家抹掉）', () => {
    const r = foldSession([
      { ...底, seq: 1, type: 'session/created' },
      { ...底, seq: 2, type: 'session/model-changed', model: 'a', provider: 'pv-1' },
      { ...底, seq: 3, type: 'session/model-changed', model: 'b' },
    ])
    expect(r.model).toBe('b')
    expect(r.provider, '缺省 = 不换家').toBe('pv-1')
  })

  it('从来没声明过提供方 ⇒ 空态里没有 provider（不是空串）', () => {
    expect(emptySession().provider).toBeUndefined()
  })
})

/**
 * fold 自己的两条配对兜底（issue #17 / #18）。
 *
 * 为什么写侧/契约层已经拒了还要在 fold 判一次：`foldSession` / `foldEvent` 是**导出的 SDK 面**
 * （`packages/core/src/index.ts`），调用方可以喂自己拼的事件数组——「静默覆盖」这个后果不该取决于
 * 谁喂的事件。判据直接经 `foldSession` 主入口（与本文件其余用例同一个 seam），构造的事件用
 * `as unknown as SessionEvent` 绕开解析：**要验的正是「没过 parse 的输入」**。
 */
describe('foldSession：tool-call 身份与结果唯一（issue #17 / #18）', () => {
  const 底 = { sessionId: 's1', ts: '2026-11-13T00:00:00.000Z' } as const
  const 事件 = (seq: number, rest: Record<string, unknown>): SessionEvent =>
    ({ ...底, seq, ...rest }) as unknown as SessionEvent

  it('★ 同一条消息里 id 重复 ⇒ 抛（不许 Map.set 静默覆盖，两份 input 只剩一份）', () => {
    const events = [
      事件(1, { type: 'session/created' }),
      事件(2, {
        type: 'message/assistant',
        content: [
          { type: 'tool-call', toolCallId: 'dup', toolName: 'read', input: { path: '/a' } },
          { type: 'tool-call', toolCallId: 'dup', toolName: 'read', input: { path: '/b' } },
        ],
      }),
    ]
    expect(() => foldSession(events)).toThrow(/tool-call id 重复 'dup'/)
  })

  it('★ 同一次调用的第二条 tool/result ⇒ 抛（不许覆盖第一条结果）', () => {
    const events = [
      事件(1, { type: 'session/created' }),
      事件(2, { type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'x', toolName: 'bash', input: {} }] }),
      事件(3, { type: 'tool/result', toolCallId: 'x', output: { first: true } }),
      事件(4, { type: 'tool/result', toolCallId: 'x', output: { second: true } }),
    ]
    expect(() => foldSession(events)).toThrow(/已经有结果了/)
  })

  it('阳性前提：两条不同调用各一条结果照常投影（不是把这条分支判死了）', () => {
    const r = foldSession([
      事件(1, { type: 'session/created' }),
      事件(2, {
        type: 'message/assistant',
        content: [
          { type: 'tool-call', toolCallId: 'a', toolName: 'read', input: { path: '/a' } },
          { type: 'tool-call', toolCallId: 'b', toolName: 'read', input: { path: '/b' } },
        ],
      }),
      事件(3, { type: 'tool/result', toolCallId: 'a', output: 'A' }),
      事件(4, { type: 'tool/result', toolCallId: 'b', output: 'B' }),
    ])
    expect(r.toolCalls.size).toBe(2)
    expect(r.toolCalls.get('a')?.output).toBe('A')
    expect(r.toolCalls.get('b')?.output).toBe('B')
  })
})
