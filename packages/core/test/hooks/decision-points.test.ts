import { describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import {
  dispatchErrorPoint,
  dispatchRequestPoint,
  dispatchPreExecute,
  dispatchExecute,
  dispatchPostExecute,
} from '../../src/hooks/decision-points.ts'
import type { PendingRequest, ToolPreExecution } from '../../src/hooks/decision-points.ts'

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

describe('tools/pre-execute 决策点（三阶段 waterfall 之一，spec/tool-registry.md 批E）', () => {
  const baseExec: ToolPreExecution = { toolCallId: 'call_1', toolName: 'read', input: { path: 'a.ts' } }

  it('listener 改 input（返回 allow outcome）生效', async () => {
    const ctx = new Context()
    ctx.on('tools/pre-execute', (exec) => ({ kind: 'allow', input: { ...(exec.input as object), path: 'b.ts' } }))

    const result = await dispatchPreExecute(ctx, baseExec)
    expect(result.kind).toBe('allow')
    expect((result.kind === 'allow' ? result.input as { path: string } : undefined)!.path).toBe('b.ts')
    await ctx.fiber.dispose()
  })

  it('listener 返回 deny 短路', async () => {
    const ctx = new Context()
    ctx.on('tools/pre-execute', () => ({ kind: 'deny', reason: 'blocked' }))
    expect(await dispatchPreExecute(ctx, baseExec)).toEqual({ kind: 'deny', reason: 'blocked' })
    await ctx.fiber.dispose()
  })

  it('无拦截默认 allow 原 input', async () => {
    const ctx = new Context()
    expect(await dispatchPreExecute(ctx, baseExec)).toEqual({ kind: 'allow', input: { path: 'a.ts' } })
    await ctx.fiber.dispose()
  })
})

describe('tools/execute 决策点（async around，可换执行）', () => {
  it('无拦截 → innermost（schema+run）执行', async () => {
    const ctx = new Context()
    const result = await dispatchExecute(ctx, { toolCallId: 'c', toolName: 'read', input: {}, meta: undefined }, async () => ({ kind: 'success', output: 'ran' }))
    expect(result).toEqual({ kind: 'success', output: 'ran' })
    await ctx.fiber.dispose()
  })

  it('listener around 换执行结果（短路 innermost）', async () => {
    const ctx = new Context()
    ctx.on('tools/execute', async () => ({ kind: 'success', output: 'intercepted' }))
    const result = await dispatchExecute(ctx, { toolCallId: 'c', toolName: 'read', input: {}, meta: undefined }, async () => ({ kind: 'success', output: 'ran' }))
    expect(result).toEqual({ kind: 'success', output: 'intercepted' })
    await ctx.fiber.dispose()
  })
})

describe('tools/post-execute 决策点（async around，可追加诊断）', () => {
  it('无拦截默认 accept 原 output', async () => {
    const ctx = new Context()
    const result = await dispatchPostExecute(ctx, { toolCallId: 'c', toolName: 'edit', input: { path: 'a.ts' }, output: 'ok', meta: { readOnly: false, fileAccess: { op: 'edit' } } })
    expect(result).toEqual({ kind: 'accept', output: 'ok' })
    await ctx.fiber.dispose()
  })

  it('listener around 追加诊断块', async () => {
    const ctx = new Context()
    ctx.on('tools/post-execute', async (_result, next) => {
      const out = await next()
      if (out.kind === 'accept' && typeof out.output === 'string') return { kind: 'accept', output: `${out.output}\n<diag>` }
      return out
    })
    const result = await dispatchPostExecute(ctx, { toolCallId: 'c', toolName: 'edit', input: { path: 'a.ts' }, output: 'ok', meta: { readOnly: false, fileAccess: { op: 'edit' } } })
    expect(result).toEqual({ kind: 'accept', output: 'ok\n<diag>' })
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
