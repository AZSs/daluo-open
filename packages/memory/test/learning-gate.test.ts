import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core/internal'
import { EventLog } from '@daluo/core/internal'
import { MemoryLog } from '../src/memory.ts'
import { autoExtractBoundary } from '../src/boundary.ts'
import {
  CORRECTION_CUES,
  DEFAULT_MAX_ANALYSES_PER_PROCESS,
  detectLearningSignal,
} from '../src/learning-signal.ts'
import type { SessionEvent } from '@daluo/core/internal'

/**
 * **沉淀前的成本闸 + 每进程分析上限**（`P1-f`，spec/a4-memory.md 演进「沉淀成本」）。
 *
 * 判据：①纯函数证据判定（纠错线索 / 验证结论 / 工具失败；动态上下文块与助手发言不算）；
 * ②无证据的 run **零提取 LLM 调用**，且 `memory/extract.gate` 留痕；③上限生效（第 N+1 次跳过、
 * 零调用、留 `analysis-limit`）；④被成本闸跳过的不占额度（没花钱的不算一次分析）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const user = (text: string, source?: string) => ({ role: 'user', content: text, ...(source !== undefined ? { source } : {}) })
const assistant = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }] })

describe('detectLearningSignal（纯函数：证据判定）', () => {
  it('★ 用户纠错/偏好线索 ⇒ correction；英文大小写不敏感', () => {
    expect(detectLearningSignal({ messages: [user('记住：以后装依赖都走 pnpm')], events: [] })).toMatchObject({ kind: 'correction' })
    expect(detectLearningSignal({ messages: [user('Always run the tests before commit')], events: [] })).toMatchObject({ kind: 'correction' })
    expect(CORRECTION_CUES).toContain('记住')
  })

  it('★ 动态上下文块与助手发言不算证据（与「用户依据」闸同一条纪律）', () => {
    expect(detectLearningSignal({ messages: [user('[context:date] 2026-11-19', 'context')], events: [] })).toBeUndefined()
    expect(detectLearningSignal({ messages: [assistant('记住要跑测试')], events: [] })).toBeUndefined()
  })

  it('★ 验证结论 ⇒ verification；工具失败（error / 非零退出码）⇒ tool-failure', () => {
    expect(detectLearningSignal({ messages: [], events: [{ type: 'verify/verdict' }] })).toMatchObject({ kind: 'verification' })
    expect(detectLearningSignal({ messages: [], events: [{ type: 'tool/result', output: { error: 'boom' } }] }))
      .toMatchObject({ kind: 'tool-failure' })
    expect(detectLearningSignal({ messages: [], events: [{ type: 'tool/result', output: 'ok', exitSemantics: { code: 2 } }] }))
      .toMatchObject({ kind: 'tool-failure' })
    expect(detectLearningSignal({ messages: [], events: [{ type: 'tool/result', output: 'ok', exitSemantics: { code: 0 } }] }))
      .toBeUndefined()
  })

  it('★ 多条同时成立 ⇒ 固定优先级（correction > verification > tool-failure，同输入同结论）', () => {
    const 全有 = detectLearningSignal({
      messages: [user('不要用 npm，用 pnpm')],
      events: [{ type: 'verify/verdict' }, { type: 'tool/result', output: { error: 'x' } }],
    })
    expect(全有?.kind).toBe('correction')
    const 只剩两类 = detectLearningSignal({ messages: [], events: [{ type: 'verify/verdict' }, { type: 'tool/result', output: { error: 'x' } }] })
    expect(只剩两类?.kind).toBe('verification')
  })
})

/** 造日志 + store + 假 LLM（记录调用次数；返回合法候选 JSON）。 */
async function 环境(opts: { 候选?: unknown[] } = {}): Promise<{ log: EventLog; store: MemoryLog; calls: () => number }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-gate-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' } as SessionEvent)
  const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(opts.候选 ?? []) } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return { log, store, calls: () => n, ...{ llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock) } as object } as never
}

async function 跑边界(input: {
  log: EventLog
  store: MemoryLog
  llm: LlmClient
  maxAnalysesPerProcess?: number
}): Promise<void> {
  await autoExtractBoundary({
    store: input.store,
    ...(input.maxAnalysesPerProcess !== undefined ? { maxAnalysesPerProcess: input.maxAnalysesPerProcess } : {}),
  }).run({ log: input.log, llm: input.llm, sessionId: 's1' })
}

const 提取事件 = (log: EventLog): { gate?: { reason: string; detail: string }; admitted?: string[]; emptyResult?: true; error?: string }[] =>
  log.snapshot().filter((e) => e.type === 'memory/extract') as never

describe('边界：成本闸（无证据 ⇒ 零 LLM 调用）', () => {
  it('★ 闲聊 run：提取调用 0 次；memory/extract 带 gate=no-evidence 留痕', async () => {
    const { log, store, llm, calls } = (await 环境()) as unknown as { log: EventLog; store: MemoryLog; llm: LlmClient; calls: () => number }
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'message/user', content: '今天天气不错' } as SessionEvent)
    await 跑边界({ log, store, llm })
    expect(calls(), '没有学习证据 ⇒ 连提取 LLM 都不发').toBe(0)
    const [ev] = 提取事件(log)
    expect(ev?.gate?.reason).toBe('no-evidence')
    expect(ev?.gate?.detail).toContain('不发提取调用')
    expect(ev?.admitted).toEqual([])
  })

  it('★ 纠错线索 ⇒ 真发一次提取调用并写入（闸不能把正常学习一起关掉）', async () => {
    const 候选 = [{
      key: 'pnpm-only', content: '装依赖一律用 pnpm', memoryType: 'project', confidence: 0.9, action: 'admit',
      transferableTo: ['同类 Node 项目'], condition: '安装依赖时',
      evidence: [{ id: 'u1', quote: '以后装依赖都走 pnpm' }],
    }]
    const { log, store, llm, calls } = (await 环境({ 候选 })) as unknown as { log: EventLog; store: MemoryLog; llm: LlmClient; calls: () => number }
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'message/user', content: '记住：以后装依赖都走 pnpm' } as SessionEvent)
    await 跑边界({ log, store, llm })
    expect(calls()).toBe(1)
    expect([...store.state.facts.keys()]).toContain('pnpm-only')
    expect(提取事件(log)[0]?.admitted).toEqual(['pnpm-only'])
  })

  it('★ 工具失败 / 验证结论同样放行（两条独立证据来源）', async () => {
    const { log, store, llm, calls } = (await 环境()) as unknown as { log: EventLog; store: MemoryLog; llm: LlmClient; calls: () => number }
    // 先有 tool-call（EventLog 拒收孤儿 result），再有失败结果
    await log.append({
      sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'false' } }],
    } as never)
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'tool/result', toolCallId: 'c1', output: { error: 'boom' } } as never)
    await 跑边界({ log, store, llm })
    expect(calls()).toBe(1)

    const 二 = (await 环境()) as unknown as { log: EventLog; store: MemoryLog; llm: LlmClient; calls: () => number }
    await 二.log.append({
      sessionId: 's1', seq: 二.log.nextSeq(), ts: new Date().toISOString(), type: 'verify/verdict',
      verifierId: 'verify-1', claim: '构建通过', verdict: 'verified', artifacts: [], logFile: 'verify-1.jsonl',
    } as never)
    await 跑边界({ log: 二.log, store: 二.store, llm: 二.llm })
    expect(二.calls()).toBe(1)
  })
})

describe('每进程分析上限（analysis_limit）', () => {
  it('★ 达上限后第 N+1 次跳过：零调用 + gate=analysis-limit 留痕（缺省 6）', async () => {
    expect(DEFAULT_MAX_ANALYSES_PER_PROCESS).toBe(6)
    const { log, store, llm, calls } = (await 环境()) as unknown as { log: EventLog; store: MemoryLog; llm: LlmClient; calls: () => number }
    const 边界 = autoExtractBoundary({ store, maxAnalysesPerProcess: 2 })
    const 每轮 = async (i: number): Promise<void> => {
      await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'message/user', content: `记住第${i}条：用 pnpm` } as SessionEvent)
      await 边界.run({ log, llm, sessionId: 's1' })
    }
    await 每轮(1)
    await 每轮(2)
    await 每轮(3)
    await 每轮(4)
    expect(calls(), '上限 2 ⇒ 只有前两次真发调用').toBe(2)
    const gates = 提取事件(log).filter((e) => e.gate !== undefined)
    expect(gates).toHaveLength(2)
    expect(gates[0]?.gate?.reason).toBe('analysis-limit')
    expect(gates[0]?.gate?.detail).toContain('上限 2')
  })

  it('★ 被成本闸跳过的不占额度（没花钱的不算一次分析）', async () => {
    const { log, store, llm, calls } = (await 环境()) as unknown as { log: EventLog; store: MemoryLog; llm: LlmClient; calls: () => number }
    const 边界 = autoExtractBoundary({ store, maxAnalysesPerProcess: 1 })
    // 第 1 轮：无证据 ⇒ 跳过（不该消耗额度）
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'message/user', content: '闲聊' } as SessionEvent)
    await 边界.run({ log, llm, sessionId: 's1' })
    expect(calls()).toBe(0)
    // 第 2 轮：有证据 ⇒ 仍可用掉唯一一次额度
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'message/user', content: '记住：用 pnpm' } as SessionEvent)
    await 边界.run({ log, llm, sessionId: 's1' })
    expect(calls()).toBe(1)
    // 第 3 轮：额度用完
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'message/user', content: '记住：用 pnpm 装' } as SessionEvent)
    await 边界.run({ log, llm, sessionId: 's1' })
    expect(calls()).toBe(1)
    expect(提取事件(log).at(-1)?.gate?.reason).toBe('analysis-limit')
  })
})
