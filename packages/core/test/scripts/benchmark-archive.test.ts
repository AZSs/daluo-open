import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

import { ARCHIVE_FORMAT, archiveFieldProblems, buildArchive } from '../../../../scripts/eval/archive.ts'

/**
 * **基准结果归档 + 口径闸**（`P1-o`，spec/eval-harness.md 演进）。
 *
 * 判据：①归档必须带齐可复算口径（format/suite/model/trials/timeoutMs/generatedAt/逐题 case·score·ok）；
 * ②缺字段 ⇒ 闸 exit 1 并点名；③空集/缺 README ⇒ 闸 exit 2（不是「通过」）；
 * ④`run-evals --archive` 真接线：脚本模式写出 model=scripted 的归档、退 0。
 */

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const 闸 = join(仓根, 'scripts', 'check-benchmark.ts')
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

function 临时根(): string {
  const 根 = mkdtempSync(join(tmpdir(), 'daluo-bm-'))
  清理.push(根)
  mkdirSync(join(根, 'docs', 'benchmark', 'results'), { recursive: true })
  writeFileSync(join(根, 'docs', 'benchmark', 'README.md'), '# 基准归档\n')
  return 根
}
function 合法归档(): Record<string, unknown> {
  return {
    format: ARCHIVE_FORMAT, suite: 'core', model: 'scripted', trials: 1, timeoutMs: 120_000,
    generatedAt: '2026-11-19T00:00:00.000Z',
    cache: { promptTokens: 0, cachedTokens: null, hitRatePercent: null, steadyCases: 0, missingCases: 1, coldOnlyCases: 0, notes: ['命中率 = Σcached/Σprompt'] },
    results: [{ case: 'demo', ok: true, score: 1, cache: { promptTokens: 0, cachedTokens: null, hitRatePercent: null, steadyObservations: 0, missingCachedRounds: 1 } }],
  }
}
function 跑闸(根: string): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync(process.execPath, [闸], { cwd: 根, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

describe('buildArchive / archiveFieldProblems（纯函数）', () => {
  it('★ 构造：score 由 ok 派生（过=1/不过=0，不编部分分），口径字段齐全', () => {
    const a = buildArchive({ suite: 'core', model: 'scripted', results: [{ case: 'a', ok: true }, { case: 'b', ok: false }], trials: 2, timeoutMs: 5_000 })
    expect(a).toMatchObject({ format: ARCHIVE_FORMAT, suite: 'core', model: 'scripted', trials: 2, timeoutMs: 5_000 })
    expect(a.results.map((r) => ({ case: r.case, ok: r.ok, score: r.score }))).toEqual([
      { case: 'a', ok: true, score: 1 },
      { case: 'b', ok: false, score: 0 },
    ])
    // v2：每任务必须带缓存列（脚本模式没缓存账 ⇒ null，不写 0）
    for (const r of a.results) expect(r.cache.cachedTokens).toBeNull()
    expect(a.cache.notes.length).toBeGreaterThan(0)
    expect(archiveFieldProblems(a)).toEqual([])
  })

  it('★ 缺口径字段逐个点名（model/trials/timeoutMs/results/format…）', () => {
    expect(archiveFieldProblems(合法归档())).toEqual([])
    for (const 缺 of ['model', 'trials', 'timeoutMs', 'format', 'suite', 'generatedAt']) {
      const 坏 = 合法归档()
      delete 坏[缺]
      expect(archiveFieldProblems(坏).join('|'), `缺 ${缺} 要点名`).toContain(缺 === 'format' ? 'format' : 缺)
    }
    expect(archiveFieldProblems({ ...合法归档(), results: [] }).join('|')).toContain('results')
    // v2：缓存口径缺失也要点名（成绩单没有缓存列就不算「可复算的缓存对标」）
    const 缺缓存 = 合法归档() as Record<string, unknown>
    delete 缺缓存.cache
    expect(archiveFieldProblems(缺缓存).join('|')).toContain('cache')
    const 缺任务缓存 = 合法归档()
    缺任务缓存.results = [{ case: 'demo', ok: true, score: 1 }]
    expect(archiveFieldProblems(缺任务缓存).join('|')).toContain('results[0] 缺 cache')
    expect(archiveFieldProblems({ ...合法归档(), results: [{}, { case: 'x' }] }).length).toBeGreaterThan(0)
  })
})

describe('check:benchmark 闸（口径缺口径即红）', () => {
  it('★ 口径齐全 ⇒ exit 0；缺 model ⇒ exit 1 并点名；空集/缺 README ⇒ exit 2', () => {
    const 好 = 临时根()
    writeFileSync(join(好, 'docs', 'benchmark', 'results', 'a.json'), JSON.stringify(合法归档()))
    expect(跑闸(好).code).toBe(0)

    const 坏 = 临时根()
    const 缺模型 = 合法归档()
    delete 缺模型.model
    writeFileSync(join(坏, 'docs', 'benchmark', 'results', 'a.json'), JSON.stringify(缺模型))
    const r = 跑闸(坏)
    expect(r.code).toBe(1)
    expect(r.out).toContain('model')

    const 空 = 临时根()
    expect(跑闸(空).code, '空集上的通过不是检查通过').toBe(2)

    const 无README = 临时根()
    rmSync(join(无README, 'docs', 'benchmark', 'README.md'))
    writeFileSync(join(无README, 'docs', 'benchmark', 'results', 'a.json'), JSON.stringify(合法归档()))
    expect(跑闸(无README).code).toBe(2)
  })
})

describe('run-evals --archive 真接线', () => {
  it('★ 脚本模式真跑 core 用例集 ⇒ 归档 model=scripted、trials/timeout 按参数、逐题 case·score·ok', () => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-bm-live-'))
    清理.push(根)
    const 归档 = join(根, 'a.json')
    execFileSync(process.execPath, [
      join(仓根, 'scripts', 'run-evals.ts'), '--suite', join(仓根, 'eval', 'suites', 'core'),
      '--archive', 归档, '--trials', '2', '--timeout-ms', '5000',
    ], { cwd: 仓根, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 })
    const a = JSON.parse(readFileSync(归档, 'utf8')) as { model: string; trials: number; timeoutMs: number; results: { case: string; ok: boolean; score: number }[] }
    expect(a.model).toBe('scripted')
    expect(a.trials).toBe(2)
    expect(a.timeoutMs).toBe(5_000)
    expect(a.results.length).toBeGreaterThanOrEqual(3)
    for (const r of a.results) {
      expect(typeof r.case).toBe('string')
      expect(typeof r.ok).toBe('boolean')
      expect(r.score).toBe(r.ok ? 1 : 0)
    }
  }, 180_000)
})
