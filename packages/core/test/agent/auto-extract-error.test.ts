/**
 * 自动提取失败要**留痕**（评审 P2「自动提取失败默认不可见」）。
 *
 * 判据为什么这么写：这条改动的全部价值在**事后可诊断**，所以断言必须落在**日志事件**上，
 * 而不是「run 没抛错」——后者在改之前就是绿的（空 catch 当然不抛）。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { autoExtractBoundary, MemoryLog } from '@daluo/memory'
import { EventLog } from '../../src/session/event-log.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 第一次请求正常回文本（主循环），之后的调用按 `failFrom` 起全部 500。 */
function mockLlm(opts: { failFrom: number }): { llm: LlmClient; calls: () => number } {
  let i = 0
  const fetchMock = vi.fn(async () => {
    i += 1
    if (i >= opts.failFrom) return new Response('upstream exploded', { status: 500 })
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => i }
}

describe('自动提取失败留痕（memory/extract.error）', () => {
  it('★ 提取的 LLM 调用抛错 ⇒ 日志里有一条带 error 的 memory/extract（不再零痕迹）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-extract-error-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const { llm, calls } = mockLlm({ failFrom: 2 })
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const runner = new AgentRunner()

    await expect(runner.run({ prompt: '记住：聊点东西', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) }))
      .resolves.toBeDefined() // run 本身仍成功（旁路增强不阻断主循环）
    // 主循环一次 + 提取一次（客户端对 5xx 有重试，所以只断言「不止主循环那一次」）
    expect(calls()).toBeGreaterThanOrEqual(2)

    const log = await EventLog.restore(logFile)
    const 提取 = log.snapshot().filter((e) => e.type === 'memory/extract')
    expect(提取, '★ 失败也要有一条').toHaveLength(1)
    const 事件 = 提取[0] as { error?: string; admitted?: string[]; failedClosed?: boolean; ignorable?: boolean }
    expect(事件.error, '带得上错误摘要').toBeTruthy()
    expect(事件.admitted).toEqual([])
    expect(事件.failedClosed, '与「解析失败」区分开：这里连输出都没拿到').toBeUndefined()
    expect(事件.ignorable, '纯诊断，不进 fold').toBe(true)
    await decision.fiber.dispose()
  })

  it('正常提取时不带 error（别把成功路径也写成「失败留痕」）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-extract-ok-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const extraction = JSON.stringify([{
      key: 'auto-key', content: '自动提取的记忆', memoryType: 'project', confidence: 0.7,
      action: 'admit', transferableTo: ['同类项目的测试命令'],
    }])
    let i = 0
    const fetchMock = vi.fn(async () => {
      i += 1
      const content = i === 1 ? '好' : extraction
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    await new AgentRunner().run({ prompt: '记住：聊点东西', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })

    const log = await EventLog.restore(logFile)
    const 提取 = log.snapshot().filter((e) => e.type === 'memory/extract') as { error?: string }[]
    expect(提取.length).toBeGreaterThanOrEqual(1)
    expect(提取.every((e) => e.error === undefined), '成功路径不带 error').toBe(true)
    await decision.fiber.dispose()
  })
})
