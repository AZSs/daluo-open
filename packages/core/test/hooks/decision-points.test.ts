import { describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import {
  dispatchErrorPoint,
  dispatchRequestPoint,
  dispatchToolPoint,
} from '../../src/hooks/decision-points.ts'
import type { PendingRequest } from '../../src/hooks/decision-points.ts'

/** 决策点可插拔体系 v1（spec/decision-points.md）：
 * 决策点 = cordis 原生 waterfall 事件（listener return 改值 / throw 短路），Events augmentation 类型化。 */

const baseRequest: PendingRequest = {
  messages: [{ role: 'user', content: 'hi' }],
  model: 'deepseek-v4-flash',
}

describe('before/request 决策点', () => {
  it('ctx.on 挂拦截 → dispatchRequestPoint 派发 → listener return 改值生效', async () => {
    const ctx = new Context()
    ctx.on('before/request', (req) => ({ ...req, model: 'other-model' }))

    const result = dispatchRequestPoint(ctx, baseRequest)
    expect(result.model).toBe('other-model')
    await ctx.fiber.dispose()
  })

  it('无拦截时返回原值', async () => {
    const ctx = new Context()
    const result = dispatchRequestPoint(ctx, baseRequest)
    expect(result).toEqual(baseRequest)
    await ctx.fiber.dispose()
  })

  it('listener throw → dispatch 抛（短路）', async () => {
    const ctx = new Context()
    ctx.on('before/request', () => {
      throw new Error('blocked')
    })

    expect(() => dispatchRequestPoint(ctx, baseRequest)).toThrow(/blocked/)
    await ctx.fiber.dispose()
  })

  it('listener 原样返回可保留（identity）', async () => {
    const ctx = new Context()
    ctx.on('before/request', (req) => req) // 不改

    const result = dispatchRequestPoint(ctx, baseRequest)
    expect(result).toEqual(baseRequest)
    await ctx.fiber.dispose()
  })
})

describe('before/tool 决策点', () => {
  const baseCall = { toolCallId: 'call_1', toolName: 'read', input: { path: 'a.ts' } }

  it('listener 改 input 生效', async () => {
    const ctx = new Context()
    ctx.on('before/tool', (call) => ({ ...call, input: { ...(call.input as object), path: 'b.ts' } }))

    const result = dispatchToolPoint(ctx, baseCall)
    expect((result.input as { path: string }).path).toBe('b.ts')
    await ctx.fiber.dispose()
  })

  it('无拦截返回原 call', async () => {
    const ctx = new Context()
    expect(dispatchToolPoint(ctx, baseCall)).toEqual(baseCall)
    await ctx.fiber.dispose()
  })
})

describe('on/error 决策点', () => {
  it('无拦截默认 propagate 原错误', async () => {
    const ctx = new Context()
    const err = new Error('boom')
    expect(dispatchErrorPoint(ctx, err)).toEqual({ kind: 'propagate', error: err })
    await ctx.fiber.dispose()
  })

  it('listener 决定 handled → 吞错误', async () => {
    const ctx = new Context()
    ctx.on('on/error', () => ({ kind: 'handled' } as const))

    expect(dispatchErrorPoint(ctx, new Error('boom'))).toEqual({ kind: 'handled' })
    await ctx.fiber.dispose()
  })
})
