import { describe, expect, it } from 'vitest'

import { SessionEvent } from '../../src/session/event/schema.ts'
import { foldSession } from '../../src/session/fold.ts'
import { buildThread } from '../../src/session/thread.ts'

/**
 * **`run/aborted` 终止态**（`D-24`；用户 2026-11-28 选 A：只标终止、不续跑、不改写结局）。
 *
 * 应用退出时服务端为在跑的会话补一条；读侧据此如实说「已终止 · 应用退出」。这里钉三条：
 * ①schema 认它且 `reason` 是闭集；②fold 记下它；③thread 只在它是**最后一条**时当成当前态
 * （之后又落了消息 = 这一轮继续了，它只留审计价值）。
 */
const 事件 = (body: Record<string, unknown>): ReturnType<typeof SessionEvent.parse> =>
  SessionEvent.parse({ sessionId: 's-1', seq: 1, ts: '2026-11-28T10:00:00.000Z', ...body })

const 造 = (): ReturnType<typeof SessionEvent.parse>[] => [
  事件({ type: 'session/created', seq: 1 }),
  事件({ type: 'message/user', seq: 2, content: '跑个长活' }),
  事件({ type: 'message/assistant', seq: 3, content: [{ type: 'text', text: '在跑' }] }),
]

describe('[AC-67] run/aborted 终止态', () => {
  it('★ schema：认 `{type:"run/aborted", reason:"app-exit"}`，未知 reason 拒收（闭集）', () => {
    const e = 事件({ type: 'run/aborted', seq: 4, reason: 'app-exit' })
    expect(e.type).toBe('run/aborted')
    expect(() => 事件({ type: 'run/aborted', seq: 4, reason: 'crash' })).toThrow()
  })

  it('★ fold：记下最后一条终止记录（seq/ts/reason 都在）', () => {
    const 态 = foldSession([...造(), 事件({ type: 'run/aborted', seq: 4, reason: 'app-exit' })])
    expect(态.abortedRun).toEqual({ seq: 4, ts: '2026-11-28T10:00:00.000Z', reason: 'app-exit' })
  })

  it('★ thread：`run/aborted` 是最后一条 ⇒ 交付 `aborted`（界面据此画「已终止 · 应用退出」）', () => {
    const view = buildThread([...造(), 事件({ type: 'run/aborted', seq: 4, reason: 'app-exit' })])
    expect(view.aborted).toEqual({ seq: 4, ts: '2026-11-28T10:00:00.000Z', reason: 'app-exit' })
  })

  it('★ thread：它后面又落了消息 ⇒ 不再是"当前态"（这一轮继续了）', () => {
    const view = buildThread([
      ...造(),
      事件({ type: 'run/aborted', seq: 4, reason: 'app-exit' }),
      事件({ type: 'message/user', seq: 5, content: '再试一次' }),
    ])
    expect(view.aborted).toBeUndefined()
  })
})
