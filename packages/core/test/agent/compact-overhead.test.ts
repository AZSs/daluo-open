import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **压缩阈值纳入静态 system + 工具面开销**（`P1-d`，spec/compaction.md 演进）。
 *
 * 缺陷对象：阈值只比「历史」这一半——窗口是**模型**的窗口，静态 system（几 k）与工具定义（可达 30k）
 * 同样吃它。工具面 30k + 历史 70k 时「历史没超阈值（95k）」，但整请求已 100k+：压缩不触发，
 * 只能等 provider 400 由 overflow 恢复兜底（恢复时已经白付一次失败请求）。
 *
 * 判据（同一份历史、只改静态开销）：②静态开销大 ⇒ `promptTokens` 越阈值 ⇒ 真压缩；
 * ①静态开销小 ⇒ 历史本身没越阈值 ⇒ 不压缩。两步都断言，才证明「是开销把它推过去的」。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 预算 = { contextWindowTokens: 20_000, reserveOutputTokens: 1_000, bufferTokens: 1_000, keepMessages: 2, enableLlmSummary: false } // 阈值 = 18_000

function mockLlm(): LlmClient {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

/** 种历史：5 轮 user+assistant，各 3_600 字符 ⇒ 历史 ≈ 36k 字符 ≈ 9k token（**低于**阈值 18k）。 */
async function 种历史(logFile: string): Promise<void> {
  const log = await EventLog.create(logFile)
  let seq = 1
  const ts = new Date().toISOString()
  await log.append({ sessionId: 's1', seq: seq++, ts, type: 'session/created' })
  for (let i = 0; i < 5; i += 1) {
    await log.append({ sessionId: 's1', seq: seq++, ts, type: 'message/user', content: `第${i}轮：${'q'.repeat(3_600)}` })
    await log.append({ sessionId: 's1', seq: seq++, ts, type: 'message/assistant', content: [{ type: 'text', text: `第${i}答复：${'a'.repeat(3_600)}` }] } as never)
  }
}

async function 跑一次(logFile: string, coreSystem: string): Promise<{ types: string[] }> {
  const decision = new Context()
  try {
    await new AgentRunner().run({
      prompt: '继续',
      sessionId: 's1', logFile, llm: mockLlm(), decision,
      tools: [],
      coreSystem, // **静态 system**（`extraSystem` 走动态 context 块、不算静态开销）
      compact: 预算,
    })
  } finally {
    await decision.fiber.dispose()
  }
  return { types: (await EventLog.restore(logFile)).snapshot().map((e) => e.type) }
}

describe('压缩阈值纳入静态 system + 工具面开销（P1-d）', () => {
  it('★ 历史本身没越阈值、但静态开销把它推过去 ⇒ 真压缩（旧口径会一直等到 400）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-overhead-'))
    dirs.push(dir)
    const logFile = join(dir, 's.jsonl')
    await 种历史(logFile)
    // 额外静态 system 40k 字符 ≈ 10k token：历史 9k + 开销 10k + 基础 system ≈ 20k+ > 阈值 18k
    const { types } = await 跑一次(logFile, 'x'.repeat(40_000))
    expect(types, '整请求估算越阈值 ⇒ 必须有压缩').toContain('compaction/summary')
  })

  it('对照：同一份历史 + 很小的静态开销 ⇒ 不压缩（证明是开销把它推过去的，不是历史自己）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-overhead-ctl-'))
    dirs.push(dir)
    const logFile = join(dir, 's.jsonl')
    await 种历史(logFile)
    const { types } = await 跑一次(logFile, 'x'.repeat(1_000))
    expect(types, '历史 9k + 开销 ~0.25k 仍在阈值下').not.toContain('compaction/summary')
    expect(types).not.toContain('compaction/reclaim')
  })

  it('★ 工具定义也算开销（不只是 system）：大工具面同样把历史推过阈值', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-overhead-tools-'))
    dirs.push(dir)
    const logFile = join(dir, 's.jsonl')
    await 种历史(logFile)
    const decision = new Context()
    // 一个大 description 的工具 ⇒ 工具定义 JSON ≈ 40k 字符 ≈ 10k token
    const 大工具 = {
      name: 'big_tool',
      description: 'y'.repeat(40_000),
      readOnly: true,
      parameters: { type: 'object', properties: {} },
      run: async () => ({ kind: 'success' as const, output: 'ok' }),
    }
    try {
      await new AgentRunner().run({
        prompt: '继续', sessionId: 's1', logFile, llm: mockLlm(), decision,
        tools: [大工具], compact: 预算,
      })
    } finally {
      await decision.fiber.dispose()
    }
    const types = (await EventLog.restore(logFile)).snapshot().map((e) => e.type)
    expect(types, '工具面开销纳入阈值 ⇒ 压缩触发').toContain('compaction/summary')
  })
})
