import { describe, expect, it } from 'vitest'

import { 派发mod钩子, 派发prompt提交, 派发turn完成 } from '../src/chat-routes.ts'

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

  it('[AC-34] ★ 钩子带上「收当前轮」回调（server 把本 run 的 abort 递进去）', () => {
    const 收到: { 名: string; opts?: { 收当前轮?: (reason: string) => void } }[] = []
    const mods = {
      钩子: (名: string, _payload?: unknown, opts?: { 收当前轮?: (reason: string) => void }) => {
        收到.push({ 名, ...(opts === undefined ? {} : { opts }) })
        return []
      },
    }
    const 收: string[] = []
    派发mod钩子(mods, 's1.jsonl', '/w', new Set<string>(), (r) => { 收.push(r) })
    expect(收到.map((x) => x.名)).toEqual(['session.start', 'turn.start'])
    收到[0]?.opts?.收当前轮?.('原因')
    expect(收).toEqual(['原因'])

    收到.length = 0
    派发prompt提交(mods, 'hi', 's1.jsonl', '/w', (r) => { 收.push(`p:${r}`) })
    收到[0]?.opts?.收当前轮?.('x')
    expect(收).toContain('p:x')
  })

  it('[AC-12] ★ 去重键含 root：不同工作区同名会话文件各自派发 session.start', () => {
    const 调用: string[] = []
    const mods = { 钩子: (名: string) => { 调用.push(名); return [] } }
    const 已派发 = new Set<string>()
    派发mod钩子(mods, 's1.jsonl', '/w1', 已派发)
    派发mod钩子(mods, 's1.jsonl', '/w2', 已派发)
    expect(调用.filter((n) => n === 'session.start').length).toBe(2)
  })

  it('[AC-12] ★ session.start 抛错不跳过这一轮的 turn.start', () => {
    const 调用: string[] = []
    const mods = { 钩子: (名: string) => { 调用.push(名); if (名 === 'session.start') throw new Error('start 坏了'); return [] } }
    expect(() => 派发mod钩子(mods, 's1.jsonl', '/w', new Set())).not.toThrow()
    expect(调用).toEqual(['session.start', 'turn.start'])
  })

  it('[AC-31] ★ prompt.submit 观察事件带原文/会话/cwd', () => {
    const 调用: { 名: string; payload: unknown }[] = []
    const mods = { 钩子: (名: string, payload?: unknown) => { 调用.push({ 名, payload }); return [] } }
    派发prompt提交(mods, '你好', 's1.jsonl', '/w')
    expect(调用).toEqual([{ 名: 'prompt.submit', payload: { prompt: '你好', session: 's1.jsonl', cwd: '/w' } }])
  })

  it('[AC-25] ★ turn.complete 一轮一次、可带 ok', () => {
    const 调用: { 名: string; payload: unknown }[] = []
    const mods = { 钩子: (名: string, payload?: unknown) => { 调用.push({ 名, payload }); return [] } }
    派发turn完成(mods, 's1.jsonl', '/w', true)
    expect(调用).toEqual([{ 名: 'turn.complete', payload: { session: 's1.jsonl', cwd: '/w', ok: true } }])
  })

  it('[AC-12] ★ 钩子面抛错不影响 /chat（不向外抛）', () => {
    const mods = { 钩子: () => { throw new Error('钩子坏了') } }
    expect(() => 派发mod钩子(mods, 's1.jsonl', '/w', new Set())).not.toThrow()
  })
})
