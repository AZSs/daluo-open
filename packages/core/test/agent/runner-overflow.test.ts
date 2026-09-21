import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/** overflow 真实恢复 E2E（spec/scheduler.md 决策 3 演进）：mock LLM 返 context-length 400 →
 *  request 路由 detect-overflow → compact 真折叠 → 回归重发成功；熔断耗尽 fail loud；非溢出 400 不触发。 */

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-runof-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const OVERFLOW_BODY = JSON.stringify({
  error: { message: "This model's maximum context length is 65536 tokens. However your messages resulted in 70000 tokens" },
})

function successBody(content = 'ok'): string {
  return JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] })
}

/**
 * 预置一段**够长的历史**（真溢出场景）。
 *
 * **为什么必须有**（G1-32 reclaim 闸）：compact step 现在要过闸——候选得证明「回收 > 重建热前缀的成本」。
 * 一条 prompt 起的新会话历史只有几条消息，`keep=8` 会把它们全保留 ⇒ 折叠后反而更长 ⇒ 闸拦下（正确行为）。
 * 旧夹具（一条 '长任务'）测的其实是「压缩无条件发生」，那正是本笔要废掉的行为。
 */
async function seedLongSession(logFile: string): Promise<void> {
  const log = await EventLog.create(logFile)
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
  let seq = 2
  for (let i = 0; i < 12; i += 1) {
    await log.append({ sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `第${i}轮：${'u'.repeat(2_000)}` })
    seq += 1
    await log.append({
      sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: `答${i}：${'a'.repeat(2_000)}` }],
    })
    seq += 1
  }
}

describe('AgentRunner overflow 恢复（context-length 400）', () => {
  it('溢出 → 自动 compact 折叠历史 → 回归重发 → 成功拿到 reply', async () => {
    const calls: RequestInit[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      calls.push(init)
      if (calls.length === 1) return new Response(OVERFLOW_BODY, { status: 400 })
      return new Response(successBody('恢复成功'), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch

    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const decision = new Context()
    const logFile = await tempFile()
    await seedLongSession(logFile) // 真溢出场景：历史够大，折叠才谈得上回收
    const result = await new AgentRunner().run({ prompt: '继续', sessionId: 's1', logFile, llm, decision })

    expect(result.reply).toContain('恢复成功')
    // 400 不可重试 → 恰好 2 次 fetch（溢出后 compact 回归重发）
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // 日志含 compaction/summary（真折叠）
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().some((e) => e.type === 'compaction/summary')).toBe(true)
    await decision.fiber.dispose()
  })

  it('★ 恒溢出 + 历史可回收 → 压满 3 次后熔断（优雅停 + 「已连续压缩 3 次」进返回文本），fetch 4 次', async () => {
    const fetchMock = vi.fn(async () => new Response(OVERFLOW_BODY, { status: 400 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const decision = new Context()
    const logFile = await tempFile()
    await seedLongSession(logFile) // 每次压缩都真回收 ⇒ 走「压了 3 次仍溢出」的熔断路
    // 不 rejects：调用方能拿到 stopReason（对齐四条业务闸的「优雅停」模式；旧行为是 throw 让 run 崩）
    const result = await new AgentRunner().run({ prompt: '继续', sessionId: 's1', logFile, llm, decision })
    expect(result.stopReason).toBe('compaction-failed')
    expect(result.reply).toContain('上下文溢出自动恢复失败')
    expect(result.reply).toContain('已连续压缩 3 次')
    expect(fetchMock).toHaveBeenCalledTimes(4) // 3 次压缩尝试 + 第 4 次触发熔断（阈值对齐三家 = 3）
    await decision.fiber.dispose()
  })

  /**
   * ★ 压不动时**不许谎报**（G1-32 自审 S1）：历史本来就小（一条 prompt 起的新会话）⇒ 折叠只会更长
   * ⇒ reclaim 闸拒 ⇒ 此前 compactStep 丢弃裁决、无条件计数，于是文案说「已连续压缩 3 次」而日志里
   * **一条压缩事件都没有**，还把同一份超长 prompt **原样重发了 3 次**（每次都撞 400）。
   */
  it('★ 恒溢出但**压不动** ⇒ 如实说「回收不足」并早停（不谎报、不原样重发 3 次）', async () => {
    const fetchMock = vi.fn(async () => new Response(OVERFLOW_BODY, { status: 400 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const decision = new Context()
    const logFile = await tempFile()
    const result = await new AgentRunner().run({ prompt: '长任务', sessionId: 's1', logFile, llm, decision })

    expect(result.stopReason).toBe('compaction-failed')
    expect(result.reply).toContain('上下文溢出自动恢复失败')
    expect(result.reply, '要说清是「压不动」').toContain('回收不足')
    expect(result.reply, '不许说没发生的事').not.toContain('已连续压缩')
    // 只发了 1 次：撞 400 → 压不动 → 停。**一次多余的「原样重发」都没发生**
    // （旧行为：重发 3 次、每次必然再撞 400，还谎报「已连续压缩 3 次」）
    expect(fetchMock, '压不动就别再原样重发').toHaveBeenCalledTimes(1)
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().some((e) => e.type === 'compaction/summary'), '历史未被改动').toBe(false)
    await decision.fiber.dispose()
  })

  it('非溢出 400（invalid api key）→ 不触发恢复，run reject 且无 compaction', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'invalid api key' } }), { status: 400 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const decision = new Context()
    const logFile = await tempFile()
    await expect(
      new AgentRunner().run({ prompt: 'hi', sessionId: 's1', logFile, llm, decision }),
    ).rejects.toThrow(/400/)
    expect(fetchMock).toHaveBeenCalledTimes(1) // 400 硬错不重试
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().some((e) => e.type === 'compaction/summary')).toBe(false)
    await decision.fiber.dispose()
  })
})
