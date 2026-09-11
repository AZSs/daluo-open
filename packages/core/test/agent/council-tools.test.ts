import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { makeAnnotator } from '../../src/agent/runner.ts'
import { TeamService } from '../../src/agent/team/service.ts'
import { createCouncilTool, DEFAULT_COUNCIL_SEATS } from '../../src/agent/council/tools.ts'
import type { SeatContribution } from '../../src/agent/council/plan.ts'
import { setPeersDir } from '../../src/agent/team/peer.ts'

/**
 * 议会编排（spec/council.md 决策 1）：**长在 team 之上**——席位就是成员，
 * 复用 `spawn_teammate`，不引入新原语。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  setPeersDir(undefined)
})

async function setup(seatOutputs: Record<string, SeatContribution | string>) {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-council-'))
  dirs.push(dir)
  setPeersDir(join(dir, 'peers'))
  const log = await EventLog.create(join(dir, 'lead.jsonl'))
  await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })

  const spawned: string[] = []
  const service = new TeamService(log, {
    appendEvent: makeAnnotator(log),
    // 席位产出由测试预置：成员名（authority）→ 产出
    spawnPeer: async (name: string) => {
      spawned.push(name)
      const out = seatOutputs[name]
      if (out === undefined) return '{}'
      return typeof out === 'string' ? out : JSON.stringify(out)
    },
  })
  const tool = createCouncilTool({ service, caller: 'lead' })
  return { log, service, tool, spawned, dir }
}

const seat = (authority: string, over: Partial<SeatContribution> = {}): SeatContribution => ({
  authority,
  summary: `${authority} 的意见`,
  additions: [],
  risks: [],
  challenges: [],
  alternatives: [],
  ...over,
})

describe('convene_council：编排', () => {
  it('为每个席位 spawn 一个成员（复用 team，不新建原语）', async () => {
    const { tool, spawned } = await setup({
      exp: seat('exp'),
      con: seat('con'),
    })
    await tool.run({
      objective: '给 agent 加缓存',
      seats: [{ authority: 'exp', charter: '扩张' }, { authority: 'con', charter: '约束' }],
    })
    expect(spawned).toEqual(['exp', 'con'])
  })

  it('席位产出被聚合：返回裁决（mergedItems / decisions / conflicts）', async () => {
    const { tool } = await setup({
      exp: seat('exp', { additions: [{ id: 'it-2', title: '缓存层', detail: '用 LRU' }] }),
      con: seat('con', { risks: [{ claim: '内存涨', severity: 'high', mitigation: '限大小' }] }),
    })
    const r = await tool.run({
      objective: '加缓存',
      seats: [{ authority: 'exp', charter: 'x' }, { authority: 'con', charter: 'y' }],
    })
    expect(r.kind).toBe('success')
    const out = String(r.kind === 'success' ? r.output : '')
    expect(out).toContain('缓存层') // 聚合后的条目
    expect(out).toContain('内存涨') // 风险留痕
  })

  it('**无冲突 → 不扇 r2**（哪怕 maxRounds=2）', async () => {
    const { tool, spawned } = await setup({
      exp: seat('exp'),
      con: seat('con'),
    })
    await tool.run({
      objective: 'o',
      seats: [{ authority: 'exp', charter: 'x' }, { authority: 'con', charter: 'y' }],
      maxRounds: 2,
    })
    expect(spawned).toHaveLength(2) // 只有 r1 的两次
  })

  it('**有冲突 + maxRounds=2 → 扇 r2**（席位被唤醒复议）', async () => {
    const { tool, spawned } = await setup({
      exp: seat('exp', { additions: [{ id: 'it-2', title: 'T', detail: '方案甲' }] }),
      con: seat('con', { additions: [{ id: 'it-2', title: 'T', detail: '方案乙' }] }),
    })
    await tool.run({
      objective: 'o',
      seats: [{ authority: 'exp', charter: 'x' }, { authority: 'con', charter: 'y' }],
      maxRounds: 2,
    })
    // r1 两个席位 + r2 两个席位（复议）= 4 次 spawn
    expect(spawned.length).toBeGreaterThan(2)
  })

  it('法定人数不足 → error 结果（不静默降级）', async () => {
    const { tool } = await setup({
      exp: seat('exp'),
      bad: '这不是 JSON', // 解析失败
      bad2: '也不是',
    })
    const r = await tool.run({
      objective: 'o',
      seats: [
        { authority: 'exp', charter: 'x' },
        { authority: 'bad', charter: 'y' },
        { authority: 'bad2', charter: 'z' },
      ],
    })
    // 1/3 有效 < 2/3 → 拒
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/法定人数|quorum|席位/i)
  })

  it('解析失败的席位**单席重试一次**，仍失败才计入失败', async () => {
    let attempts = 0
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-retry-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => {
        if (name !== 'flaky') return JSON.stringify(seat(name))
        attempts += 1
        return attempts === 1 ? 'JSON 坏了' : JSON.stringify(seat('flaky')) // 第二次成功
      },
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const r = await tool.run({ objective: 'o', seats: [{ authority: 'flaky', charter: 'x' }] })
    expect(r.kind).toBe('success') // 重试后成功
    expect(attempts).toBeGreaterThanOrEqual(2) // 确实重试了
  })

  it('blocking 未化解 → 输出否决警告（拒绝产出可执行计划）', async () => {
    const { tool } = await setup({
      exp: seat('exp'),
      con: seat('con', { challenges: [{ text: '数据一致性没解决', severity: 'blocking' }] }),
    })
    const r = await tool.run({
      objective: 'o',
      seats: [{ authority: 'exp', charter: 'x' }, { authority: 'con', charter: 'y' }],
    })
    const out = String(r.kind === 'success' ? r.output : '')
    expect(out).toMatch(/否决|blocking/i)
    expect(out).toContain('数据一致性没解决')
  })
})

describe('DEFAULT_COUNCIL_SEATS（三柱，spec 决策 3）', () => {
  it('含扩张 / 约束 / 平衡三柱', () => {
    const pillars = DEFAULT_COUNCIL_SEATS.map((s) => s.pillar)
    expect(pillars).toContain('expansion')
    expect(pillars).toContain('constraint')
    expect(pillars).toContain('balance')
  })

  it('**扩张与约束分属独立席位**（禁同席「又给又砍」）', () => {
    const expansion = DEFAULT_COUNCIL_SEATS.filter((s) => s.pillar === 'expansion')
    const constraint = DEFAULT_COUNCIL_SEATS.filter((s) => s.pillar === 'constraint')
    // 没有席位同时属于两柱
    const overlap = expansion.filter((e) => constraint.some((c) => c.authority === e.authority))
    expect(overlap).toEqual([])
  })

  it('平衡柱唯一（合成是一个算子，不是投票）', () => {
    expect(DEFAULT_COUNCIL_SEATS.filter((s) => s.pillar === 'balance')).toHaveLength(1)
  })
})

describe('席位并行扇出（5 席议会不该是 5 倍墙钟时间）', () => {
  it('r1 各席位并发执行，总耗时 ≈ 单席耗时（而非 N 倍）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-par-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => {
        await new Promise((r) => setTimeout(r, 60)) // 模拟每个席位耗时
        return JSON.stringify(seat(name))
      },
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const seats = [1, 2, 3, 4, 5].map((i) => ({ authority: `s${i}`, charter: 'c', pillar: 'expansion' as const }))
    // **不用时长断言**（绝对/相对时长在负载高时都会飘——试过两版都失败过）。
    // 改测**结构**：记录每个席位的执行区间，断言「区间重叠」= 真并行。
    const events: string[] = []
    const parallelService = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => {
        events.push(`${name}:enter`)
        await new Promise((r) => setTimeout(r, 30))
        events.push(`${name}:exit`)
        return JSON.stringify(seat(name))
      },
    })
    const parallelTool = createCouncilTool({ service: parallelService, caller: 'lead' })
    await parallelTool.run({ objective: 'o', seats })

    // 并行 ⟺ 存在两个席位的 enter 都早于某个 exit（执行区间重叠）
    const firstExit = events.findIndex((e) => e.endsWith(':exit'))
    const entersBeforeFirstExit = events.slice(0, firstExit).filter((e) => e.endsWith(':enter')).length
    expect(entersBeforeFirstExit).toBeGreaterThan(1) // 至少两个席位同时在做
  })
})

describe('authority 以席位居（不信模型自报身份）', () => {
  it('模型在产出里写别的 authority → 以席位居为准（防冒充）', async () => {
    const { tool } = await setup({
      // 该席位在产出里自称 'guardian'——企图冒充约束席
      imposter: JSON.stringify({
        authority: 'guardian', // 自称约束席
        summary: '我同意这个方案',
        additions: [{ id: 'it-9', title: '冒充者提的条目', detail: 'D' }], // 有产出才会出现在裁决里
        risks: [],
        challenges: [],
        alternatives: [],
      }),
      con: seat('con'),
    })
    const r = await tool.run({
      objective: 'o',
      seats: [{ authority: 'imposter', charter: 'x' }, { authority: 'con', charter: 'y' }],
    })
    const out = String(r.kind === 'success' ? r.output : '')
    // 决策来源应显示席位名 imposter，不是它自称的 guardian
    expect(out).toContain('(imposter)')
    expect(out).not.toContain('(guardian)')
  })
})

describe('召集授权（议会审计：caller 曾是死代码）', () => {
  it('非 Lead 调用 → error（议会是 Lead 的特权编排）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-auth-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, { appendEvent: makeAnnotator(log), spawnPeer: async (n) => JSON.stringify(seat(n)) })
    // caller 是普通成员，不是 Lead
    const tool = createCouncilTool({ service, caller: 'somebody' })
    const r = await tool.run({ objective: 'o', seats: [{ authority: 'a', charter: 'c', pillar: 'expansion' }] })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/Lead|授权/i)
  })

  it('Lead 调用 → 正常（不误伤）', async () => {
    const { tool } = await setup({ exp: seat('exp') })
    const r = await tool.run({ objective: 'o', seats: [{ authority: 'exp', charter: 'c', pillar: 'expansion' }] })
    expect(r.kind).toBe('success')
  })
})

describe('席位异常隔离（议会审计：单席异常曾让整场丢裁决）', () => {
  it('某席位抛错 → 其他席位产出**不丢**，按失败留痕 + 计入法定人数', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-iso-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => {
        if (name === 'boom') throw new Error('席位炸了')
        return JSON.stringify(seat(name, { additions: [{ id: `it-${name}`, title: 'T', detail: 'D' }] }))
      },
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const r = await tool.run({
      objective: 'o',
      seats: [
        { authority: 'ok1', charter: 'c', pillar: 'expansion' },
        { authority: 'boom', charter: 'c', pillar: 'constraint' }, // 抛错
        { authority: 'ok2', charter: 'c', pillar: 'balance' },
      ],
    })
    // 2/3 有效 ≥ ⌈2/3⌉ → 成会；且其余席位产出必须保留
    expect(r.kind).toBe('success')
    const out = String(r.kind === 'success' ? r.output : '')
    expect(out).toContain('it-ok1') // ok1 的产出在
    expect(out).toContain('it-ok2') // ok2 的产出在
    expect(out).toContain('boom') // 失败席位留痕
  })

  it('全席位抛错 → 法定人数不足 → error（不是静默空裁决）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-iso2-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async () => { throw new Error('全炸') },
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const r = await tool.run({ objective: 'o', seats: [{ authority: 'a', charter: 'c', pillar: 'expansion' }] })
    expect(r.kind).toBe('error')
  })
})
