import { describe, expect, it } from 'vitest'

import { runToolWithDeadline } from '../../src/agent/tool-deadline.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * ② 工具错误的收口（`tool.ts:3`「工具错误是结果不是崩溃」）。
 *
 * `Tool.run` 的契约是返回 `{kind:'error'}`；但只要某个工具（或它调用的库）抛了，此前
 * `runToolWithDeadline` 的两条路径都是**裸 `tool.run`**：无 `timeoutMs` 直接 `return tool.run(...)`，
 * 有超时则把它塞进 `Promise.race`——两条都会把异常一路抛到 `tool-dispatch` → `Scheduler.run`
 * （`scheduler.ts` 也没有兜底）⇒ 整个 run 崩掉，而模型只看到「这一轮没了」。
 *
 * 兜底放在这里而不是每个工具里：这是**所有** `tool.run` 的唯一执行点（REPL 内层调用也走它）。
 */

const 抛错工具 = (name = 'boom'): Tool => ({
  name,
  description: 'stub（run 必抛）',
  parameters: { type: 'object', properties: {} },
  readOnly: false,
  run: async () => {
    throw new Error(`${name} 内部炸了`)
  },
})

describe('runToolWithDeadline：工具抛错 → error 结果（不崩溃）', () => {
  it('无 timeoutMs 路径：抛错被转成 error，点名工具与原始消息', async () => {
    const outcome = await runToolWithDeadline(抛错工具(), {}, undefined)
    expect(outcome.kind).toBe('error')
    const message = outcome.kind === 'error' ? outcome.message : ''
    expect(message).toContain('boom')
    expect(message).toContain('boom 内部炸了')
    expect(message).toContain('未崩溃')
  })

  it('带 timeoutMs 路径：同样被转成 error（不是 Promise.race 把异常抛出去）', async () => {
    const outcome = await runToolWithDeadline({ ...抛错工具('slow-boom'), timeoutMs: 1_000 }, {}, undefined)
    expect(outcome.kind).toBe('error')
    const message = outcome.kind === 'error' ? outcome.message : ''
    expect(message).toContain('slow-boom 内部炸了')
  })

  it('异步 reject（不是同步 throw）也被收口', async () => {
    const tool: Tool = {
      ...抛错工具('async-boom'),
      run: async () => Promise.reject(new Error('异步炸了')),
    }
    const outcome = await runToolWithDeadline(tool, {}, undefined)
    expect(outcome.kind).toBe('error')
    expect(outcome.kind === 'error' ? outcome.message : '').toContain('异步炸了')
  })

  it('正常工具不受影响（成功结果原样返回）', async () => {
    const tool: Tool = {
      ...抛错工具('ok'),
      run: async () => ({ kind: 'success', output: 'fine' }),
    }
    await expect(runToolWithDeadline(tool, {}, undefined)).resolves.toEqual({ kind: 'success', output: 'fine' })
  })
})
