import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { MemoryLog } from '../src/memory.ts'
import { recallTool } from '../src/tools.ts'
import { MEMORY_HITS_WEIGHT, MEMORY_RECENCY_HALF_LIFE_DAYS, memoryRecencyBoost } from '../src/recall.ts'

/**
 * **召回命中计数与时间衰减进排序**（`P1-g`，spec/a4-memory.md 演进「命中与时效」）。
 *
 * 判据：①`memory/hit` 落盘 ⇒ `hits/lastHitAt` 由 **fold 重放**得出（restore 同值，不是进程内计数器）；
 * ②时间衰减生效——「久未命中 + 低置信」排在「7 天内命中」之后；③记账入口两条（recall 工具 / 自动注入）；
 * ④遥测容错——命中一个不存在的事实不让投影炸。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 一天 = 86_400_000
const NOW = Date.parse('2026-11-19T00:00:00.000Z')

const HEADER = '{"$daluoFormat":1}\n'
const 写 = (seq: number, e: Record<string, unknown>): string =>
  JSON.stringify({ sessionId: undefined, seq, ts: new Date(NOW - 90 * 一天).toISOString(), ...e }) + '\n'

/** 手写记忆日志（时间可控）：方便喂「7 天前命中过 / 从未命中」这类历史。 */
async function 手写日志(lines: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-hits-'))
  dirs.push(dir)
  const file = join(dir, 'memory.jsonl')
  await writeFile(file, HEADER + lines.join(''), 'utf8')
  return file
}

describe('memory/hit 契约与重放', () => {
  it('★ recordHits ⇒ hits 累加、lastHitAt 取语义时刻；restore 后**同值**（计数来自重放）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hits-replay-'))
    dirs.push(dir)
    const file = join(dir, 'memory.jsonl')
    const log = await MemoryLog.restore(file)
    await log.remember({ key: 'k', content: '一条约定', origin: { kind: 'session', sessionId: 's1', seq: 1 } })
    await log.recordHits(['k'])
    await log.recordHits(['k', 'k']) // 事件内去重 ⇒ 但仍是一次新命中（hits +1）
    expect(log.state.facts.get('k')?.hits).toBe(2)
    const hitAt = log.state.facts.get('k')?.lastHitAt
    expect(hitAt).toBeGreaterThan(0)

    const restored = await MemoryLog.restore(file)
    expect(restored.state.facts.get('k')?.hits, 'restore 后同值：计数来自事件重放').toBe(2)
    expect(restored.state.facts.get('k')?.lastHitAt).toBe(hitAt)
  })

  it('★ 命中一个不存在的事实 ⇒ fold 跳过不抛（纯遥测不耽误真相）', async () => {
    const file = await 手写日志([
      写(1, { type: 'memory/write', key: 'real', content: '真实条目' }),
      写(2, { type: 'memory/hit', keys: ['ghost', 'real'], hitAt: NOW - 一天 }),
    ])
    const log = await MemoryLog.restore(file)
    expect(log.state.facts.get('ghost')).toBeUndefined()
    expect(log.state.facts.get('real')?.hits).toBe(1)
  })

  it('旧日志没有 hits 字段 ⇒ 零迁移（undefined = 从未命中）', async () => {
    const file = await 手写日志([写(1, { type: 'memory/write', key: 'old', content: '旧条目' })])
    const log = await MemoryLog.restore(file)
    expect(log.state.facts.get('old')?.hits).toBeUndefined()
    expect(memoryRecencyBoost(log.state.facts.get('old')!, NOW)).toBe(0)
  })
})

describe('时间衰减进排序', () => {
  it('★ 判据：30 天未命中 + 低置信 ⇒ 排在 7 天内命中（高置信）之后', async () => {
    const file = await 手写日志([
      写(1, { type: 'memory/write', key: 'deploy-a', content: '部署步骤 A', confidence: 0.4 }),
      写(2, { type: 'memory/write', key: 'deploy-b', content: '部署步骤 B', confidence: 0.8 }),
      写(3, { type: 'memory/hit', keys: ['deploy-b'], hitAt: NOW - 7 * 一天 }),
    ])
    const log = await MemoryLog.restore(file)
    const ranked = log.recallRanked('deploy', undefined, false, undefined, { now: NOW })
    expect(ranked.map((f) => f.key)).toEqual(['deploy-b', 'deploy-a'])
  })

  it('★ 同置信度下：最近命中 > 30 天前命中 > 从未命中（衰减单调）', async () => {
    const file = await 手写日志([
      写(1, { type: 'memory/write', key: 'deploy-never', content: '部署步骤 N', confidence: 0.8 }),
      写(2, { type: 'memory/write', key: 'deploy-old', content: '部署步骤 O', confidence: 0.8 }),
      写(3, { type: 'memory/write', key: 'deploy-recent', content: '部署步骤 R', confidence: 0.8 }),
      写(4, { type: 'memory/hit', keys: ['deploy-old'], hitAt: NOW - 30 * 一天 }),
      写(5, { type: 'memory/hit', keys: ['deploy-recent'], hitAt: NOW - 2 * 一天 }),
    ])
    const log = await MemoryLog.restore(file)
    const ranked = log.recallRanked('deploy', undefined, false, undefined, { now: NOW }).map((f) => f.key)
    expect(ranked).toEqual(['deploy-recent', 'deploy-old', 'deploy-never'])
  })

  it('加成公式：命中次数饱和增长、时效按 45 天半衰期衰减（纯函数）', () => {
    expect(MEMORY_RECENCY_HALF_LIFE_DAYS).toBe(45)
    expect(memoryRecencyBoost({ hits: 0 }, NOW)).toBe(0)
    const 一次 = memoryRecencyBoost({ hits: 1, lastHitAt: NOW }, NOW)
    const 十次 = memoryRecencyBoost({ hits: 10, lastHitAt: NOW }, NOW)
    expect(十次).toBeGreaterThan(一次)
    expect(十次, '饱和：不会线性膨胀').toBeLessThan(一次 + MEMORY_HITS_WEIGHT * 10)
    const 半衰期后 = memoryRecencyBoost({ hits: 0, lastHitAt: NOW - 45 * 一天 }, NOW)
    expect(半衰期后).toBeCloseTo(0.5, 5)
  })
})

describe('记账入口', () => {
  it('★ recall 工具：返回给模型的条目会被记一次命中（不是「库里有」也不是「query 匹配」）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-hits-tool-'))
    dirs.push(dir)
    const log = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await log.remember({ key: 'deploy-steps', content: '部署三步', origin: { kind: 'session', sessionId: 's1', seq: 1 } })
    const tool = recallTool({ projects: log } as never)
    const r = await tool.run({ query: '部署' })
    expect(r.kind).toBe('success')
    expect(log.state.facts.get('deploy-steps')?.hits).toBe(1)
  })
})
