import { describe, expect, it } from 'vitest'

import { SessionEvent } from '../../../src/session/event/schema.ts'

/** 事件契约 SessionEvent v1 — schema 单测（spec: spec/session-event.md）。 */

describe('SessionEvent.session/created', () => {
  it('合法 fixture 可 parse', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 1,
      ts: '2026-09-07T00:00:00.000Z',
      type: 'session/created',
    })
    expect(result.success).toBe(true)
  })

  it('seq 为 0 / 负数 / 小数时 fail loud', () => {
    for (const seq of [0, -1, 1.5]) {
      const result = SessionEvent.safeParse({
        sessionId: 's1',
        seq,
        ts: '2026-09-07T00:00:00.000Z',
        type: 'session/created',
      })
      expect(result.success).toBe(false)
    }
  })

  it('ts 非 ISO 时 fail loud', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 1,
      ts: 'not-a-date',
      type: 'session/created',
    })
    expect(result.success).toBe(false)
  })
})

describe('SessionEvent.message/user', () => {
  it('合法 fixture 可 parse', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 2,
      ts: '2026-09-07T00:00:01.000Z',
      type: 'message/user',
      content: '帮我写个脚本',
    })
    expect(result.success).toBe(true)
  })

  it('content 缺失时 fail loud', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 2,
      ts: '2026-09-07T00:00:01.000Z',
      type: 'message/user',
    })
    expect(result.success).toBe(false)
  })
})

describe('SessionEvent.message/assistant（ContentPart）', () => {
  it('文本 + 工具调用块可 parse', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 3,
      ts: '2026-09-07T00:00:02.000Z',
      type: 'message/assistant',
      content: [
        { type: 'text', text: '我先看看' },
        { type: 'tool-call', toolCallId: 'call_1', toolName: 'read', input: { path: 'a.ts' } },
      ],
    })
    expect(result.success).toBe(true)
  })

  it('归一前的原始拼写（rawToolName）可带、可省；空串拒（T-04）', () => {
    const 带 = SessionEvent.safeParse({
      sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:02.000Z', type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: 'call_1', toolName: 'read', rawToolName: 'Read', input: {} }],
    })
    expect(带.success).toBe(true)
    // 「可省」也要显式钉住：不带这个键的老形状照样合法（不然向后兼容只是口头承诺）。
    const 省 = SessionEvent.safeParse({
      sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:02.000Z', type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: 'call_1', toolName: 'read', input: {} }],
    })
    expect(省.success).toBe(true)
    const 空 = SessionEvent.safeParse({
      sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:02.000Z', type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: 'call_1', toolName: 'read', rawToolName: '', input: {} }],
    })
    expect(空.success).toBe(false)
  })

  it('assistant 内容拒绝 tool-result 块（结果不是 ContentPart 成员）', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 3,
      ts: '2026-09-07T00:00:02.000Z',
      type: 'message/assistant',
      content: [{ type: 'tool-result', toolCallId: 'call_1', output: 'x' }],
    })
    expect(result.success).toBe(false)
  })
})

describe('SessionEvent.assistant/delta（增量）', () => {
  it('文本增量可 parse', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 4,
      ts: '2026-09-07T00:00:03.000Z',
      type: 'assistant/delta',
      delta: { kind: 'text', text: '我先' },
    })
    expect(result.success).toBe(true)
  })

  it('工具调用增量（name/arguments 渐次到达可缺省）可 parse', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 5,
      ts: '2026-09-07T00:00:04.000Z',
      type: 'assistant/delta',
      delta: { kind: 'tool-call', toolCallId: 'call_1' },
    })
    expect(result.success).toBe(true)
  })
})

describe('SessionEvent.tool/result（顶层事实事件）', () => {
  it('按 toolCallId 携带结果可 parse', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 6,
      ts: '2026-09-07T00:00:05.000Z',
      type: 'tool/result',
      toolCallId: 'call_1',
      output: { ok: true },
    })
    expect(result.success).toBe(true)
  })

  it('缺 toolCallId 时 fail loud', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 6,
      ts: '2026-09-07T00:00:05.000Z',
      type: 'tool/result',
      output: { ok: true },
    })
    expect(result.success).toBe(false)
  })
})

/**
 * tool-call 的**配对身份**（GitHub issue #17）：`toolCallId` / `toolName` 非空 + 同消息 id 唯一。
 *
 * 为什么这三条是契约而不是某处写入口的礼貌：结果与请求的 tool 消息**只按 id 配对**。空 id 在协议上
 * 就是非法字段；同消息重复 id 下 `fold` 的 `Map.set` 静默用后一条覆盖前一条，而 `to-llm` 会发出两条
 * 同 id 的 `tool_calls` 与两条同 id 的 tool 消息。放进 schema ⇒ `EventLog.append`、`appendEvents`
 * 整批校验、读侧 `loadEventsDetailed` 三处判的是同一条判据（各写一处必然漏）。
 *
 * 每条判据都配**阳性前提**：合法形态必须先绿，否则「拒了」可能只是把这条分支写坏了。
 */
describe('SessionEvent tool-call 配对身份（issue #17）', () => {
  const 底 = { sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:02.000Z' } as const
  const assistant = (content: unknown[]) => ({ ...底, type: 'message/assistant', content })

  it('阳性前提：正常的两个不同 id 调用可 parse', () => {
    expect(SessionEvent.safeParse(assistant([
      { type: 'tool-call', toolCallId: 'call_1', toolName: 'read', input: {} },
      { type: 'tool-call', toolCallId: 'call_2', toolName: 'read', input: {} },
    ])).success).toBe(true)
  })

  it('空 toolCallId ⇒ 拒（结果只按 id 配对，空 id 的调用配不出唯一结果）', () => {
    const 结果 = SessionEvent.safeParse(assistant([
      { type: 'tool-call', toolCallId: '', toolName: 'read', input: {} },
    ]))
    expect(结果.success).toBe(false)
    if (!结果.success) expect(结果.error.issues.some((i) => /toolCallId 不能为空/.test(i.message))).toBe(true)
  })

  it('空 toolName ⇒ 拒（派不出去、回放也认不出是哪把工具）', () => {
    const 结果 = SessionEvent.safeParse(assistant([
      { type: 'tool-call', toolCallId: 'call_1', toolName: '', input: {} },
    ]))
    expect(结果.success).toBe(false)
    if (!结果.success) expect(结果.error.issues.some((i) => /toolName 不能为空/.test(i.message))).toBe(true)
  })

  it('★ 同一条消息里 id 重复 ⇒ 拒，且报的是**重复的那一条**（不是「少字段」之类）', () => {
    const 结果 = SessionEvent.safeParse(assistant([
      { type: 'tool-call', toolCallId: 'dup', toolName: 'read', input: { path: '/a' } },
      { type: 'tool-call', toolCallId: 'dup', toolName: 'read', input: { path: '/b' } },
    ]))
    expect(结果.success).toBe(false)
    if (!结果.success) {
      const 重复 = 结果.error.issues.filter((i) => /tool-call id 重复/.test(i.message))
      expect(重复).toHaveLength(1)
      // 指到**第二条**：第一条是合法的那次声明（不是它的问题）
      expect(重复[0]!.path).toEqual(['content', 1, 'toolCallId'])
    }
  })

  it('跨消息重复 id **不判**（边界：正常路径上 id 由 provider 每次调用新生成）', () => {
    const 两条: unknown[] = [
      { ...底, seq: 3, type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'x', toolName: 'read', input: {} }] },
      { ...底, seq: 4, type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'x', toolName: 'read', input: {} }] },
    ]
    for (const e of 两条) expect(SessionEvent.safeParse(e).success).toBe(true)
  })

  it('tool/result 的空 toolCallId 同样拒（与调用侧同一条判据）', () => {
    const 结果 = SessionEvent.safeParse({
      ...底, type: 'tool/result', toolCallId: '', output: 'ok',
    })
    expect(结果.success).toBe(false)
    if (!结果.success) expect(结果.error.issues.some((i) => /toolCallId 不能为空/.test(i.message))).toBe(true)
  })
})

describe('SessionEvent 坏路径（缺载荷字段 fail loud）', () => {
  const base = { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z' }

  it('message/user 缺 content', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'message/user' }).success).toBe(false)
  })

  it('message/assistant 缺 content', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'message/assistant' }).success).toBe(false)
  })

  it('assistant/delta 缺 delta', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'assistant/delta' }).success).toBe(false)
  })

  it('tool-call 块缺 toolName', () => {
    expect(
      SessionEvent.safeParse({
        ...base,
        type: 'message/assistant',
        content: [{ type: 'tool-call', toolCallId: 'call_1' }],
      }).success,
    ).toBe(false)
  })

  it('text 块缺 text', () => {
    expect(
      SessionEvent.safeParse({
        ...base,
        type: 'message/assistant',
        content: [{ type: 'text' }],
      }).success,
    ).toBe(false)
  })
})

/** 演进防线：历史最小集 fixture——未来加事件/字段后仍全绿（老日志新代码可 parse）。
 * 覆盖 v1 全部 5 事件类型 + delta 两形态 + assistant 的 tool-call 块，任何形态被改都会红。 */
describe('SessionEvent 演进防线', () => {
  const historicalFixtures = [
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
      content: [
        { type: 'text', text: '我先看看' },
        { type: 'tool-call', toolCallId: 'call_1', toolName: 'read', input: { path: 'a.ts' } },
      ],
    },
    {
      sessionId: 's1',
      seq: 4,
      ts: '2026-09-07T00:00:03.000Z',
      type: 'assistant/delta',
      delta: { kind: 'text', text: '我先' },
    },
    {
      sessionId: 's1',
      seq: 5,
      ts: '2026-09-07T00:00:04.000Z',
      type: 'assistant/delta',
      delta: { kind: 'tool-call', toolCallId: 'call_1' },
    },
    {
      sessionId: 's1',
      seq: 6,
      ts: '2026-09-07T00:00:05.000Z',
      type: 'tool/result',
      toolCallId: 'call_1',
      output: { ok: true },
    },
  ]

  it('历史最小集全部仍可 parse', () => {
    for (const event of historicalFixtures) {
      const result = SessionEvent.safeParse(event)
      expect(result.success, JSON.stringify(event)).toBe(true)
    }
  })

  /**
   * `tool/result.exitSemantics`（G2-20）：语义是**判定事实**，脏形状必须被 schema 当场拒——
   * 它不像正文那样只是给人看的，它决定完成门认不认一条验证证据。
   */
  it('★ exitSemantics：合法形状过、脏形状拒（code 非整数 / 缺 label / 类型错）', () => {
    const base = { sessionId: 's1', seq: 6, ts: '2026-09-07T00:00:05.000Z', type: 'tool/result' as const, toolCallId: 'call_1', output: 'x' }
    expect(SessionEvent.safeParse({ ...base, exitSemantics: { code: 1, label: '无匹配' } }).success).toBe(true)
    expect(SessionEvent.safeParse(base).success, '可选：老事件零迁移').toBe(true)
    for (const bad of [
      { code: 1.5, label: 'x' },
      { code: '1', label: 'x' },
      { code: 1 },
      { label: 'x' },
      { code: 1, label: 7 },
    ]) {
      expect(SessionEvent.safeParse({ ...base, exitSemantics: bad }).success, JSON.stringify(bad)).toBe(false)
    }
  })

  /**
   * `tool/result.falseGreen`（G5-48 / P0-04）：与 `exitSemantics` 同族——是**判定事实**，
   * 完成门据此拒绝「exit 0 但零用例」的验证，脏形状必须当场拒（缺字段/类型错都不许过）。
   */
  it('★ falseGreen：合法形状过、脏形状拒（缺 declaration / 缺 sample / 类型错）', () => {
    const base = { sessionId: 's1', seq: 6, ts: '2026-09-07T00:00:05.000Z', type: 'tool/result' as const, toolCallId: 'call_1', output: 'x' }
    const ok = { declaration: 'vitest-no-test-files', sample: 'No test files found, exiting with code 0' }
    expect(SessionEvent.safeParse({ ...base, falseGreen: ok }).success).toBe(true)
    expect(SessionEvent.safeParse(base).success, '可选：老事件零迁移').toBe(true)
    for (const bad of [
      { declaration: 'x' },
      { sample: 'x' },
      { declaration: 7, sample: 'x' },
      { declaration: 'x', sample: 7 },
    ]) {
      expect(SessionEvent.safeParse({ ...base, falseGreen: bad }).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('round-trip：parse 后序列化再 parse 不变', () => {
    for (const event of historicalFixtures) {
      const parsed = SessionEvent.parse(event)
      const again = SessionEvent.safeParse(JSON.parse(JSON.stringify(parsed)))
      expect(again.success, JSON.stringify(event)).toBe(true)
      expect(again.success && again.data).toEqual(parsed)
    }
  })
})

/** 演进加入：compaction/summary 事件（spec/session-event.md 演进节 + spec/compaction.md）。 */
describe('SessionEvent.compaction/summary（演进加入）', () => {
  it('合法 fixture 可 parse', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 7,
      ts: '2026-09-07T00:00:06.000Z',
      type: 'compaction/summary',
      summary: '前文：用户要建排序，assistant 实现了冒泡',
      keepMessages: 2,
      shadowedToolCallIds: ['call_1'],
    })
    expect(result.success).toBe(true)
  })

  it('缺 summary → fail loud', () => {
    const result = SessionEvent.safeParse({
      sessionId: 's1',
      seq: 7,
      ts: '2026-09-07T00:00:06.000Z',
      type: 'compaction/summary',
      keepMessages: 2,
      shadowedToolCallIds: [],
    })
    expect(result.success).toBe(false)
  })

  it('演进防线：v1 五事件 fixture 在加 compaction 后仍绿', () => {
    // historicalFixtures 已在上面验证；这里确认 compaction 加入不破坏 v1 parse
    const v1 = {
      sessionId: 's1',
      seq: 1,
      ts: '2026-09-07T00:00:00.000Z',
      type: 'session/created',
    }
    expect(SessionEvent.safeParse(v1).success).toBe(true)
  })
})

/** 演进加入：subagent 事件（spec/a3-subagent.md——主代理记录子代理发起与结果）。 */
describe('SessionEvent.subagent（演进加入）', () => {
  it('subagent/start 合法 parse', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 8, ts: '2026-09-07T00:00:00.000Z',
      type: 'subagent/start', subagentId: 'sub_1', task: '探索 a.ts',
    }).success).toBe(true)
  })

  it('subagent/report 合法 parse', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 9, ts: '2026-09-07T00:00:00.000Z',
      type: 'subagent/report', subagentId: 'sub_1', result: '发现 a.ts 有 bug',
    }).success).toBe(true)
  })

  it('缺 subagentId → fail loud', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 8, ts: '2026-09-07T00:00:00.000Z',
      type: 'subagent/start', task: 'x',
    }).success).toBe(false)
  })
})

/** 演进加入：todo/update 事件（spec/todo.md——agent 进度清单，全量替换语义）。 */
describe('SessionEvent.todo/update（演进加入）', () => {
  const valid = {
    sessionId: 's1', seq: 10, ts: '2026-09-07T00:00:00.000Z',
    type: 'todo/update',
    todos: [
      { id: 't1', content: '读文件', status: 'pending' },
      { id: 't2', content: '改 bug', status: 'in_progress' },
      { id: 't3', content: '跑测试', status: 'completed' },
    ],
  }
  it('todo/update 合法 parse（三态 status）', () => {
    expect(SessionEvent.safeParse(valid).success).toBe(true)
  })

  it('缺 todos / 错 status enum → fail loud', () => {
    expect(SessionEvent.safeParse({ ...valid, todos: undefined }).success).toBe(false)
    expect(SessionEvent.safeParse({
      ...valid, todos: [{ id: 't1', content: 'x', status: 'done' }],
    }).success).toBe(false)
  })

  it('空 todos 合法（清空清单语义）', () => {
    expect(SessionEvent.safeParse({ ...valid, todos: [] }).success).toBe(true)
  })
})

/** 演进加入：plan/mode + goal/set 事件（spec/plan-mode.md + spec/goal.md）。 */
describe('SessionEvent.plan/mode + goal/set（演进加入）', () => {
  it('plan/mode 合法 parse（active 布尔）', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 11, ts: '2026-09-07T00:00:00.000Z', type: 'plan/mode', active: true,
    }).success).toBe(true)
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 11, ts: '2026-09-07T00:00:00.000Z', type: 'plan/mode',
    }).success).toBe(false) // 缺 active
  })

  it('goal/set 合法 parse（三态 status + 可选 criteria）', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 12, ts: '2026-09-07T00:00:00.000Z',
      type: 'goal/set', goalId: 'g1', objective: '修复登录 bug', status: 'active', criteria: '测试全绿',
    }).success).toBe(true)
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 12, ts: '2026-09-07T00:00:00.000Z', type: 'goal/set', goalId: 'g1', objective: 'x', status: 'done',
    }).success).toBe(false) // 错 status enum
  })
})

/** 演进加入：workflow 事件（spec/workflow.md——声明式 DAG 编排）。 */
describe('SessionEvent.workflow（演进加入）', () => {
  it('workflow/start 合法 parse（nodes + dependsOn）', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 13, ts: '2026-09-07T00:00:00.000Z', type: 'workflow/start',
      workflowId: 'wf-1', nodes: [{ id: 'a', task: '探索', tools: ['read'] }], dependsOn: {},
    }).success).toBe(true)
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 13, ts: '2026-09-07T00:00:00.000Z', type: 'workflow/start',
      nodes: [], dependsOn: {},
    }).success).toBe(false) // 缺 workflowId
  })

  it('workflow/end 合法 parse（三态 status）', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 14, ts: '2026-09-07T00:00:00.000Z', type: 'workflow/end',
      workflowId: 'wf-1', results: [{ nodeId: 'a', status: 'completed', result: 'ok' }, { nodeId: 'b', status: 'skipped' }],
    }).success).toBe(true)
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 14, ts: '2026-09-07T00:00:00.000Z', type: 'workflow/end',
      workflowId: 'wf-1', results: [{ nodeId: 'a', status: 'done' }],
    }).success).toBe(false) // 错 status enum
  })
})

/** 演进加入：会话生命周期三事件（spec/session-lifecycle.md——rename / archive / fork 出生记录）。 */
describe('SessionEvent 生命周期事件（演进加入）', () => {
  const base = { sessionId: 's1', seq: 21, ts: '2026-09-07T00:00:00.000Z' }

  it('session/renamed 合法 parse（非空 title）', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'session/renamed', title: '修登录 bug' }).success).toBe(true)
  })

  it('session/renamed 空 title → fail loud（rename 不许静默）', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'session/renamed', title: '' }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...base, type: 'session/renamed' }).success).toBe(false)
  })

  it('session/archived 合法 parse（布尔，单类型管两个方向）', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'session/archived', archived: true }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...base, type: 'session/archived', archived: false }).success).toBe(true)
  })

  it('session/archived 非布尔 → fail loud', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'session/archived', archived: 'yes' }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...base, type: 'session/archived', archived: 1 }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...base, type: 'session/archived' }).success).toBe(false)
  })

  it('session/created 带 forkedFrom 合法 parse（源文件名 / 切割 seq / 源 sessionId）', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's-new', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created',
      forkedFrom: { file: 's-1000.jsonl', seq: 5, sessionId: 's-old' },
    }).success).toBe(true)
    // 缺省（老日志/普通新会话）：不带该字段照样合法——零迁移
    expect(SessionEvent.safeParse({
      sessionId: 's-new', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created',
    }).success).toBe(true)
  })

  it('inbox 四事件合法 parse；placement 非枚举 / id 缺失 → fail loud', () => {
    const b = { sessionId: 's1', seq: 2, ts: '2026-09-15T00:00:00.000Z' }
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/queued', id: 'i1', content: '排队', placement: 'queued' }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/queued', id: 'i1', content: '插话', placement: 'steering' }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/edited', id: 'i1', content: '改过' }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/removed', id: 'i1' }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/requeued', id: 'i1', placement: 'steering' }).success).toBe(true)
    // placement 非枚举 / 缺失 → 结构不合法（schema 管结构）
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/queued', id: 'i1', content: 'x', placement: 'later' }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/queued', id: 'i1', content: 'x' }).success).toBe(false)
    // id 缺失 → 结构不合法；**空串是值问题，归 fold 判**（spec/workspace.md 决策 4 的边界）
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/edited', content: 'x' }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...b, type: 'inbox/edited', id: '', content: 'x' }).success).toBe(true)
  })

  it('message/user 带 inboxId（投递回执）合法；不带也合法（零迁移）', () => {
    const b = { sessionId: 's1', seq: 2, ts: '2026-09-15T00:00:00.000Z' }
    expect(SessionEvent.safeParse({ ...b, type: 'message/user', content: 'hi', inboxId: 'i1' }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...b, type: 'message/user', content: 'hi' }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...b, type: 'message/user', content: 'hi', inboxId: 7 }).success).toBe(false)
  })

  it('forkedFrom 缺字段 / seq 非正 → fail loud', () => {
    const created = (forkedFrom: unknown) => ({
      sessionId: 's-new', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created', forkedFrom,
    })
    expect(SessionEvent.safeParse(created({ seq: 5, sessionId: 's-old' })).success).toBe(false) // 缺 file
    expect(SessionEvent.safeParse(created({ file: 'a.jsonl', seq: 0, sessionId: 's-old' })).success).toBe(false)
    expect(SessionEvent.safeParse(created({ file: 'a.jsonl', seq: 1 })).success).toBe(false) // 缺 sessionId
  })
})

describe('SessionEvent.verify/verdict（A2b-6：独立验证结论结构化）', () => {
  const base = { sessionId: 's1', seq: 20, ts: '2026-09-07T00:00:00.000Z', type: 'verify/verdict' as const }
  const minimal = { ...base, verifierId: 'verify-1', claim: 'a.ts 已改', verdict: 'verified' as const, artifacts: ['src/a.ts'], logFile: '/tmp/v.jsonl' }

  it('合法 parse（三值 verdict + 可选字段）', () => {
    expect(SessionEvent.safeParse(minimal).success).toBe(true)
    expect(SessionEvent.safeParse({
      ...minimal,
      verdict: 'falsified',
      subjectHash: 'abcdef0123456789',
      turns: 12,
      usage: { promptTokens: 100, completionTokens: 20 },
      stopReason: 'budget-turns',
    }).success).toBe(true)
  })

  it('verdict 只认三值；缺 verifierId/artifacts/logFile 或缺 claim → fail loud', () => {
    expect(SessionEvent.safeParse({ ...minimal, verdict: 'maybe' }).success).toBe(false)
    for (const drop of ['verifierId', 'artifacts', 'logFile', 'claim'] as const) {
      const bad: Record<string, unknown> = { ...minimal }
      delete bad[drop]
      expect(SessionEvent.safeParse(bad).success, `缺 ${drop}`).toBe(false)
    }
  })
})

/** 演进加入：command/run + command/done 事件（spec/commands.md——宿主斜杠命令生命周期，log-only）。 */
describe('SessionEvent.command（演进加入）', () => {
  const base = { sessionId: 's1', seq: 22, ts: '2026-09-07T00:00:00.000Z' }

  it('command/run 合法 parse（commandId/name/source + 可选 args）', () => {
    expect(SessionEvent.safeParse({
      ...base, type: 'command/run', commandId: 'c-1', name: 'title', args: '新名', source: 'user',
    }).success).toBe(true)
    // recordArgs:false 的命令不落 args——字段可选正是为此
    expect(SessionEvent.safeParse({
      ...base, type: 'command/run', commandId: 'c-1', name: 'archive', source: 'user',
    }).success).toBe(true)
  })

  it('command/run 缺 commandId/name 或坏 source → fail loud', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'command/run', name: 'title', source: 'user' }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...base, type: 'command/run', commandId: 'c-1', source: 'user' }).success).toBe(false)
    // v1 发起方只有用户输入行
    expect(SessionEvent.safeParse({ ...base, type: 'command/run', commandId: 'c-1', name: 'title', source: 'model' }).success).toBe(false)
  })

  it('command/done 合法 parse（ok/error 两态 + 可选 message）', () => {
    expect(SessionEvent.safeParse({
      ...base, type: 'command/done', commandId: 'c-1', outcome: { kind: 'ok', message: '已改名' },
    }).success).toBe(true)
    expect(SessionEvent.safeParse({
      ...base, type: 'command/done', commandId: 'c-1', outcome: { kind: 'error', message: '炸了' },
    }).success).toBe(true)
    expect(SessionEvent.safeParse({
      ...base, type: 'command/done', commandId: 'c-1', outcome: { kind: 'ok' },
    }).success).toBe(true) // message 可缺（handler 返回空文本也合法）
  })

  it('command/done outcome.kind 非法 / 缺 commandId 或 outcome → fail loud', () => {
    expect(SessionEvent.safeParse({
      ...base, type: 'command/done', commandId: 'c-1', outcome: { kind: 'maybe' },
    }).success).toBe(false)
    expect(SessionEvent.safeParse({
      ...base, type: 'command/done', outcome: { kind: 'ok' },
    }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...base, type: 'command/done' }).success).toBe(false)
  })

  it('prompt/system：content 必填（缺了 fail loud）——它就是这一轮真发出去的 system', () => {
    expect(SessionEvent.safeParse({ ...base, type: 'prompt/system', content: '你是 daluo。' }).success).toBe(true)
    expect(SessionEvent.safeParse({ ...base, type: 'prompt/system' }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...base, type: 'prompt/system', content: 42 }).success).toBe(false)
  })

  it('演进防线：加 command 两事件后 v1 历史 fixture 仍绿', () => {
    // historicalFixtures 已在上方全量验证；这里确认 union 变宽不破坏 v1 parse
    const v1 = { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' }
    expect(SessionEvent.safeParse(v1).success).toBe(true)
  })
})
