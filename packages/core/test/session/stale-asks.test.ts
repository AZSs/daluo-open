import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { askExpiresAtMs, closeStaleAsks, liveAsks } from '../../src/session/stale-asks.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { Context } from '@daluo/cordis'

/**
 * 遗留询问的闭合（`P1-59`，`spec/ask-channel.md` 演进节）。
 *
 * 探针取证的现场（本文件第 1 条判据就是它的固化）：进程死后 `ask/answered` 从未写下，
 * `fold` 里那条待应答项**永久**留着 ⇒ 侧栏永远「在等你拍板」。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-stale-ask-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function seedLog(dir: string): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' })
  return log
}

/** 落一条「问了、但发起它的进程接着就死了」的询问（`expiresAt` 相对现在）。 */
async function 落询问(log: EventLog, id: string, expiresAt: string): Promise<void> {
  await log.append({
    sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'ask/requested',
    id, kind: 'permission', question: `问题 ${id}`, toolName: 'bash', expiresAt,
  })
}

const 已过期 = (): string => new Date(Date.now() - 60_000).toISOString()
const 还没到 = (): string => new Date(Date.now() + 60 * 60_000).toISOString()

describe('askExpiresAtMs（到期时刻的三种状态）', () => {
  it('★ 有值 ⇒ 毫秒；缺失 / 坏值 ⇒ undefined（未知，两侧都不动它）', () => {
    expect(askExpiresAtMs({ expiresAt: '2026-09-15T00:05:00.000Z' })).toBe(Date.parse('2026-09-15T00:05:00.000Z'))
    expect(askExpiresAtMs({})).toBeUndefined()
    expect(askExpiresAtMs({ expiresAt: '不是时间' })).toBeUndefined()
  })
})

describe('liveAsks（读侧：过期的不算「在等」）', () => {
  it('★ 过期项被滤掉、未到期的留着；缺 expiresAt 的照旧算在等（旧日志不替他发明截止）', () => {
    const now = Date.now()
    const 表 = [
      { id: 'old', expiresAt: 已过期() },
      { id: 'live', expiresAt: 还没到() },
      { id: 'legacy' },
      { id: 'broken', expiresAt: 'xx' },
    ]
    expect(liveAsks(表, now).map((a) => a.id)).toEqual(['live', 'legacy', 'broken'])
    // 原地不动（纯函数）
    expect(表.map((a) => a.id)).toEqual(['old', 'live', 'legacy', 'broken'])
  })

  it('★ 恰好到点算过期（`now ≥ expiresAt`）——边界不留给实现口味', () => {
    const 点 = '2026-09-15T00:05:00.000Z'
    const ms = Date.parse(点)
    expect(liveAsks([{ expiresAt: 点 }], ms), '到点那一刻就不算了').toEqual([])
    expect(liveAsks([{ expiresAt: 点 }], ms - 1), '到点前一毫秒还算').toHaveLength(1)
  })
})

describe('closeStaleAsks（写侧：把过期项按 deny + abandoned 收尾）', () => {
  it('★ 只闭合已过期的；写进去的是 `reason: abandoned` + `allow: false`（不是 timeout）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    await 落询问(log, 'dead', 已过期())
    await 落询问(log, 'alive', 还没到())

    const r = await closeStaleAsks(log)
    expect(r.closedIds, '只动过期的那条').toEqual(['dead'])
    expect(log.state.asks.pending.map((a) => a.id), '未到期的不许替它判死').toEqual(['alive'])

    const 答 = log.snapshot().find((e) => e.type === 'ask/answered')
    expect(答).toMatchObject({ id: 'dead', reason: 'abandoned', allow: false, answer: '' })
  })

  it('★ 幂等：没有过期项 ⇒ 一个事件都不写（数事件条数，不是看返回值）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    await 落询问(log, 'alive', 还没到())
    const 前 = log.snapshot().length

    const r = await closeStaleAsks(log)
    expect(r.closedIds).toEqual([])
    expect(log.snapshot().length, '幂等：不 append 任何东西').toBe(前)

    // 再调一次（第一条判据刚闭合过的那份日志也一样）
    const dir2 = await tempDir()
    const log2 = await seedLog(dir2)
    await 落询问(log2, 'dead', 已过期())
    await closeStaleAsks(log2)
    const 中 = log2.snapshot().length
    expect((await closeStaleAsks(log2)).closedIds).toEqual([])
    expect(log2.snapshot().length).toBe(中)
  })

  it('★ 缺 expiresAt 的旧事件不动（改动前逐字等价）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'ask/requested', id: 'legacy', kind: 'permission', question: '老事件没有截止时间' })
    const 前 = log.snapshot().length
    expect((await closeStaleAsks(log)).closedIds).toEqual([])
    expect(log.snapshot().length).toBe(前)
    expect(log.state.asks.pending.map((a) => a.id), '仍然待答（无从判断它是否过期）').toEqual(['legacy'])
  })
})

describe('run 集成（真路径：开新 run 时闭合上一回合遗留的询问）', () => {
  // 闭合力挂在 `recovery.ts` 的 `closeInterruptedTurn` 里（runner 开头调它）——所以这条判据走的是
  // 「真跑一次 run」而不是直接调 `closeStaleAsks`：接在 recovery 里就是为了让所有入口共用一处，
  // 判据必须覆盖那根线（变异：让 recovery 不调它 ⇒ 只有这条红）。
  it('★ 日志里留着已过期的询问 ⇒ 跑一次 run 之后它被收尾，未到期的不动', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const 造 = await EventLog.restore(logFile)
    await 造.append({ sessionId: 's1', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' })
    await 落询问(造, 'dead', 已过期())
    await 落询问(造, 'alive', 还没到())

    // 一轮就结束的 LLM（不调工具）——要验的是 runInner 开头的闭合，不是 loop
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const decision = new Context()
    await new AgentRunner().run({ prompt: '继续', sessionId: 's1', logFile, llm, decision, tools: [] })
    await decision.fiber.dispose()

    const 后 = await EventLog.restore(logFile)
    expect(后.state.asks.pending.map((a) => a.id), '过期的被收尾，未到期的还在').toEqual(['alive'])
    expect(后.snapshot().find((e) => e.type === 'ask/answered')).toMatchObject({ id: 'dead', reason: 'abandoned' })
  })
})
