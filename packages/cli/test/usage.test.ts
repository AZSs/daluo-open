import { appendFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, repairLedgerPathOf } from '@daluo/core'
import { renderUsage, usageForDir, usageForLog } from '../src/usage.ts'

/**
 * `daluo usage`（spec/session-event.md 演进节）：usage 落盘后的**读侧消费者**——
 * 没有它，落盘的 usage 就是死字段（本仓有 `Tool.timeoutMs` 的前车之鉴）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-usage-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一个含两轮 assistant 的会话日志（一轮有 usage、一轮没有 → 验「无账轮」也如实报）。 */
async function seedLog(file: string, usage?: { promptTokens: number; completionTokens: number; cachedTokens?: number; reasoningTokens?: number }): Promise<void> {
  const log = await EventLog.create(file)
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-14T00:00:01.000Z', type: 'message/user', content: 'hi' })
  await log.append({
    sessionId: 's1', seq: 3, ts: '2026-09-14T00:00:02.000Z', type: 'message/assistant',
    content: [{ type: 'text', text: 'a' }], ...(usage ? { usage } : {}),
  })
  await log.append({
    sessionId: 's1', seq: 4, ts: '2026-09-14T00:00:03.000Z', type: 'message/assistant',
    content: [{ type: 'text', text: 'b' }],
  })
}

describe('usageForLog / usageForDir', () => {
  it('★ 单文件：合计 prompt/completion，并如实报「有账轮数 / 总轮数」', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    const r = await usageForLog(file, 's.jsonl')
    expect(r).toMatchObject({ file: 's.jsonl', requests: 2, withUsage: 1, promptTokens: 100, completionTokens: 20, totalTokens: 120 })
  })

  it('目录：多会话按合计降序；损坏文件标 corrupt 不炸整表', async () => {
    const dir = await tempDir()
    await seedLog(join(dir, 'a.jsonl'), { promptTokens: 10, completionTokens: 1 })
    await seedLog(join(dir, 'b.jsonl'), { promptTokens: 500, completionTokens: 50 })
    await (await import('node:fs/promises')).writeFile(join(dir, 'broken.jsonl'), '{ not json\n', 'utf8')
    const reports = await usageForDir(dir)
    expect(reports.map((r) => r.file)).toEqual(['b.jsonl', 'a.jsonl', 'broken.jsonl'])
    expect(reports[0]?.totalTokens).toBe(550)
    expect(reports[2]?.corrupt).toBe(true)
  })

  it('目录不存在 → 空表（不抛）', async () => {
    expect(await usageForDir(join(await tempDir(), 'nope'))).toEqual([])
  })
})

describe('读侧展示：缓存命中率（prompt cache 是否生效的唯一观测面）', () => {
  it('★ 有 cachedTokens → 报表含 cache 数字与命中率；一轮都没报 → 不显示（不伪装 0%）', async () => {
    const dir = await tempDir()
    const withCache = join(dir, 'cache.jsonl')
    await seedLog(withCache, { promptTokens: 200, completionTokens: 10, cachedTokens: 150 })
    const r = await usageForLog(withCache)
    expect(r.cachedTokens).toBe(150)
    expect(Math.round((r.cachedTokens! / r.promptTokens) * 100)).toBe(75)

    const noCache = join(dir, 'nocache.jsonl')
    await seedLog(noCache, { promptTokens: 200, completionTokens: 10 })
    expect((await usageForLog(noCache)).cachedTokens).toBeUndefined()
  })

  it('★ 报告带 G8-04 诊断：无缓存账时不伪装 0%，有首冷 + 稳态命中时给出排除口径', async () => {
    const dir = await tempDir()
    const file = join(dir, 'diag.jsonl')
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'session/created' })
    await log.append({
      sessionId: 's1', seq: 2, ts: '2026-09-14T00:00:01.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: 'a' }], usage: { promptTokens: 1000, completionTokens: 10, cachedTokens: 0 },
    })
    await log.append({
      sessionId: 's1', seq: 3, ts: '2026-09-14T00:00:02.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: 'b' }], usage: { promptTokens: 2000, completionTokens: 10, cachedTokens: 1960 },
    })
    // 第三轮：稳态要 **≥2 轮**才算得出率（单样本口径见下一节，2026-10-23）
    await log.append({
      sessionId: 's1', seq: 4, ts: '2026-09-14T00:00:03.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: 'c' }], usage: { promptTokens: 2100, completionTokens: 10, cachedTokens: 2058 },
    })

    const report = await usageForLog(file, 'diag.jsonl')
    expect(report.cacheDiagnostics).toMatchObject({
      usageRequests: 3,
      cacheObservations: 3,
      coldExcluded: 1,
      steadyObservations: 2,
      hitRatePercent: 98,
      findings: [],
    })

    const text = renderUsage([report])
    expect(text).toContain('cache 诊断：3/3 轮有缓存账')
    expect(text).toContain('稳态命中 98%')
    expect(text).toContain('排除首冷 1')
  })

  it('★ 只有一轮缓存账 ⇒ 端到端不印「异常」，改印「算不出稳态命中率」（单轮不是率）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'single.jsonl')
    await seedLog(file, { promptTokens: 21273, completionTokens: 100, cachedTokens: 768 })
    const report = await usageForLog(file, 'single.jsonl')
    expect(report.cacheDiagnostics.hitRatePercent).toBeUndefined()
    expect(report.cacheDiagnostics.onlySampleRatePercent).toBe(4)
    const text = renderUsage([report])
    expect(text).toContain('这一轮命中 4%')
    expect(text).toContain('算不出稳态命中率')
    expect(text, '旧口径会把这一行印成「异常：上下文是否频繁变化」').not.toContain('上下文是否频繁变化')
  })

  it('★ G1-54/55/56：断裂行带上**实测降幅**；自造的下降单列且不计进断裂总数', async () => {
    const dir = await tempDir()
    const file = join(dir, 'breaks.jsonl')
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'session/created' })
    await log.append({
      sessionId: 's1', seq: 2, ts: '2026-09-14T00:00:01.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: 'a' }], usage: { promptTokens: 1000, completionTokens: 10, cachedTokens: 900 },
    })
    await log.append({
      sessionId: 's1', seq: 3, ts: '2026-09-14T00:00:02.000Z', type: 'prompt/cache-break', ignorable: true,
      findings: [], measured: { prevCacheRead: 9000, cacheRead: 3000, drop: 6000 }, sinceLastAssistantMs: 2 * 60 * 60_000,
    })
    await log.append({
      sessionId: 's1', seq: 4, ts: '2026-09-14T00:00:03.000Z', type: 'prompt/cache-break', ignorable: true,
      findings: [], expected: true, expectedReason: '紧邻的回收清掉了被遮蔽的工具结果', measured: { prevCacheRead: 3000, cacheRead: 0, drop: 3000 },
    })

    const text = renderUsage([await usageForLog(file, 'breaks.jsonl')])
    expect(text).toContain('命中 9000 → 3000（降 6000）')
    expect(text).toContain('大概率服务端缓存已过期')
    expect(text, '预计的下降单列、不进断裂总数').toContain('1 条是**我们自己造的下降**')
    expect(text, '断裂总数只数非预期那条').toContain('cache 断裂：')
    expect(text).not.toContain('cache 断裂：最近 2/2')
  })
})

describe('当前压力（G7-20，spec/token-meter.md）：与累计账是两个口径', () => {
  it('★ 每份报告带单一快照：有实测锚点 ⇒ 来源 usage、totalTokens 用实测值', async () => {
    const dir = await tempDir()
    const file = join(dir, 'press.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    const r = await usageForLog(file, 'press.jsonl')
    // 锚点 = 100（seq3 那条 usage）；开销 0（日志里没有 prompt/system 事件，读侧不编造）；
    // 增量 = seq4 那条 assistant 的 1 字符 ⇒ 1 tok ⇒ 总压力 = 100 − 0 + 1
    expect(r.tokens?.baseline.kind).toBe('usage')
    expect(r.tokens?.totalTokens).toBe(101)
    expect(r.tokens?.logRevision).toBe(4)
  })

  it('★ renderUsage 多一行「当前压力」（含来源与带符号差额）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'press.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    const text = renderUsage([await usageForLog(file, 'press.jsonl')])
    expect(text).toContain('当前压力 101 tok')
    expect(text).toContain('来源 实测锚点')
    expect(text).toContain('与锚点 -99') // 表层 est(4)=1 比锚点面价 100 小 ⇒ 负差
  })

  it('★ 损坏会话 ⇒ 不给快照（那份账本身不可信）⇒ 不多印那行', async () => {
    const dir = await tempDir()
    const file = join(dir, 'broken.jsonl')
    await (await import('node:fs/promises')).writeFile(file, '{ not json\n', 'utf8')
    const r = await usageForLog(file, 'broken.jsonl')
    expect(r.corrupt).toBe(true)
    expect(r.tokens).toBeUndefined()
    expect(renderUsage([r])).not.toContain('当前压力')
  })
})

describe('只读纪律：算用量不改会话文件（spec/session-replay.md 决策 3）', () => {
  it('★ 对末行残行的会话跑 usageForDir：文件字节不变、无修复账（修前必红）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's-torn.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    // 末行物理写一半（崩溃/断电形态）——只读命令不许截断它、也不许写修复账
    await appendFile(file, '{"sessionId":"s1","seq":5,"ts":"2026-09-14T00:00:0')
    const torn = await readFile(file, 'utf8')

    const reports = await usageForDir(dir)
    // 残行只被忽略：用量照算（不是 corrupt）
    expect(reports.find((r) => r.file === 's-torn.jsonl')).toMatchObject({ requests: 2, totalTokens: 120 })
    // ① 文件一个字节没动；② 没有旁路的修复账
    expect(await readFile(file, 'utf8')).toBe(torn)
    await expect(stat(repairLedgerPathOf(file))).rejects.toThrow()
  })
})

describe('损坏可见性：末行残行必须让使用者知道（G3-38 / spec/corruption-policy.md 决策 3）', () => {
  it('★ 末行残行 ⇒ 报告带 truncated: true（不是 corrupt——残行可恢复）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    await appendFile(file, '{"sessionId":"s1","seq":5,"ts":"2026-09-14T00:00:0')

    const r = await usageForLog(file, 's.jsonl')
    expect(r.truncated).toBe(true)
    expect(r.corrupt).toBeUndefined() // 残行 ≠ 损坏：用量照算
  })

  it('★ renderUsage 把残行印成 [torn-tail]（与 [corrupt] 并列的第二个出口）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    await appendFile(file, '{"sessionId":"s1","seq":5,"ts":"2026-09-14T00:00:0')

    expect(renderUsage([await usageForLog(file, 's.jsonl')])).toContain('[torn-tail]')
  })

  it('干净会话 ⇒ 不带 truncated（不误报）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'clean.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    expect((await usageForLog(file, 'clean.jsonl')).truncated).toBeUndefined()
  })

  /**
   * `G1-04` 自审 L5：跳过 `ignorable` 未知事件是**正确**行为，但读侧此前**零出口**——
   * 用量会静默少算，而使用者以为那就是全部。这条钉两件事：① 报告里有明细；② 渲染出标记。
   */
  it('★ 日志里有 ignorable 的未知事件 ⇒ 打印 [ignored N: 类型]（跳过是对的，但必须让人看见）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'newer.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    await appendFile(file, '{"sessionId":"s1","seq":5,"ts":"2026-09-14T00:00:04.000Z","type":"telemetry/heartbeat","beat":7,"ignorable":true}\n')

    const r = await usageForLog(file, 'newer.jsonl')
    expect(r.corrupt).toBeUndefined() // 跳过 ≠ 损坏：用量照算
    expect(r.ignored).toEqual([{ file, line: 6, type: 'telemetry/heartbeat', seq: 5 }])
    const out = renderUsage([r])
    expect(out).toContain('[ignored 1: telemetry/heartbeat]')
    expect(out).toContain('prompt 100') // 正控：账照算，标记不是「整份作废」
  })

  it('干净会话 ⇒ 不带 ignored（标记不许常驻）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'clean2.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    const r = await usageForLog(file, 'clean2.jsonl')
    expect(r.ignored).toBeUndefined()
    expect(renderUsage([r])).not.toContain('[ignored')
  })

  it('★ 既有语义不回退：throw 类损坏仍印 [corrupt]（新增的 torn-tail 出口不许顶掉它）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'broken.jsonl')
    await (await import('node:fs/promises')).writeFile(file, '{ not json\n', 'utf8')
    const r = await usageForLog(file, 'broken.jsonl')
    expect(r.corrupt).toBe(true)
    expect(r.truncated).toBeUndefined() // 两条出口互斥：throw 类损坏走 corrupt
    expect(renderUsage([r])).toContain('[corrupt]')
  })
})

// ---------------------------------------------------------------------------
// 旁路调用的账（`P1-39` 步一，2026-10-21）：`daluo usage` 只消费 `message/assistant.usage`，
// 而记忆提取是 turn 边界的一次独立请求 —— 它的账不在那张表里，于是**唯一的账单出口少算它**。
// 修法是分字段（对话轮是命中率的分母，不能混），读侧必须真的把它读出来（否则就是死字段）。
// ---------------------------------------------------------------------------

describe('旁路调用的账进账单（P1-39 步一）', () => {
  /** 造一份「两轮对话 + 一次记忆提取」的日志。 */
  async function seedWithExtract(file: string, 提取带账: boolean): Promise<void> {
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-10-21T00:00:00.000Z', type: 'session/created' })
    await log.append({ sessionId: 's1', seq: 2, ts: '2026-10-21T00:00:01.000Z', type: 'message/user', content: 'hi' })
    await log.append({
      sessionId: 's1', seq: 3, ts: '2026-10-21T00:00:02.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: 'a' }], usage: { promptTokens: 100, completionTokens: 20 },
    })
    await log.append({
      sessionId: 's1', seq: 4, ts: '2026-10-21T00:00:03.000Z', type: 'memory/extract',
      ignorable: true, admitted: [], rejected: [], model: 'm1',
      ...(提取带账 ? { usage: { promptTokens: 900, completionTokens: 30 } } : {}),
    })
  }

  it('★ 报表带 sideCalls，且渲染出「旁路调用」行（不是死字段）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedWithExtract(file, true)
    const r = await usageForLog(file, 's.jsonl')
    expect(r.sideCalls, '读侧要给出这个口径').toMatchObject({ calls: 1, withUsage: 1, promptTokens: 900, completionTokens: 30, totalTokens: 930 })
    const text = renderUsage([r])
    expect(text).toContain('旁路调用 1 次')
    expect(text).toContain('合计 930 tokens')
    // **没并进对话账**：那张表仍是 1/1 轮、120 tokens
    expect(text).toContain('1/1 轮有账')
    expect(text, '对话合计只算 assistant（100+20）').toContain('合计 120 tokens')
  })

  it('★ 阴性对照：没有旁路调用 ⇒ 报表不带 sideCalls、屏幕上也没有这一行', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    const r = await usageForLog(file, 's.jsonl')
    expect(r.sideCalls?.calls, '没有就是不出现（不显示 0）').toBe(0)
    expect(renderUsage([r])).not.toContain('旁路调用')
  })

  it('★ 旁路调用没拿到 usage ⇒ 仍报调用次数，并如实说「几次没账」', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedWithExtract(file, false)
    const r = await usageForLog(file, 's.jsonl')
    expect(r.sideCalls).toMatchObject({ calls: 1, withUsage: 0, totalTokens: 0 })
    expect(renderUsage([r])).toContain('1 次没拿到 usage')
  })
})
