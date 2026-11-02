/**
 * 「停**这一条**命令」的薄层判据：只验「请求带 session」+「失败把服务端原话交回去」。
 * （点击行为在浏览器里，判据用注入的 `post` 直接驱动，不装 jsdom。）
 */
import { describe, expect, it } from 'vitest'

import { ApiError } from '../../src/lib/api.ts'
import { stopLiveCommand } from '../../src/live/stop.ts'

describe('stopLiveCommand', () => {
  it('成功 ⇒ 空串（卡上不显示多余的话）', async () => {
    const calls: unknown[] = []
    const message = await stopLiveCommand('t1', 's.jsonl', async (path, body) => {
      calls.push({ path, body })
      return { ok: true }
    })
    expect(message).toBe('')
    expect(calls).toEqual([{ path: '/command/stop', body: { toolCallId: 't1', session: 's.jsonl' } }])
  })

  it('没有会话时请求体只带 toolCallId', async () => {
    const calls: unknown[] = []
    await stopLiveCommand('t1', null, async (path, body) => {
      calls.push({ path, body })
      return {}
    })
    expect(calls).toEqual([{ path: '/command/stop', body: { toolCallId: 't1' } }])
  })

  it('409「已结束」⇒ 显示服务端原话（三档结果不折成一个 false）', async () => {
    const message = await stopLiveCommand('t1', 's.jsonl', async () => {
      throw new ApiError('这条命令已经结束了', 409)
    })
    expect(message).toBe('这条命令已经结束了')
  })

  it('非 Error 抛出/空消息 ⇒ 兜底一句，不吞成空白', async () => {
    expect(await stopLiveCommand('t1', null, async () => Promise.reject('boom'))).toBe('停不掉这条命令')
    expect(await stopLiveCommand('t1', null, async () => Promise.reject(new Error('')))).toBe('停不掉这条命令')
  })
})
