import { describe, expect, it } from 'vitest'

import { 派发mod钩子 } from '../src/chat-routes.ts'

/**
 * `/chat` 的 mods 生命周期（`X-03`，AC-12）：
 * `session.start` **每个会话一次**、`turn.start` 每轮一次；钩子面抛错不能拖死一次 /chat。
 */
describe('server mods 生命周期', () => {
  it('[AC-12] ★ session.start 每会话一次，turn.start 每轮一次', () => {
    const 调用: { 名: string; payload: unknown }[] = []
    const mods = { 钩子: (名: string, payload?: unknown) => { 调用.push({ 名, payload }); return [] } }
    const 已派发 = new Set<string>()
    派发mod钩子(mods, 's1.jsonl', '/w', 已派发)
    派发mod钩子(mods, 's1.jsonl', '/w', 已派发)
    expect(调用.map((c) => c.名)).toEqual(['session.start', 'turn.start', 'turn.start'])
    expect(调用[0]?.payload).toEqual({ session: 's1.jsonl', cwd: '/w' })

    派发mod钩子(mods, 's2.jsonl', '/w', 已派发)
    expect(调用.map((c) => c.名)).toEqual(['session.start', 'turn.start', 'turn.start', 'session.start', 'turn.start'])
  })

  it('[AC-12] ★ 钩子面抛错不影响 /chat（不向外抛）', () => {
    const mods = { 钩子: () => { throw new Error('钩子坏了') } }
    expect(() => 派发mod钩子(mods, 's1.jsonl', '/w', new Set())).not.toThrow()
  })
})
