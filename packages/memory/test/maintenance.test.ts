import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  MemoryLog,
  USER_ORIGIN,
  isCurrentFact,
  type MemoryFact,
  type MemorySource,
} from '../src/memory.ts'
import {
  DEFAULT_MAINTENANCE_POLICY,
  applyMemoryMaintenance,
  planMemoryMaintenance,
  topicOf,
} from '../src/maintenance.ts'

/**
 * **记忆维护**（`P0-6`，spec/a4-memory.md 演进）：合并 + 留存 GC。
 *
 * 判据五组：①同命名空间的**机器记忆**折叠到最新一条（人工记忆豁免）；②留存只清「旧 + 低置信」，
 * 两条判据缺一不可；③应用只追加 `memory/invalidate`（正文不删、可回看、取代链完整）；④幂等
 * （应用后重规划为空）；⑤确定性（同输入同计划，与遍历顺序无关）。
 */

const SESSION_ORIGIN = { kind: 'session' as const, sessionId: 's1', seq: 3 }

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function makeLog(): Promise<MemoryLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-maint-'))
  dirs.push(dir)
  return MemoryLog.restore(join(dir, 'memory.jsonl'))
}

async function 记(log: MemoryLog, key: string, content: string, opts: { source?: MemorySource; ts?: string; confidence?: number; origin?: typeof USER_ORIGIN | typeof SESSION_ORIGIN } = {}): Promise<void> {
  await log.remember({
    key,
    content,
    source: opts.source ?? 'auto',
    origin: opts.origin ?? SESSION_ORIGIN,
    ...(opts.confidence !== undefined ? { confidence: opts.confidence } : {}),
    ...(opts.ts !== undefined ? { validFrom: Date.parse(opts.ts) } : {}),
  })
}

const 一天 = 86_400_000
const NOW = Date.parse('2026-11-19T00:00:00.000Z')

describe('topicOf：命名空间是「第一段」', () => {
  it('★ `:` / `/` 前是第一段；大小写与空白不敏感；没有前缀 ⇒ 整个 key', () => {
    expect(topicOf('Deploy:steps')).toBe('deploy')
    expect(topicOf('deploy/rollback')).toBe('deploy')
    expect(topicOf('  deploy  ')).toBe('deploy')
    expect(topicOf('solo-key')).toBe('solo-key')
  })
})

describe('合并：同命名空间的机器记忆折叠到最新一条', () => {
  it('★ 三组不同大小写/前缀的机器条目 ⇒ 合并成 1 组，canonical = 语义时间最新', async () => {
    const log = await makeLog()
    await 记(log, 'Deploy:steps', '旧步骤', { ts: '2026-09-01T00:00:00.000Z' })
    await 记(log, 'deploy:rollback', '回滚办法', { ts: '2026-10-01T00:00:00.000Z' })
    await 记(log, 'deploy:notes', '最新说明', { ts: '2026-11-01T00:00:00.000Z' })

    const plan = planMemoryMaintenance(log.state.facts.values(), { now: NOW })
    expect(plan.merges).toHaveLength(1)
    expect(plan.merges[0]!.canonical).toBe('deploy:notes')
    expect([...plan.merges[0]!.absorb].sort()).toEqual(['Deploy:steps', 'deploy:rollback'])
    expect(plan.humanSkipped).toBe(0)
  })

  it('★ 人工记忆**永不**被自动合并（同一命名空间里人写的混着也不动）', async () => {
    const log = await makeLog()
    await 记(log, 'deploy:steps', '旧步骤')
    await 记(log, 'deploy:notes', '最新说明')
    await log.remember({ key: 'deploy:pref', content: '用户说部署用蓝色', source: 'manual', origin: USER_ORIGIN })

    const plan = planMemoryMaintenance(log.state.facts.values(), { now: NOW })
    expect(plan.merges).toHaveLength(1)
    expect(plan.merges[0]!.absorb).toEqual(['deploy:steps'])
    expect(plan.humanSkipped, '人工条目计入豁免（可见，不静默）').toBe(1)
    // 人工条目不在 absorb / retentions 任何一侧
    expect(plan.merges.flatMap((m) => [m.canonical, ...m.absorb])).not.toContain('deploy:pref')
  })

  it('★ 每组合法：单条命名空间不合并', async () => {
    const log = await makeLog()
    await 记(log, 'deploy:steps', '只有一个')
    await 记(log, 'other:thing', '另一个命名空间')
    expect(planMemoryMaintenance(log.state.facts.values(), { now: NOW }).merges).toEqual([])
  })

  it('确定性：遍历顺序打乱 ⇒ 计划逐字相同', async () => {
    const facts: MemoryFact[] = [
      { key: 'deploy:b', content: 'b', seq: 2, ts: '2026-10-01T00:00:00.000Z', memoryType: 'project', confidence: 0.5, source: 'auto' },
      { key: 'deploy:a', content: 'a', seq: 3, ts: '2026-10-02T00:00:00.000Z', memoryType: 'project', confidence: 0.5, source: 'auto' },
      { key: 'deploy:c', content: 'c', seq: 1, ts: '2026-10-03T00:00:00.000Z', memoryType: 'project', confidence: 0.5, source: 'auto' },
    ]
    const p1 = planMemoryMaintenance(facts, { now: NOW })
    const p2 = planMemoryMaintenance([...facts].reverse(), { now: NOW })
    expect(p1).toEqual(p2)
    expect(p1.merges[0]!.canonical).toBe('deploy:c') // 语义时间最新（10-03）
  })
})

describe('留存 GC：只清「旧 + 低置信」的机器记忆', () => {
  it('★ 旧 + 低置信 ⇒ 回收；新、或高置信 ⇒ 不动（两道判据缺一不可）', async () => {
    const log = await makeLog()
    // **命名空间各自单条**（否则会被「合并」那一侧吸收，测不到留存）
    await 记(log, 'oldlow:x', '旧且低置信', { ts: '2026-01-01T00:00:00.000Z', confidence: 0.3 }) // 约 322 天
    await 记(log, 'oldhigh:y', '旧但高置信', { ts: '2026-01-01T00:00:00.000Z', confidence: 0.9 })
    await 记(log, 'newlow:z', '新且低置信', { ts: '2026-11-15T00:00:00.000Z', confidence: 0.2 })

    const plan = planMemoryMaintenance(log.state.facts.values(), { now: NOW })
    expect(plan.retentions.map((r) => r.key)).toEqual(['oldlow:x'])
    const 条 = plan.retentions[0]!
    expect(条.ageDays).toBeGreaterThan(90)
    expect(条.confidence).toBeLessThanOrEqual(DEFAULT_MAINTENANCE_POLICY.retentionMaxConfidence)
    // 留存分只用于解释：低置信 + 越老越低
    expect(条.score).toBeGreaterThan(0)
    expect(条.score).toBeLessThan(0.3)
  })

  it('★ 人工记忆永不自动回收（即使又旧又低置信）', async () => {
    const log = await makeLog()
    await log.remember({ key: 'pref:editor', content: '用户偏好 vim', source: 'manual', origin: USER_ORIGIN, confidence: 0.1 })
    // manual 记忆的 ts 是「现在」；用极老的时间也绕不过「人工豁免」
    await 记(log, 'pref:editor', '不应被改', { source: 'manual', origin: USER_ORIGIN, ts: '2020-01-01T00:00:00.000Z', confidence: 0.1 })
    const plan = planMemoryMaintenance(log.state.facts.values(), { now: NOW, retentionMinAgeDays: 0 })
    expect(plan.retentions).toEqual([])
  })

  it('策略可覆盖阈值（min-age / max-confidence），改小才收得到', async () => {
    const log = await makeLog()
    await 记(log, 'midconf:x', '中等', { ts: '2026-06-01T00:00:00.000Z', confidence: 0.6 })
    expect(planMemoryMaintenance(log.state.facts.values(), { now: NOW }).retentions).toEqual([])
    expect(planMemoryMaintenance(log.state.facts.values(), { now: NOW, retentionMaxConfidence: 0.7 }).retentions.map((r) => r.key))
      .toEqual(['midconf:x'])
  })
})

describe('应用：只追加失效事件（invalidate-don\'t-delete）', () => {
  it('★ 合并应用：被吸收的封口（reason=consolidated + supersededBy），正文保留可回看，canonical 仍是 current', async () => {
    const log = await makeLog()
    await 记(log, 'deploy:steps', '旧步骤')
    await 记(log, 'deploy:notes', '最新说明')
    const plan = planMemoryMaintenance(log.state.facts.values(), { now: NOW })

    const r = await applyMemoryMaintenance(log, plan)
    expect(r).toEqual({ invalidated: 1, failures: [], changed: true })
    const 旧 = log.state.facts.get('deploy:steps')!
    expect(isCurrentFact(旧), '被合并的已不是 current').toBe(false)
    expect(旧.invalidatedReason).toBe('consolidated')
    expect(旧.supersededBy).toBe('deploy:notes')
    expect(旧.content, '正文不删（审计/回看还在）').toBe('旧步骤')
    expect(isCurrentFact(log.state.facts.get('deploy:notes')!), 'canonical 仍是 current').toBe(true)
    // 默认召回看不到；includeHistory 看得到（且带原因）
    expect(log.recall('旧步骤').map((f) => f.key)).toEqual([])
    const 历史 = log.recall('旧步骤', undefined, true)
    expect(历史.some((f) => f.key === 'deploy:steps' && f.invalidatedReason === 'consolidated')).toBe(true)
  })

  it('★ 留存应用：reason=retention；日志事件只增不改（append-only）', async () => {
    const log = await makeLog()
    await 记(log, 'old:low', '旧且低置信', { ts: '2026-01-01T00:00:00.000Z', confidence: 0.3 })
    const 事件数前 = log.snapshot().length
    const plan = planMemoryMaintenance(log.state.facts.values(), { now: NOW })

    const r = await applyMemoryMaintenance(log, plan)
    expect(r.invalidated).toBe(1)
    const 新增 = log.snapshot().slice(事件数前)
    expect(新增).toHaveLength(1)
    expect(新增[0]!.type).toBe('memory/invalidate')
    expect(新增[0]!.type === 'memory/invalidate' ? 新增[0]!.reason : '').toBe('retention')
    expect(log.state.facts.get('old:low')?.content).toBe('旧且低置信')
  })

  it('★ 幂等：应用后再规划是空计划；再应用 changed=false（不重复写事件）', async () => {
    const log = await makeLog()
    await 记(log, 'deploy:steps', '旧步骤')
    await 记(log, 'deploy:notes', '最新说明')
    await 记(log, 'old:low', '旧且低置信', { ts: '2026-01-01T00:00:00.000Z', confidence: 0.3 })
    const plan = planMemoryMaintenance(log.state.facts.values(), { now: NOW })
    await applyMemoryMaintenance(log, plan)

    const again = planMemoryMaintenance(log.state.facts.values(), { now: NOW })
    expect(again.merges).toEqual([])
    expect(again.retentions).toEqual([])
    const 再应用 = await applyMemoryMaintenance(log, again)
    expect(再应用).toEqual({ invalidated: 0, failures: [], changed: false })
  })

  it('★ 重放同态：restore 后投影与内存态逐字一致（事件是真相）', async () => {
    const log = await makeLog()
    await 记(log, 'deploy:steps', '旧步骤')
    await 记(log, 'deploy:notes', '最新说明')
    await applyMemoryMaintenance(log, planMemoryMaintenance(log.state.facts.values(), { now: NOW }))

    const restored = await MemoryLog.restore(log.file)
    expect([...restored.state.facts.entries()]).toEqual([...log.state.facts.entries()])
    expect(restored.snapshot()).toEqual(log.snapshot())
  })

  it('失败逐条收集、不放弃整批；且不会留下「指向虚空」的取代链', async () => {
    const log = await makeLog()
    await 记(log, 'deploy:a', 'a')
    await 记(log, 'deploy:b', 'b')
    const plan = planMemoryMaintenance(log.state.facts.values(), { now: NOW })
    // 先手工把 canonical 封口 ⇒ 应用时取代目标不是 current 但仍"存在"：forget 的完整性门只要求存在，
    // 这里验证的是「其中一条失败不影响另一条被处理」：造一条已失效的 absorb 让 forget 拒
    const r1 = await log.forget({ key: plan.merges[0]!.absorb[0]!, reason: 'forgotten' })
    void r1
    const r = await applyMemoryMaintenance(log, plan)
    expect(r.failures.length).toBeGreaterThanOrEqual(1)
    expect(r.invalidated + r.failures.length).toBe(plan.merges[0]!.absorb.length)
  })
})
