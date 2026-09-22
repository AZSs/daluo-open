import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { MemoryLog, MemoryEvent, USER_ORIGIN } from '../../src/memory/memory.ts'

/**
 * 溯源即准入（spec/a4-memory.md 演进，G4-19 / H#7）。
 *
 * 缺陷对象：本仓 memory 早有 `source`（`manual|auto|dream|consolidation`）与 `confidence`，
 * 但 **`source` 说的是「谁写的」，不是「依据什么」**——长期记忆里混入幻觉/过期信息时无从判可信度，
 * 而且**没有任何闸**拦「无源写入」。参考实现 vega 的纪律是「无溯源的字段不上画像」
 * （`Mention(doc_id, segment_id, char_start, char_end, text)` 是冻结的一等公民，H#7、H§2.4#1）。
 *
 * daluo 的天然溯源形态：**会话 id + seq**（那条记忆是从这条会话事件的哪一步得出的）。
 * 用户当面要求的写入是另一种合法来源（`{kind:'user'}`——最强的那种来源）。
 */

const dirs: string[] = []
async function tempLog(): Promise<MemoryLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-prov-'))
  dirs.push(dir)
  return MemoryLog.restore(join(dir, 'memory.jsonl'))
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 会话来源 = (seq: number, sessionId = 's1') => ({ kind: 'session' as const, sessionId, seq })

describe('准入闸（fail-closed）', () => {
  it('★ 机器产生的记忆（auto/dream/consolidation）**必须**指向会话证据；缺 ⇒ 拒并回灌原因', async () => {
    const log = await tempLog()
    await expect(log.remember({ key: 'k', content: 'c', source: 'auto', origin: { kind: 'user' } }))
      .rejects.toThrow(/会话/)
    expect(log.snapshot(), '被拒 ⇒ 一条事件都不该落').toHaveLength(0)
  })

  it('★ 完全没有来源（JS 调用方/插件绕过类型）⇒ 拒并说清缺什么', async () => {
    const log = await tempLog()
    await expect(log.remember({ key: 'k', content: 'c' } as never)).rejects.toThrow(/来源/)
    expect(log.snapshot()).toHaveLength(0)
  })

  it('★ 来源形状不合法（空 sessionId / seq 非正整数）⇒ 拒（别让「假溯源」过关）', async () => {
    const log = await tempLog()
    await expect(log.remember({ key: 'k', content: 'c', source: 'auto', origin: { kind: 'session', sessionId: '', seq: 3 } }))
      .rejects.toThrow(/来源/)
    await expect(log.remember({ key: 'k', content: 'c', source: 'auto', origin: { kind: 'session', sessionId: 's1', seq: 0 } }))
      .rejects.toThrow(/来源/)
    expect(log.snapshot()).toHaveLength(0)
  })

  it('会话来源（含用户显式写入）⇒ 写入成功，且来源**逐字**进事件（可审计）', async () => {
    const log = await tempLog()
    await log.remember({ key: 'test-cmd', content: 'npm test', source: 'auto', origin: 会话来源(7) })
    await log.remember({ key: '偏好', content: '中文回答', origin: USER_ORIGIN })
    const events = log.snapshot()
    expect(events[0]?.type === 'memory/write' ? events[0].origin : undefined).toEqual({ kind: 'session', sessionId: 's1', seq: 7 })
    expect(events[1]?.type === 'memory/write' ? events[1].origin : undefined).toEqual({ kind: 'user' })
    expect(log.state.facts.get('test-cmd')?.origin).toEqual({ kind: 'session', sessionId: 's1', seq: 7 })
  })
})

describe('同 key 冲突：按来源新旧/置信度裁决', () => {
  it('★ 不同来源再写 ⇒ 取**新**（内容更新），并把**另一来源**记下来（不许静默覆盖）', async () => {
    const log = await tempLog()
    await log.remember({ key: 'test-cmd', content: 'npm test', source: 'auto', origin: 会话来源(3) })
    await log.remember({ key: 'test-cmd', content: 'pnpm test', source: 'auto', origin: 会话来源(9, 's2') })
    const fact = log.state.facts.get('test-cmd')!
    expect(fact.content).toBe('pnpm test')
    expect(fact.origin).toEqual({ kind: 'session', sessionId: 's2', seq: 9 })
    expect(fact.conflictingOrigins, '另一来源要留痕').toEqual(['会话 s1#3'])
  })

  it('同一来源再写 ⇒ 是「同一证据的更新」，不算冲突', async () => {
    const log = await tempLog()
    await log.remember({ key: 'k', content: '一', source: 'auto', origin: 会话来源(3) })
    await log.remember({ key: 'k', content: '二', source: 'auto', origin: 会话来源(3) })
    expect(log.state.facts.get('k')?.conflictingOrigins).toBeUndefined()
  })

  it('★ 回填的老证据不许覆盖更晚的既有事实（取新），冲突照记', async () => {
    const log = await tempLog()
    await log.remember({ key: 'k', content: '新的事实', source: 'auto', origin: 会话来源(9), validFrom: 2_000 })
    await log.remember({ key: 'k', content: '回填的老事实', source: 'auto', origin: 会话来源(3, 's0'), validFrom: 1_000 })
    const fact = log.state.facts.get('k')!
    expect(fact.content, 'validFrom 更晚的那条胜出').toBe('新的事实')
    expect(fact.conflictingOrigins).toEqual(['会话 s0#3'])
  })

  it('★ 同一时刻（validFrom 相同）⇒ 取**高置信**', async () => {
    const log = await tempLog()
    await log.remember({ key: 'k', content: '低置信', source: 'auto', origin: 会话来源(1), confidence: 0.2, validFrom: 1_000 })
    await log.remember({ key: 'k', content: '高置信', source: 'auto', origin: 会话来源(2, 's2'), confidence: 0.9, validFrom: 1_000 })
    expect(log.state.facts.get('k')?.content).toBe('高置信')
  })
})

describe('零迁移与审计', () => {
  it('★ 旧日志（无 origin 的 memory/write）仍能 fold：来源为 undefined，不伪造', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-old-'))
    dirs.push(dir)
    const file = join(dir, 'memory.jsonl')
    const 旧事件 = { seq: 1, ts: '2026-09-01T00:00:00.000Z', type: 'memory/write', key: 'k', content: '老记忆' }
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, JSON.stringify(旧事件) + '\n')
    const log = await MemoryLog.restore(file)
    const fact = log.state.facts.get('k')!
    expect(fact.content).toBe('老记忆')
    expect(fact.origin, '缺字段 ⇒ undefined（不编一个来源出来）').toBeUndefined()
    // 旧条目仍可被新写入覆盖（零迁移：准入闸只管**新写**）
    await log.remember({ key: 'k', content: '新记忆', source: 'auto', origin: 会话来源(2) })
    expect(log.state.facts.get('k')?.content).toBe('新记忆')
    expect(log.state.facts.get('k')?.conflictingOrigins, '旧条目没有来源 ⇒ 谈不上冲突').toBeUndefined()
  })

  it('事件 union 收下带来源的写入（schema 单一来源）', () => {
    const parse = (e: unknown): boolean => MemoryEvent.safeParse(e).success
    const base = { seq: 1, ts: '2026-09-21T00:00:00.000Z', type: 'memory/write', key: 'k', content: 'c' }
    expect(parse({ ...base, origin: { kind: 'session', sessionId: 's1', seq: 3 } })).toBe(true)
    expect(parse({ ...base, origin: { kind: 'user' } })).toBe(true)
    expect(parse({ ...base, origin: { kind: 'session', sessionId: '', seq: 3 } }), '空 sessionId 是脏形状').toBe(false)
    expect(parse({ ...base, origin: { kind: 'session', sessionId: 's1', seq: 0 } }), 'seq 必须正整数').toBe(false)
    expect(parse({ ...base }), '缺 origin 仍可 parse（老事件零迁移）').toBe(true)
  })
})

describe('冲突要被看见（召回侧）', () => {
  it('★ 召回当前条目时提示「另有来源」——不许把赢家当唯一事实', async () => {
    const log = await tempLog()
    await log.remember({ key: 'test-cmd', content: 'npm test', source: 'auto', origin: 会话来源(3) })
    await log.remember({ key: 'test-cmd', content: 'pnpm test', source: 'auto', origin: 会话来源(9, 's2') })
    const { recallTool } = await import('../../src/agent/tools/memory.ts')
    const tool = recallTool({ projects: log })
    const out = await tool.run({ query: 'test' })
    const text = String(out.kind === 'success' ? out.output : '')
    expect(text).toContain('pnpm test')
    expect(text).toContain('另有来源：会话 s1#3')
  })

  it('同一来源重复写 ⇒ 召回里不该出现冲突提示（同一证据的更新不是冲突）', async () => {
    const log = await tempLog()
    await log.remember({ key: 'k', content: '一', source: 'auto', origin: 会话来源(3) })
    await log.remember({ key: 'k', content: '二', source: 'auto', origin: 会话来源(3) })
    const { recallTool } = await import('../../src/agent/tools/memory.ts')
    const out = await recallTool({ projects: log }).run({ query: 'k' })
    expect(String(out.kind === 'success' ? out.output : '')).not.toContain('另有来源')
  })
})

describe('无会话入口的来源是 external（自审修正：不再冒充「用户当面要求」）', () => {
  it('★ schema 收 `{kind:"external"}`、拒脏形状；人话可区分三种来源', async () => {
    const { MemoryEvent, describeOrigin, USER_ORIGIN, EXTERNAL_ORIGIN } = await import('../../src/memory/memory.ts')
    const base = { seq: 1, ts: '2026-09-22T00:00:00.000Z', type: 'memory/write', key: 'k', content: 'c' }
    expect(MemoryEvent.safeParse({ ...base, origin: { kind: 'external' } }).success).toBe(true)
    // zod 对未知键是**剥掉**而不是拒（`external` 带上会话坐标不会报错，但也不会被保留）
    const 解析后 = MemoryEvent.safeParse({ ...base, origin: { kind: 'external', sessionId: 's1' } })
    expect(解析后.success).toBe(true)
    expect(describeOrigin(EXTERNAL_ORIGIN)).toContain('外部客户端')
    expect(describeOrigin(USER_ORIGIN)).toBe('用户当面要求')
    expect(describeOrigin(EXTERNAL_ORIGIN), '两种来源的人话必须可分').not.toBe(describeOrigin(USER_ORIGIN))
  })

  it('★ external 与 user 是**不同**来源：写同一个 key 会记成冲突（事后可分）', async () => {
    const log = await tempLog()
    await log.remember({ key: 'k', content: '用户说的', origin: USER_ORIGIN })
    await log.remember({ key: 'k', content: '远端客户端说的', origin: { kind: 'external' } })
    const fact = log.state.facts.get('k')!
    expect(fact.origin).toEqual({ kind: 'external' })
    expect(fact.conflictingOrigins, '另一来源留痕').toEqual(['用户当面要求'])
  })

  it('external 的多余坐标会被**剥掉**（zod 未知键语义；不会报错也不要留脏字段）', async () => {
    const { MemoryEvent } = await import('../../src/memory/memory.ts')
    const 解析后 = MemoryEvent.safeParse({
      seq: 1, ts: '2026-09-22T00:00:00.000Z', type: 'memory/write', key: 'k', content: 'c',
      origin: { kind: 'external', sessionId: 's1' },
    })
    expect(解析后.success).toBe(true)
    if (!解析后.success) return
    const origin = (解析后.data as { origin?: unknown }).origin
    expect(origin).toEqual({ kind: 'external' })
  })
})

describe('复活留痕（自审轻项：原先「失效后再写入」会静默丢掉失效史）', () => {
  it('★ 失效后又被普通写入覆盖 ⇒ 投影里留下「曾失效」的痕迹（含失效时刻/原因/新写入 seq）', async () => {
    const log = await tempLog()
    await log.remember({ key: 'k', content: '旧结论', origin: USER_ORIGIN })
    await log.forget({ key: 'k', reason: 'forgotten' })
    expect(log.state.facts.get('k')?.invalidatedAt, '确认已失效').toBeDefined()
    await log.remember({ key: 'k', content: '新结论（复活）', origin: USER_ORIGIN })
    const fact = log.state.facts.get('k')!
    expect(fact.content).toBe('新结论（复活）')
    expect(fact.invalidatedAt, '复活后当前态是有效的').toBeUndefined()
    expect(fact.revivedFrom, '但失效史要看得见').toMatchObject({ invalidatedReason: 'forgotten', writeSeq: expect.any(Number) })
    expect(fact.revivedFrom?.invalidatedAt).toBeGreaterThan(0)
  })

  it('从未失效过的条目 ⇒ 没有复活留痕（别给正常写入挂假历史）', async () => {
    const log = await tempLog()
    await log.remember({ key: 'k', content: '一', origin: USER_ORIGIN })
    await log.remember({ key: 'k', content: '二', origin: USER_ORIGIN })
    expect(log.state.facts.get('k')?.revivedFrom).toBeUndefined()
  })
})
