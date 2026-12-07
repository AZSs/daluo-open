import { mkdtemp, rm } from 'node:fs/promises'
import { autoExtractBoundary } from '@daluo/memory'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@daluo/cordis'

import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * turn 心跳的**接线**（`P0-03` 第四件；`spec/turn-heartbeat.md`）。
 *
 * 判据走真 `AgentRunner`：把**边界段**（自动记忆提取那次 LLM 调用）做成一个
 * **永不返回**的 fetch ⇒ 没有心跳就**挂死**；有心跳则 `hardStallMs` 到点**中止这一段**、
 * run 照常返回。这正是「非协作 await 盲区」的本仓形态。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-hb-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** 主循环那次给正常响应；**边界段那次**卡住直到被 abort。 */
function hangingExtractFetch(seen: { aborted: boolean }): typeof fetch {
  let call = 0
  return vi.fn(async (_url: string, init: RequestInit) => {
    call += 1
    if (call === 1) {
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '答复' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    // 边界段：等 abort（不 abort 就永不返回）
    await new Promise<void>((_res, reject) => {
      const onAbort = (): void => {
        seen.aborted = true
        reject(new DOMException('Aborted', 'AbortError'))
      }
      if (init.signal?.aborted === true) {
        onAbort()
        return
      }
      init.signal?.addEventListener('abort', onAbort, { once: true })
    })
    throw new Error('unreachable')
  }) as unknown as typeof fetch
}

// **回合收尾快照（4386cf47）会占用真实时间**，而本文件测的是「时长预算/心跳」的判定，不测快照。
// 快照开着时，它那 ~150ms 会算进 `maxDurationMs`，在慢机器/高负载下把预算吃穿 ⇒ 假红
// （实测：开快照 1047ms/2 次 LLM 调用，关快照 1814ms/4 次）。快照本身由
// `packages/core/test/workspace/turn-end-checkpoint.test.ts` 覆盖。
const 原快照开关 = process.env.DALUO_SNAPSHOT
beforeAll(() => { process.env.DALUO_SNAPSHOT = 'off' })
afterAll(() => {
  if (原快照开关 === undefined) delete process.env.DALUO_SNAPSHOT
  else process.env.DALUO_SNAPSHOT = 原快照开关
})

describe('★ turn 心跳接线（P0-03 第四件）', () => {
  it('★ 边界段卡住 ⇒ 硬顶把它按停（run 正常返回，不挂死），提示与硬顶各回调一次', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const seen = { aborted: false }
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, hangingExtractFetch(seen))
    const silent: number[] = []
    const hard: number[] = []

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '记住：问一句',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      // 边界段的「旁路增强」：真开启，才走得到那段
      autoExtract: autoExtractBoundary({
        store: {
          state: { facts: new Map() },
          remember: async () => ({ ok: true }),
          forget: async () => ({ ok: true }),
        } as never,
      }),
      turnHeartbeat: { silentMs: 20, hardStallMs: 60, graceMs: 10, onSilent: (i) => silent.push(i.silentMs), onHardStall: (i) => hard.push(i.hardStallMs) },
    })
    await decision.fiber.dispose()

    expect(result.reply, 'run 照常返回（不挂死）').toBeTruthy()
    expect(seen.aborted, '硬顶真把边界段的 await 按停').toBe(true)
    expect(silent.length, '先提示').toBeGreaterThanOrEqual(1)
    expect(hard.length, '硬顶只触发一次').toBe(1)
  }, 20_000)

  it('★ 不装心跳 ⇒ 老行为（这一段仍会守着外部 signal，只是没有提示/硬顶）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const seen = { aborted: false }
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, hangingExtractFetch(seen))
    const controller = new AbortController()

    const runner = new AgentRunner()
    const p = runner.run({
      prompt: '记住：问一句',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      signal: controller.signal,
      autoExtract: autoExtractBoundary({
        store: {
          state: { facts: new Map() },
          remember: async () => ({ ok: true }),
          forget: async () => ({ ok: true }),
        } as never,
      }),
    })
    // 不装心跳 ⇒ 只能靠外部 signal 中止（Ctrl+C 那条路）
    for (let i = 0; i < 200 && !seen.aborted; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
      if (i === 20) controller.abort()
    }
    const result = await p
    await decision.fiber.dispose()
    expect(seen.aborted, '外部 signal 仍能中止这一段').toBe(true)
    expect(result.reply).toBeTruthy()
  }, 20_000)
})
