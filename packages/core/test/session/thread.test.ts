import { describe, expect, it } from 'vitest'

import { buildThread } from '../../src/session/thread.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

const ev = (seq: number, type: string, extra: Record<string, unknown>): SessionEvent =>
  ({ sessionId: 's-1', seq, ts: `2026-11-03T10:00:0${String(seq)}.000Z`, type, ...extra }) as unknown as SessionEvent

describe('buildThread（事件 → 回合视图，模块 5 的呈现投影）', () => {
  it('用户 / 助手 / 工具调用按发生序成回合，tool/result 补回同一次调用', () => {
    const view = buildThread([
      ev(1, 'message/user', { content: '把 check 跑绿' }),
      ev(2, 'message/assistant', {
        content: [
          { type: 'reasoning', text: '先看清单' },
          { type: 'text', text: '好，我先跑一遍。' },
          { type: 'tool-call', toolCallId: 't1', toolName: 'bash', input: { command: 'npm run check' } },
        ],
      }),
      ev(3, 'tool/result', { toolCallId: 't1', output: { ok: true, output: 'all green' } }),
    ])
    expect(view.turns).toHaveLength(2)
    expect(view.turns[0]).toMatchObject({ role: 'user', text: '把 check 跑绿', seq: 1 })
    expect(view.turns[1]).toMatchObject({ role: 'assistant', text: '好，我先跑一遍。', reasoning: '先看清单', seq: 2 })
    expect(view.turns[1]?.toolCalls[0]).toMatchObject({ toolCallId: 't1', toolName: 'bash', state: 'done' })
    expect(view.total).toBe(3)
  })

  it('[AC-6] ★ tool/result 的 data 随投影下来，并附服务端算好的一行摘要（网页据此显示）', () => {
    const view = buildThread([
      ev(1, 'message/assistant', {
        content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'bash', input: { command: 'npm run check' } }],
      }),
      ev(2, 'tool/result', { toolCallId: 't1', output: { ok: true, output: 'all green' }, data: { code: 0, lines: 12 } }),
    ])
    const call = view.turns[0]?.toolCalls[0]
    expect(call?.data).toEqual({ code: 0, lines: 12 })
    expect(call?.摘要).toBe('exit 0 · 12 行输出')
  })

  it('[AC-7] ★ data 形状不认识时不给摘要（不猜；页面回落原文本，零回归）', () => {
    const view = buildThread([
      ev(1, 'message/assistant', {
        content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'bash', input: { command: 'x' } }],
      }),
      ev(2, 'tool/result', { toolCallId: 't1', output: { ok: true, output: 'x' }, data: { 未来形状: 1 } }),
    ])
    const call = view.turns[0]?.toolCalls[0]
    expect(call?.data).toEqual({ 未来形状: 1 })
    expect(call?.摘要).toBeUndefined()
  })

  it('用户随消息附的图原样带出（模块 17：页面据此画缩略图，别只留一句占位文本）', () => {
    const 图 = { path: '/ws/.daluo/uploads/a.png', mediaType: 'image/png', bytes: 16883, width: 520, height: 340 }
    const view = buildThread([ev(1, 'message/user', { content: '[图片 #1]', images: [图] })])
    expect(view.turns[0]?.images).toEqual([图])
  })

  it('★ 没有 tool/result 的调用如实标 running（不假装完成）', () => {
    const view = buildThread([
      ev(1, 'message/assistant', { content: [{ type: 'tool-call', toolCallId: 't9', toolName: 'read', input: { path: 'a.ts' } }] }),
    ])
    expect(view.turns[0]?.toolCalls[0]).toMatchObject({ state: 'running' })
  })

  it('★ 结果里带 error / ok:false ⇒ state=error（不是 done）', () => {
    const view = buildThread([
      ev(1, 'message/assistant', { content: [{ type: 'tool-call', toolCallId: 't2', toolName: 'bash', input: {} }] }),
      ev(2, 'tool/result', { toolCallId: 't2', output: { error: 'exit 1' } }),
      ev(3, 'message/assistant', { content: [{ type: 'tool-call', toolCallId: 't3', toolName: 'bash', input: {} }] }),
      ev(4, 'tool/result', { toolCallId: 't3', output: { ok: false } }),
    ])
    expect(view.turns[0]?.toolCalls[0]?.state).toBe('error')
    expect(view.turns[1]?.toolCalls[0]?.state).toBe('error')
  })

  it('元数据（goal / todos / planMode / inbox）来自 fold，不重复实现', () => {
    const view = buildThread([
      ev(1, 'goal/set', { goalId: 'g1', objective: '把 Web 前端做完', status: 'active' }),
      ev(2, 'todo/update', { todos: [{ text: '模块 5', status: 'doing' }] }),
      ev(3, 'plan/mode', { active: true }),
      ev(4, 'inbox/queued', { id: 'q1', content: '顺便修一下', placement: 'queued' }),
    ])
    expect(view.goal?.objective).toBe('把 Web 前端做完')
    expect(view.todos).toHaveLength(1)
    expect(view.planMode).toBe(true)
    expect(view.inbox.pending).toEqual([{ id: 'q1', content: '顺便修一下', placement: 'queued' }])
  })

  it('★ 待应答的审批/提问原样带出（卡片形态由这些字段决定）', () => {
    const view = buildThread([
      ev(1, 'ask/requested', {
        id: 'a1', kind: 'permission', question: '允许写 App.tsx？', toolName: 'write',
        input: { path: 'packages/web/src/App.tsx' }, riskLevel: 'medium', allowModify: true,
        permissionOptions: [{ optionId: 'allow', label: '允许执行', effect: 'allow' }],
        origin: 'agent', expiresAt: '2026-11-03T10:01:00.000Z',
      }),
      ev(2, 'ask/requested', { id: 'a2', kind: 'question', question: '用哪种分页？', multiSelect: false, options: [{ label: '按钮' }, { label: '自动' }] }),
    ])
    expect(view.asks.pending).toHaveLength(2)
    expect(view.asks.pending[0]).toMatchObject({ id: 'a1', kind: 'permission', riskLevel: 'medium', allowModify: true })
    expect(view.asks.pending[1]).toMatchObject({ id: 'a2', kind: 'question' })
    expect(view.asks.pending[1]?.options).toHaveLength(2)
  })

  it('会话内权限档随投影带出（设置页据此显示「当前会话档」）', () => {
    const view = buildThread([ev(1, 'policy/profile', { profile: 'workspace', by: 'user' })])
    expect(view.profile).toBe('workspace')
    expect(buildThread([]).profile).toBeUndefined()
  })

  it('assistant/delta 不进投影（流式由页面侧消费）；空日志 total=0', () => {
    const view = buildThread([
      ev(1, 'assistant/delta', { delta: { kind: 'text', text: '流式中' } }),
    ])
    expect(view.turns).toHaveLength(0)
    expect(view.total).toBe(1)
    expect(buildThread([]).total).toBe(0)
  })
})

describe('上下文水位（模块 23 帧 08：读侧取 context/report）', () => {
  it('★ 取**最后一条** context/report；没有就 undefined（纯遥测不进 fold）', () => {
    const view = buildThread([
      ev(1, 'context/report', { tokens: 1000, window: 100000, historyTokens: 900 }),
      ev(2, 'message/user', { content: 'x' }),
      ev(3, 'context/report', { tokens: 620000, window: 1000000, threshold: 967000 }),
    ])
    expect(view.context).toMatchObject({ seq: 3, tokens: 620000, window: 1000000, threshold: 967000 })
    // 上一条的 historyTokens 不许串到这一条（整行按「那一刻」给）
    expect(view.context?.historyTokens).toBeUndefined()
    expect(buildThread([ev(1, 'message/user', { content: 'x' })]).context).toBeUndefined()
  })
})
