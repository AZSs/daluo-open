import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { makeAnnotator } from '../../src/agent/runner.ts'
import { TeamService } from '../../src/agent/team/service.ts'
import { createCouncilCompileTool, createCouncilReconveneTool, createCouncilTool, DEFAULT_COUNCIL_SEATS } from '../../src/agent/council/tools.ts'
import type { SeatContribution } from '../../src/agent/council/plan.ts'
import type { CouncilVerdict } from '../../src/agent/council/tools.ts'
import { peerLogFile, setPeersDir } from '../../src/agent/team/peer.ts'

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

async function setup(
  seatOutputs: Record<string, SeatContribution | string>,
  opts: { hang?: (authority: string) => boolean } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-council-'))
  dirs.push(dir)
  setPeersDir(join(dir, 'peers'))
  const log = await EventLog.create(join(dir, 'lead.jsonl'))
  await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })

  const spawned: string[] = []
  const service = new TeamService(log, {
    appendEvent: makeAnnotator(log),
    // 席位产出由测试预置：成员名（authority）→ 产出
    spawnPeer: (name: string, _p: string, _c: 'fresh' | 'fork', _m?: string, signal?: AbortSignal) => {
      spawned.push(name)
      // 成员名带会场序号（exp#1）——按 authority 查预置产出
      const base = name.replace(/#\d+$/, '')
      if (opts.hang?.(base) === true) {
        // 挂住不返回（模拟跑飞的席位）；**响应中断**（否则止损叫不停）
        return new Promise<string>((_resolve, reject) => {
          const fail = (): void => reject(new Error('aborted'))
          if (signal?.aborted) fail()
          else signal?.addEventListener('abort', fail)
        })
      }
      const out = seatOutputs[base]
      if (out === undefined) return Promise.resolve('{}')
      return Promise.resolve(typeof out === 'string' ? out : JSON.stringify(out))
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
    // 成员名带会场序号（同会话可重复召集）；按 authority 比较内容
    expect(spawned.map((n) => n.replace(/#\d+$/, '')).sort()).toEqual(['con', 'exp'])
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
    const out = String(r.kind === 'success' ? (r.output as { rendered: string }).rendered : '')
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
        const authority = name.replace(/#\d+$/, '')
        if (authority !== 'flaky') return JSON.stringify(seat(authority))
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
    const out = String(r.kind === 'success' ? (r.output as { rendered: string }).rendered : '')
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
  it('r1 各席位并发执行（执行区间重叠）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-par-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const seats = [1, 2, 3, 4, 5].map((i) => ({ authority: `s${i}`, charter: 'c', pillar: 'expansion' as const }))
    // **不用时长断言**（绝对/相对时长在负载高时都会飘）。也不靠「30ms 窗口内各席位能否进场」
    // ——席位的 spawn 临界区是异步的（串行段 + append），满量负载下第一个席位的窗口可能
    // 早于其余席位进场而误判串行。改用**确定性屏障**：N 席都进入执行体才放行；
    // 若扇出真被串行化，屏障永不满足 → 超时 fail 并明说「疑似串行化」。
    const events: string[] = []
    let entered = 0
    let release!: () => void
    const allEntered = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('席位未并发进入执行体（疑似扇出被串行化）')), 5000)
      release = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    const parallelService = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => {
        const idx = entered
        entered += 1
        events.push(`${name}:enter`)
        if (idx < seats.length) {
          if (entered === seats.length) release()
          await allEntered // 只有 N 席同时在跑时才可能放行
        }
        events.push(`${name}:exit`)
        return JSON.stringify(seat(name))
      },
    })
    const parallelTool = createCouncilTool({ service: parallelService, caller: 'lead' })
    await parallelTool.run({ objective: 'o', seats })

    // 并行 ⟺ 所有席位的 enter 都早于第一个 exit（执行区间重叠）
    const firstExit = events.findIndex((e) => e.endsWith(':exit'))
    const entersBeforeFirstExit = events.slice(0, firstExit).filter((e) => e.endsWith(':enter')).length
    expect(entersBeforeFirstExit).toBe(seats.length)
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
    const out = String(r.kind === 'success' ? (r.output as { rendered: string }).rendered : '')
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
    const out = String(r.kind === 'success' ? (r.output as { rendered: string }).rendered : '')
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

describe('同会话重复召集（议会审计：席位名永久占用致第二次必失败）', () => {
  it('同一 service 连续召集两次 → 都成功（不撞名）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-again-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => JSON.stringify(seat(name.replace(/#\d+$/, ''))),
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const seats = [{ authority: 'exp', charter: 'c', pillar: 'expansion' as const }]

    const r1 = await tool.run({ objective: '第一次', seats })
    expect(r1.kind).toBe('success')
    // 第二次：spec 教的化解路径是「修订草案后重新召集」——不能因席位名被占而失败
    const r2 = await tool.run({ objective: '第二次', seats })
    expect(r2.kind).toBe('success')
  })

  it('**席位常设**：第二次召集唤醒复用（不新建成员）', async () => {
    // 注意：spawnPeer 桩分不清「新建」与「唤醒」（wakeMember 内部也走 spawnPeer），
    // 故用**日志里的 team/member 事件数**判断——席位常设 ⟹ 只有一对 provisioning/active。
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-seq-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async () => JSON.stringify(seat('exp')),
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const seats = [{ authority: 'exp', charter: 'c', pillar: 'expansion' as const }]
    await tool.run({ objective: 'a', seats })
    const afterFirst = log.state.team.members.length
    await tool.run({ objective: 'b', seats })
    // 成员记录未增加（第二次是 wake，不是新建）
    expect(log.state.team.members.length).toBe(afterFirst)
    expect(service.getRoster()).toHaveLength(1)
  })
})

describe('异构议事会可审计（议会审计：决策 8 的声称在交付面不可见）', () => {
  it('席位配了 model → 裁决里能看到**实际生效的模型**（证明真异构）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-model-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const usedModels: string[] = []
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      // 桩记录每个席位用了哪个模型（简化：按名字后缀判断）
      spawnPeer: async (name: string, _p: string, _c: string, model?: string) => {
        if (model) usedModels.push(`${name.replace(/#\d+$/, '')}:${model}`)
        return JSON.stringify(seat(name.replace(/#\d+$/, '')))
      },
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    await tool.run({
      objective: 'o',
      seats: [
        { authority: 'exp', charter: 'c', pillar: 'expansion', model: 'deepseek-pro' },
        { authority: 'con', charter: 'c', pillar: 'constraint', model: 'glm-4' },
        { authority: 'syn', charter: 'c', pillar: 'balance' },
      ],
    })
    // 席位确实跑在各自指定的模型上（异构）
    expect(usedModels.sort()).toEqual(['con:glm-4', 'exp:deepseek-pro'])
  })
})

describe('裁决渲染含席位模型', () => {
  it('裁决输出里能看到每个席位的模型（异构可审计）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-render-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => JSON.stringify(seat(name.replace(/#\d+$/, ''))),
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const r = await tool.run({
      objective: 'o',
      seats: [
        { authority: 'exp', charter: 'c', pillar: 'expansion', model: 'deepseek-pro' },
        { authority: 'con', charter: 'c', pillar: 'constraint', model: 'glm-4' },
      ],
    })
    const out = String(r.kind === 'success' ? (r.output as { rendered: string }).rendered : '')
    expect(out).toContain('deepseek-pro') // 席位模型可见
    expect(out).toContain('glm-4')
  })
})

describe('草案原文不消失（议会审计：mergedItems 按 id 合并致草案原文在交付面消失）', () => {
  it('席位复用草案 id 时，裁决里**两侧都可见**（草案原文不丢）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-merge-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => JSON.stringify(seat(name.replace(/#\d+$/, ''), { additions: [{ id: 'it-1', title: '缓存层', detail: '席位提的完全不同方案' }] })),
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const r = await tool.run({
      objective: 'o',
      draft: { items: [{ id: 'it-1', title: '缓存层', detail: '草案原文：用 LRU' }] },
      seats: [{ authority: 'exp', charter: 'c', pillar: 'expansion' }],
    })
    const out = String(r.kind === 'success' ? (r.output as { rendered: string }).rendered : '')
    // 草案原文必须可见（否则交付面只剩席位版本，读者以为那就是草案）
    expect(out).toContain('草案原文：用 LRU')
    expect(out).toContain('席位提的完全不同方案')
  })
})

describe('席位失败原因分类（议会审计：spec 决策 8 要「没意见」与「没解析出来」可区分）', () => {
  it('裁决里区分**席位异常**与**解析失败**（不是笼统一行「无法解析」）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-fail-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => {
        const a = name.replace(/#\d+$/, '')
        if (a === 'boom') throw new Error('席位起不来') // 席位异常
        if (a === 'badjson') return '这不是 JSON' // 解析失败
        return JSON.stringify(seat(a))
      },
    })
    const tool = createCouncilTool({ service, caller: 'lead' })
    const r = await tool.run({
      objective: 'o',
      // 6 席、4 有效（4/6 ≥ ⌈6×2/3⌉=4）——两类失败各一席
      seats: [
        { authority: 'ok', charter: 'c', pillar: 'expansion' },
        { authority: 'boom', charter: 'c', pillar: 'expansion' },
        { authority: 'badjson', charter: 'c', pillar: 'constraint' },
        { authority: 'ok2', charter: 'c', pillar: 'constraint' },
        { authority: 'ok3', charter: 'c', pillar: 'balance' },
        { authority: 'ok4', charter: 'c', pillar: 'balance' },
      ],
    })
    const out = String(r.kind === 'success' ? (r.output as { rendered: string }).rendered : '')
    // 两类失败要能区分（spec 决策 8 的核心要求）——断言**分类标签**，不是泛泛的关键词
    expect(out).toContain('boom：席位执行异常')
    expect(out).toContain('badjson：产出解析失败')
    // 反向：boom 不得被标成解析失败（否则分类形同虚设）
    expect(out).not.toContain('boom：产出解析失败')
    expect(out).not.toContain('badjson：席位执行异常')
  })
})

describe('场末压缩（常驻席位的上下文治理）', () => {
  it('议会结束后对**参与席位**的会话做一次压缩', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-compact-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })

    // 席位会话预置若干轮（模拟常驻积累）——**每轮要有真体量**：场末压缩要过 reclaim 闸
    // （G1-32：候选得证明「回收 > 重建暖前缀的成本」；折叠一堆一行的消息只会变得更长 ⇒ 会被拦）
    const seatLog = await EventLog.create(peerLogFile('exp'))
    await seatLog.append({ sessionId: 'peer-exp', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    for (let i = 0; i < 6; i++) {
      await seatLog.append({ sessionId: 'peer-exp', seq: i * 2 + 2, ts: '2026-09-11T01:00:00.000Z', type: 'message/user', content: `历次审议 ${i}：${'x'.repeat(2_000)}` })
      await seatLog.append({ sessionId: 'peer-exp', seq: i * 2 + 3, ts: '2026-09-11T01:00:00.000Z', type: 'message/assistant', content: [{ type: 'text', text: `回复 ${i}：${'y'.repeat(2_000)}` }] })
    }
    const before = (await EventLog.restore(peerLogFile('exp'))).state.messages.length

    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => JSON.stringify(seat(name)),
    })
    const tool = createCouncilTool({ service, caller: 'lead', seatLogFile: peerLogFile })
    await tool.run({ objective: 'o', seats: [{ authority: 'exp', charter: 'c', pillar: 'expansion' }] })

    // 场末压缩后：席位会话被折叠（消息数显著减少）
    const after = (await EventLog.restore(peerLogFile('exp'))).state.messages.length
    expect(after).toBeLessThan(before)
  })

  /**
   * ★ 席位会话**小到压不动**时，场末**不压**（G1-32 自审修正）：席位会话是**项目级持久、跨场复用**的
   * （`runner.ts` 的「席位会话路径——项目级持久」），把它的历史头重写一遍 = 炸**下一场**要用的暖前缀。
   * 此前这里传 `force: true`（注释还写着「用户显式请求」，而仓内根本没有用户可触发的压缩入口），
   * 恰好在做 reclaim 闸要防的那件事。交给闸判：真值得才压。
   */
  it('★ 回收不够 ⇒ 场末**不压**（不炸下一场要用的暖前缀），历史逐条不变', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-skip-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })

    const seatLog = await EventLog.create(peerLogFile('tiny'))
    await seatLog.append({ sessionId: 'peer-tiny', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    for (let i = 0; i < 6; i++) {
      // 每轮约 300 字符：折叠**确实能省一点**（reclaim > 0）但远不到地板（2000 token）——
      // 这正是能区分「交给闸判」与「force 绕过」的夹具形状（force 会提交、闸会拒）
      await seatLog.append({ sessionId: 'peer-tiny', seq: i * 2 + 2, ts: '2026-09-11T01:00:00.000Z', type: 'message/user', content: `短 ${i}：${'z'.repeat(300)}` })
      await seatLog.append({ sessionId: 'peer-tiny', seq: i * 2 + 3, ts: '2026-09-11T01:00:00.000Z', type: 'message/assistant', content: [{ type: 'text', text: `回复 ${i}：${'w'.repeat(300)}` }] })
    }

    const service = new TeamService(log, {
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => JSON.stringify(seat(name)),
    })
    const tool = createCouncilTool({ service, caller: 'lead', seatLogFile: peerLogFile })
    await tool.run({ objective: 'o', seats: [{ authority: 'tiny', charter: 'c', pillar: 'expansion' }] })

    const restored = await EventLog.restore(peerLogFile('tiny'))
    expect(restored.snapshot().some((e) => e.type === 'compaction/summary'), '压不动就别压（历史原样）').toBe(false)
  })
})

describe('席位占独立配额（不挤占临时成员额度）', () => {
  it('临时成员额度满 → 席位仍能建立（两套配额互不挤占）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-council-quota-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const log = await EventLog.create(join(dir, 'lead.jsonl'))
    await log.append({ sessionId: 'lead', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    // 临时成员额度只有 1
    const service = new TeamService(log, {
      maxMembers: 1,
      appendEvent: makeAnnotator(log),
      spawnPeer: async (name: string) => JSON.stringify(seat(name)),
    })
    await service.spawnTeammate({ name: '临时1', prompt: 'p' })
    // 临时额度已满，但议会席位不受影响
    const tool = createCouncilTool({ service, caller: 'lead' })
    const r = await tool.run({ objective: 'o', seats: [{ authority: '元始天尊', charter: 'c', pillar: 'expansion' }] })
    expect(r.kind).toBe('success')
  })
})

describe('结构化裁决出口（决策 10：rendered + verdict）', () => {
  it('output 同源给出 rendered 与 verdict（decisions/vetoes/failures/seats/round2Used）', async () => {
    const { tool } = await setup({
      exp: seat('exp', { additions: [{ id: 'x', title: '加缓存', detail: 'LRU' }] }),
      con: seat('con', { risks: [{ claim: '内存涨', severity: 'high', mitigation: '限大小' }] }),
    })
    const r = await tool.run({
      objective: '加缓存',
      seats: [
        { authority: 'exp', charter: 'x', pillar: 'expansion' },
        { authority: 'con', charter: 'y', pillar: 'constraint' },
      ],
    })
    expect(r.kind).toBe('success')
    const out = r.kind === 'success' ? (r.output as { rendered: string; verdict: Record<string, unknown> }) : undefined
    expect(typeof out?.rendered).toBe('string')
    expect(out!.rendered).toContain('缓存') // 渲染文本仍在
    const v = out!.verdict
    expect(Array.isArray(v.decisions)).toBe(true)
    expect((v.decisions as unknown[]).length).toBeGreaterThan(0) // 无静默丢弃
    expect(Array.isArray(v.vetoes)).toBe(true)
    expect(Array.isArray(v.failures)).toBe(true)
    expect(v.round2Used).toBe(false)
    // 席位与模型可审计（异构议事会）；未配 model → 不带该键
    expect(v.seats).toEqual([
      { authority: 'exp', pillar: 'expansion' },
      { authority: 'con', pillar: 'constraint' },
    ])
    expect(Array.isArray(v.mergedItems)).toBe(true)
  })

  it('blocking 未化解 → verdict.vetoes 非空（程序可判「未通过」，不必解析文本）', async () => {
    const { tool } = await setup({
      exp: seat('exp'),
      con: seat('con', { challenges: [{ text: '会失去回归保护', severity: 'blocking' }] }),
    })
    const r = await tool.run({
      objective: 'o',
      seats: [
        { authority: 'exp', charter: 'x', pillar: 'expansion' },
        { authority: 'con', charter: 'y', pillar: 'constraint' },
      ],
    })
    expect(r.kind).toBe('success')
    const v = (r.kind === 'success' ? r.output : undefined) as { verdict: { vetoes: { key: string }[] } }
    expect(v.verdict.vetoes.length).toBeGreaterThan(0)
    expect(v.verdict.vetoes[0]!.key).toBeTruthy()
  })
})

describe('议会超时护栏（决策 11：席位后台 + 限时 + 超时中断止损）', () => {
  const threeSeats = [
    { authority: 'exp', charter: 'x', pillar: 'expansion' as const },
    { authority: 'con', charter: 'y', pillar: 'constraint' as const },
    { authority: 'syn', charter: 'z', pillar: 'balance' as const },
  ]

  it('某席位超时 → 计 `failures.kind=timeout`，**其他席位产出不丢**，法定人数照常判', async () => {
    const { tool, service } = await setup(
      { exp: seat('exp'), con: seat('con'), syn: seat('syn') },
      { hang: (a) => a === 'syn' },
    )
    // 预算放宽到 1s：健康席位（mock 立即返回，但含 append 落盘）在满量负载下也须跑完，
    // 否则它们会一起超时、法定人数不足，把「个别超时」的用例变成「全部超时」
    const r = await tool.run({ objective: 'o', seats: threeSeats, timeoutMs: 1000 })
    expect(r.kind).toBe('success') // 2/3 达法定人数
    const v = (r.kind === 'success' ? r.output : undefined) as { verdict: { failures: { authority: string; kind: string }[] } }
    const timedOut = v.verdict.failures.filter((f) => f.kind === 'timeout')
    expect(timedOut.map((f) => f.authority)).toEqual(['syn'])
    // **超时后主动中断**（止损）：席位不再处于运行态
    expect(service.getMemberView('syn')!.status).not.toBe('running')
  })

  it('全部席位超时 → 法定人数不足 → error（不静默空裁决），且点名超时', async () => {
    const { tool } = await setup(
      { exp: seat('exp'), con: seat('con'), syn: seat('syn') },
      { hang: () => true },
    )
    const r = await tool.run({ objective: 'o', seats: threeSeats, timeoutMs: 120 })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/法定人数不足/)
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/timeout/)
  })
})

describe('council_compile_plan（决策 12：显式编译裁决 → 任务板）', () => {
  const verdictOf = (items: { id: string; title: string; detail: string }[], over: Partial<CouncilVerdict> = {}): CouncilVerdict => ({
    mergedItems: items,
    decisions: [],
    conflicts: [],
    vetoes: [],
    failures: [],
    seats: [],
    round2Used: false,
    ...over,
  })

  /** 建 service + 编译工具（lastVerdict 由测试桩给）。 */
  async function compileSetup(v: ReturnType<typeof verdictOf> | undefined, caller = 'lead') {
    const { service } = await setup({})
    const tool = createCouncilCompileTool({ service, caller, lastVerdict: () => v })
    return { tool, service }
  }

  it('把 mergedItems 逐条编译为任务（pending 无主 + 带 [council:itemId] 标记）', async () => {
    const { tool, service } = await compileSetup(
      verdictOf([
        { id: 'it-1', title: '加 LRU 缓存', detail: '缓存 LLM 调用' },
        { id: 'it-2', title: '加失效钩子', detail: 'TTL 到期清理' },
      ]),
    )
    const r = await tool.run({})
    expect(r.kind).toBe('success')
    const board = service.getTaskBoard()
    expect(board.map((t) => t.subject).sort()).toEqual(['加 LRU 缓存', '加失效钩子'].sort())
    expect(board.every((t) => t.status === 'pending')).toBe(true) // 主动认领，不指派
    expect(board[0]!.description).toContain('[council:')
    expect(board[0]!.description).toContain('缓存 LLM 调用') // 细节不丢
  })

  it('**幂等**：重复编译跳过已编译条目（不灌重复任务）', async () => {
    const { tool, service } = await compileSetup(verdictOf([{ id: 'it-1', title: '加 LRU 缓存', detail: 'd' }]))
    await tool.run({})
    const r2 = await tool.run({})
    expect(r2.kind).toBe('success')
    expect(service.getTaskBoard()).toHaveLength(1) // 没多出来
    expect(String(r2.kind === 'success' ? r2.output : '')).toContain('跳过')
  })

  it('**未化解否决 → 拒绝编译**（对齐决策 7：否决挡住「可执行产物」）', async () => {
    const { tool, service } = await compileSetup(
      verdictOf([{ id: 'it-1', title: 'x', detail: 'd' }], { vetoes: [{ key: 'k', description: '会失去回归保护', itemId: 'it-1' }] }),
    )
    const r = await tool.run({})
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/否决/)
    expect(service.getTaskBoard()).toHaveLength(0) // 一条都不建
  })

  it('itemIds 子集 → 只编译选中的条目', async () => {
    const { tool, service } = await compileSetup(
      verdictOf([
        { id: 'it-1', title: 'A', detail: 'a' },
        { id: 'it-2', title: 'B', detail: 'b' },
      ]),
    )
    await tool.run({ itemIds: ['it-2'] })
    expect(service.getTaskBoard().map((t) => t.subject)).toEqual(['B'])
  })

  it('无裁决 / 非 Lead → error（不静默）', async () => {
    const none = await compileSetup(undefined)
    expect((await none.tool.run({})).kind).toBe('error')

    const asPeer = await compileSetup(verdictOf([{ id: 'it-1', title: 'A', detail: 'a' }]), 'peer1')
    const r = await asPeer.tool.run({})
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toMatch(/只有 Team Lead/)
  })

  it('超长标题 → subject 截断到 200，全文保留在 description 里（有损压缩不静默）', async () => {
    const long = 'T'.repeat(260)
    const { tool, service } = await compileSetup(verdictOf([{ id: 'it-1', title: long, detail: 'd' }]))
    await tool.run({})
    const t = service.getTaskBoard()[0]!
    expect(t.subject.length).toBeLessThanOrEqual(200)
    expect(t.description).toContain(long) // 全文仍在
  })
})

describe('council_reconvene（决策 14：执行失败复议）', () => {
  const seats = [
    { authority: 'exp', charter: 'x', pillar: 'expansion' as const },
    { authority: 'con', charter: 'y', pillar: 'constraint' as const },
    { authority: 'syn', charter: 'z', pillar: 'balance' as const },
  ]

  /** 建一个「失败」的任务（claim → task_report failed）。 */
  async function failedTask(service: TeamService, over: Record<string, unknown> = {}) {
    const t = await service.createTask({ caller: 'lead', subject: '加缓存层', description: '用 LRU', ...over })
    await service.updateTask({ caller: 'lead', taskId: t.id, action: 'claim', expectedRevision: 1 })
    await service.reportTaskResult({
      caller: 'lead',
      taskId: t.id,
      status: 'failed',
      summary: '跑不通',
      error: '测试超时：缓存未失效',
    })
    return t
  }

  it('失败任务 → 复议产出新裁决；**失败回执作为既定事实**进草案（席位看得到）', async () => {
    const { service, spawned } = await setup({ exp: seat('exp'), con: seat('con'), syn: seat('syn') })
    const t = await failedTask(service)
    const tool = createCouncilReconveneTool({ service, caller: 'lead' })
    const r = await tool.run({ taskId: t.id, seats, maxRounds: 1 })
    expect(r.kind).toBe('success')
    const out = r.kind === 'success' ? (r.output as { rendered: string; verdict: { mergedItems: { id: string; detail: string }[] } }) : undefined
    // 待审条目 = 该任务本身（id 一致），草案里带失败回执——席位据此重审而不是凭空再议
    expect(out!.verdict.mergedItems[0]!.id).toBe(t.id)
    expect(out!.verdict.mergedItems[0]!.detail).toContain('失败回执')
    expect(out!.verdict.mergedItems[0]!.detail).toContain('缓存未失效')
    // 席位真被 spawn（复用 team）
    expect(spawned.map((n) => n.replace(/#\d+$/, '')).sort()).toEqual(['con', 'exp', 'syn'])
  })

  it('**只复议 failed**：completed / interrupted / 无回执 → error（并说清原因）', async () => {
    const { service } = await setup({ concat: seat('exp'), exp: seat('exp'), con: seat('con'), syn: seat('syn') })
    const tool = createCouncilReconveneTool({ service, caller: 'lead' })

    // 无回执
    const t0 = await service.createTask({ caller: 'lead', subject: 's', description: 'd' })
    await service.updateTask({ caller: 'lead', taskId: t0.id, action: 'claim', expectedRevision: 1 })
    const r0 = await tool.run({ taskId: t0.id })
    expect(r0.kind).toBe('error')
    expect(String(r0.kind === 'error' ? r0.message : '')).toMatch(/没有回执/)

    // completed
    await service.reportTaskResult({ caller: 'lead', taskId: t0.id, status: 'completed', summary: 'ok' })
    const r1 = await tool.run({ taskId: t0.id })
    expect(r1.kind).toBe('error')
    expect(String(r1.kind === 'error' ? r1.message : '')).toMatch(/只复议 failed/)

    // interrupted
    await service.reportTaskResult({ caller: 'lead', taskId: t0.id, status: 'interrupted', summary: '被叫停' })
    const r2 = await tool.run({ taskId: t0.id })
    expect(r2.kind).toBe('error')
    expect(String(r2.kind === 'error' ? r2.message : '')).toMatch(/被叫停/)
  })

  it('未知任务 / 非 Lead → error', async () => {
    const { service } = await setup({})
    const asPeer = createCouncilReconveneTool({ service, caller: 'peer1' })
    const r0 = await asPeer.run({ taskId: 'task-1' })
    expect(r0.kind).toBe('error')
    expect(String(r0.kind === 'error' ? r0.message : '')).toMatch(/只有 Team Lead/)

    const t = await failedTask(service)
    const lead = createCouncilReconveneTool({ service, caller: 'lead' })
    const r1 = await lead.run({ taskId: 'nope' })
    expect(r1.kind).toBe('error')
    expect(String(r1.kind === 'error' ? r1.message : '')).toMatch(/未知任务/)
    void t
  })
})

describe('预算闸与并发闸（`P1-50`）', () => {
  /** 席位表 + 预置产出（产出表在拿到实例配额之后才填，用同一个对象引用）。 */
  const 造席位 = (n: number) => Array.from({ length: n }, (_, i) => ({ authority: `s${i}`, charter: 'x' }))

  it('★ 席位超上限 ⇒ error，且**一个会话都没起**（预算闸在扇出之前）', async () => {
    const { tool, spawned, service } = await setup({})
    const 上限 = service.seatCapacity()
    const r = await tool.run({ objective: '评审', seats: 造席位(上限 + 1) })
    expect(r.kind).toBe('error')
    const 文案 = String(r.kind === 'error' ? r.message : '')
    expect(文案).toContain(`席位过多（${上限 + 1} 席 > 上限 ${上限}）`)
    // 关键：不是「起了再掐」，是**根本没起** —— 否则预算已经烧掉了
    expect(spawned).toEqual([])
  })

  it('★ 恰好上限 ⇒ 每席都真起得来（上限 = team 的真实席位配额，不是另定的一个数）', async () => {
    const 产出: Record<string, SeatContribution> = {}
    const { tool, spawned, service } = await setup(产出)
    const 上限 = service.seatCapacity()
    const 席位 = 造席位(上限)
    for (const s of 席位) 产出[s.authority] = seat(s.authority)
    const r = await tool.run({ objective: '评审', seats: 席位 })
    expect(String(r.kind === 'error' ? r.message : '')).not.toContain('席位过多')
    // 上限若比 team 配额大，多出的席位会在 spawn 层被拒 ⇒ 这里就少于上限（红）
    expect(spawned.length).toBe(上限)
  })

})
