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

describe('损坏**归因**（2026-11-25）：校验和不匹配与 JSON 坏要分得开', () => {
  it('★ 内容被改过（校验和 mismatch）⇒ 归因 checksum，并指路 `--salvage`', async () => {
    const dir = await tempDir()
    const file = join(dir, 'tampered.jsonl')
    const { writeFile } = await import('node:fs/promises')
    const { checksumOf } = await import('../../../packages/core/src/session/storage/jsonl-lines.ts')
    const 事件 = { sessionId: 's1', seq: 1, ts: '2026-11-25T00:00:00.000Z', type: 'message/user', content: '一' }
    // 写入时算的是「一」的校验和，磁盘上放「二」——JSON 合法、schema 合法，只有校验和对不上
    await writeFile(file, `${JSON.stringify({ ...事件, content: '二', $sha256: checksumOf(事件) })}\n`, 'utf8')
    const r = await usageForLog(file, 'tampered.jsonl')
    expect(r.corrupt).toBe(true)
    expect(r.corruptReason).toBe('checksum')
    const text = renderUsage([r])
    expect(text, '归因要印出来，不是一句「解析失败」').toContain('校验和不匹配')
    expect(text, '并指路抢救读').toContain('--salvage')
  })

  it('★ 不是 JSON ⇒ 归因 parse（与上一条区分开）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'garbage.jsonl')
    await (await import('node:fs/promises')).writeFile(file, '{ not json\n', 'utf8')
    const r = await usageForLog(file, 'garbage.jsonl')
    expect(r.corruptReason).toBe('parse')
    expect(renderUsage([r])).not.toContain('校验和不匹配')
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
    expect(renderUsage([r])).toContain('[corrupt：')
  })
})

// ---------------------------------------------------------------------------
// 「不知道」不许印成 0（2026-10-23）：与 `formatCost` 的「无法折算」是同一条纪律。
// 真日志现场：85 份 `.daluo/sessions` 里 5 份有轮次却**一轮都没 usage**（最长 35 轮），
// 旧行印 `0/35 轮有账  prompt 0  completion 0  合计 0` —— 空集合求和冒充「花了 0」；
// 损坏日志更糟：印 `0/0 轮有账 …` + 「cache 诊断：provider 未回缓存指标」，把「读不出」说成 provider 的问题。
// ---------------------------------------------------------------------------

describe('缺账不当 0：行级 / 合计（0 是花了 0，这里是不知道）', () => {
  it('★ 有轮次但一轮都没 usage ⇒ 不印 `prompt 0 … 合计 0`，改说「无 token 账」', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedLog(file) // 两轮 assistant，都没有 usage
    const r = await usageForLog(file, 's.jsonl')
    expect(r).toMatchObject({ requests: 2, withUsage: 0, totalTokens: 0 })
    const text = renderUsage([r])
    expect(text, '轮数照报（这是真事实）').toContain('0/2 轮有账')
    expect(text).toContain('无 token 账')
    expect(text, '★ 不许把「没账」印成 0').not.toMatch(/prompt 0/)
    expect(text).not.toMatch(/合计 0(?!\d)/)
  })

  it('★ 阳性对照：真 0（一轮对话都没有）照旧印 0——那时「没发生」是事实', async () => {
    const dir = await tempDir()
    const file = join(dir, 'empty.jsonl')
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'session/created' })
    const text = renderUsage([await usageForLog(file, 'empty.jsonl')])
    expect(text).toContain('0/0 轮有账')
    expect(text, '这个 0 是真的').toContain('合计 0')
    expect(text).not.toContain('无 token 账')
  })

  it('★ 损坏日志 ⇒ 不印 0，也不替 provider 认错（改说「用量未知」）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'broken.jsonl')
    await (await import('node:fs/promises')).writeFile(file, '{ not json\n', 'utf8')
    const text = renderUsage([await usageForLog(file, 'broken.jsonl')])
    expect(text).toContain('[corrupt：')
    expect(text).toContain('用量未知')
    expect(text, '读不出来不是 provider 没给').not.toContain('provider 未回缓存指标')
    expect(text).not.toMatch(/0\/0 轮有账/)
  })

  it('★ 合计要说出被漏掉的轮次（`1121/1163` 里的 42 轮量不在 token 合计里）', async () => {
    const dir = await tempDir()
    await seedLog(join(dir, 'a.jsonl'), { promptTokens: 100, completionTokens: 20 }) // 2 轮，1 轮有账
    await seedLog(join(dir, 'b.jsonl'), { promptTokens: 100, completionTokens: 20 })
    const text = renderUsage(await usageForDir(dir))
    expect(text, '有账的照旧合计').toMatch(/合计：[^\n]*prompt 200/)
    expect(text, '★ 必须自己说出漏了几轮').toMatch(/另有 2 轮无账未计入/)
  })

  it('阴性对照：全都 有账 ⇒ 不说「另有 N 轮无账」（不许常驻）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'session/created' })
    await log.append({
      sessionId: 's1', seq: 2, ts: '2026-09-14T00:00:01.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: 'a' }], usage: { promptTokens: 10, completionTokens: 1 },
    })
    const text = renderUsage([await usageForLog(file, 's.jsonl')])
    expect(text).toContain('1/1 轮有账')
    expect(text).not.toContain('未计入')
  })
})

// ---------------------------------------------------------------------------
// 风格漂移的出场交代（2026-10-23 取证）：这个读数要「文本回复 ≥ 10 条」才算得出来，
// 而真日志 85 份里只有 1 份够（多数轮是纯工具调用）⇒ 逐行印「没漂」是噪音，一句不说又像没这功能。
// 折中：末尾一行交代覆盖 + 最高值，并把门槛说出来（不是没算，是算不出来）。
// ---------------------------------------------------------------------------

describe('风格漂移：交代覆盖，不只报结果', () => {
  // 与 `core/test/agent/style-drift.test.ts` 同一对样本：那对确实越过阈值（否则第 3 条测的不是「真漂」）
  const 散文 = '这是一段普通的说明文字。它由若干句子组成，长度中等，没有代码块也没有列表。'.repeat(3)
  const 代码 = ['先看结论：改 `to-llm.ts` 的那一处。', '', '```ts', 'const x = 1', 'function f() { return x }', '```', '', '- 要点一', '- 要点二'].join('\n')

  async function seedReplies(file: string, texts: readonly string[]): Promise<void> {
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'session/created' })
    for (const [i, t] of texts.entries()) {
      await log.append({
        sessionId: 's1', seq: i + 2, ts: `2026-09-14T00:00:0${i}.000Z`, type: 'message/assistant',
        content: [{ type: 'text', text: t }], usage: { promptTokens: 10, completionTokens: 1 },
      })
    }
  }

  it('★ 样本不足 ⇒ 说出来（含门槛与原因），而不是沉默', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedReplies(file, [散文, 散文])
    const text = renderUsage([await usageForLog(file, 's.jsonl')])
    expect(text).toContain('形态漂移：0/1 份够样本')
    expect(text, '门槛要说出来').toContain('≥10 条文本回复')
    expect(text, '★ 原因也要说（读者才知道不是功能缺失）').toContain('纯工具调用')
  })

  it('★ 够样本且没漂 ⇒ 报「几份够 / 最高多少 / 0 份超阈值」（不印「没漂」这种结论，给数）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedReplies(file, Array.from({ length: 10 }, () => 散文))
    const text = renderUsage([await usageForLog(file, 's.jsonl')])
    expect(text).toMatch(/形态漂移：1\/1 份够样本/)
    expect(text).toMatch(/其中 0 份超阈值 0\.25（最高 0\.000）/)
    expect(text, '没超阈值不产 note（原语义不变）').not.toContain('[critical][style]')
  })

  it('★ 够样本且真漂 ⇒ 汇总行如实计数，逐行 note 也照旧出现', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedReplies(file, [...Array.from({ length: 5 }, () => 散文), ...Array.from({ length: 5 }, () => 代码)])
    const text = renderUsage([await usageForLog(file, 's.jsonl')])
    expect(text).toMatch(/形态漂移：1\/1 份够样本（≥10 条文本回复）；其中 1 份超阈值 0\.25/)
    expect(text, '逐行的 critical 提示仍在').toContain('[critical][style]')
  })
})

// ---------------------------------------------------------------------------
// 旁路调用的账（`P1-39` 步一，2026-10-21）：`daluo usage` 只消费 `message/assistant.usage`，
// 而记忆提取是 turn 边界的一次独立请求 —— 它的账不在那张表里，于是**唯一的账单出口少算它**。
// 修法是分字段（对话轮是命中率的分母，不能混），读侧必须真的把它读出来（否则就是死字段）。
// ---------------------------------------------------------------------------

describe('旁路调用的账进账单（P1-39 步一）', () => {
  /** 造一份「两轮对话 + 一次记忆提取」的日志（提取这一轮**有产出**，结果分档另测）。 */
  async function seedWithExtract(file: string, 形态: '有账' | '无账' | '抛错'): Promise<void> {
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-10-21T00:00:00.000Z', type: 'session/created' })
    await log.append({ sessionId: 's1', seq: 2, ts: '2026-10-21T00:00:01.000Z', type: 'message/user', content: 'hi' })
    await log.append({
      sessionId: 's1', seq: 3, ts: '2026-10-21T00:00:02.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: 'a' }], usage: { promptTokens: 100, completionTokens: 20 },
    })
    await log.append({
      sessionId: 's1', seq: 4, ts: '2026-10-21T00:00:03.000Z', type: 'memory/extract',
      ignorable: true, admitted: 形态 === '抛错' ? [] : ['k'], rejected: [], model: 'm1',
      ...(形态 === '有账' ? { usage: { promptTokens: 900, completionTokens: 30 } } : {}),
      ...(形态 === '抛错' ? { error: 'HTTP 502' } : {}),
    })
  }

  it('★ 报表带 sideCalls，且渲染出「旁路调用」行（不是死字段）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedWithExtract(file, '有账')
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

  /**
   * 2026-10-23：**「没有用量账」与「调用抛错」不许说成一句**。
   *
   * 真日志（85 份 / 74 次提取）：`withUsage` 只有 6，68 次没账里 **65 次是早于用量字段的老日志**、
   * 3 次是 `error`。旧文案一律印「其中 68 次没拿到 usage」——读的人会去查 provider 是不是在偷懒，
   * 而 92% 的那个数该查的是「那条日志写的时候这个字段还不存在」。同 `spec/session-event.md` 归因节
   * 的纪律：混成一个数，用户就去查错的地方了。
   */
  it('★ 旁路调用没有用量账 ⇒ 仍报次数 + 说「没有用量账」（不赖 provider）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedWithExtract(file, '无账')
    const r = await usageForLog(file, 's.jsonl')
    expect(r.sideCalls).toMatchObject({ calls: 1, withUsage: 0, totalTokens: 0 })
    const text = renderUsage([r])
    expect(text, '说事实：这条日志没有用量账').toContain('1 次没有用量账')
    expect(text, '旧文案说的「没拿到 usage」把原因归给了 provider').not.toContain('没拿到 usage')
    // 「抛错」现在只在**结果**行出现（且 0 也照印，那是真 0）；账行不许再提它。
    expect(text, '★ 账行只在真抛错时才该有话说').not.toMatch(/旁路调用[^\n]*抛错/)
    expect(text, '★ 一次账都没有 ⇒ 不印 `合计 0 tokens`（空集合求和）').toMatch(/旁路调用 1 次[^\n]*无 token 账/)
    expect(text).not.toMatch(/旁路调用 1 次[^\n]*合计 0 tokens/)
  })

  /**
   * 2026-10-23：**抛错从「账」挪到「结果」口径**。它原来和「没有用量账」挤在同一行
   * （`其中 68 次没有用量账，含 3 次调用抛错`）——一个数在两种口径里各出现一次，
   * 而它们问的不是同一件事：这行问「花了多少」，抛错问的是「结果为什么没拿到」。
   * 现在账行只说账（`1 次没有用量账`），抛错去 `提取结果` 行里单独现身（下一条 describe）。
   */
  it('★ 调用真抛错 ⇒ 账行不重复提它，结果行单独数（两个口径分开说）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedWithExtract(file, '抛错')
    const r = await usageForLog(file, 's.jsonl')
    expect(r.sideCalls).toMatchObject({ calls: 1, withUsage: 0 })
    expect(r.extractResults, '结果口径里它有自己的一档').toMatchObject({ errored: 1 })
    const text = renderUsage([r])
    expect(text).toContain('1 次没有用量账')
    expect(text, '★ 抛错要在结果行现身（不能谁都不提）').toContain('抛错 1')
    expect(text.match(/抛错/g), '同一个事实不在一屏说两遍').toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// 提取**结果**的分档（2026-10-23，`spec/a4-memory.md` 演进「三种空结果」）：
// `memory/extract` 的「候选为空」曾是一个值，背后是四件不同的事。写侧由「候选为空」推出
// `failedClosed`，于是 85 份真日志 74 次提取里 17 次（23%）背着「解析失败」——真端点探针 14 次 0 次失败。
// ---------------------------------------------------------------------------

describe('提取结果分档：模型判无内容 ≠ 输出不可用（2026-10-23）', () => {
  /** 一份日志里塞若干次提取，每次一个形态（顺序 = 事件 seq）。 */
  async function seedExtracts(file: string, 形态们: readonly ('有产出' | '判完都拒了' | '模型判无内容' | '输出不可用' | '抛错' | '未标注')[]): Promise<void> {
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-10-23T00:00:00.000Z', type: 'session/created' })
    for (const [i, 形态] of 形态们.entries()) {
      await log.append({
        sessionId: 's1', seq: i + 2, ts: `2026-10-23T00:00:0${i + 1}.000Z`, type: 'memory/extract',
        ignorable: true,
        admitted: 形态 === '有产出' ? ['k'] : [],
        rejected: 形态 === '判完都拒了' ? [{ key: 'k', reason: '与项目无关' }] : [],
        ...(形态 === '模型判无内容' ? { emptyResult: true as const } : {}),
        ...(形态 === '输出不可用' ? { failedClosed: true } : {}),
        ...(形态 === '抛错' ? { error: 'HTTP 502' } : {}),
      })
    }
  }

  it('★ 五档并列报出：`[]` 与「解析失败」不许合成一个数', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedExtracts(file, ['有产出', '判完都拒了', '模型判无内容', '输出不可用', '抛错'])
    const text = renderUsage([await usageForLog(file, 's.jsonl')])
    expect(text).toMatch(/提取结果：5 次——有产出 1 · 判完都拒了 1 · 模型判无内容 1 · 输出不可用 1 · 抛错 1/)
  })

  it('★ 报的是**事件里的字段**，不是猜的：只有 `emptyResult` ⇒ 输出不可用那档是 0', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedExtracts(file, ['模型判无内容', '模型判无内容'])
    const text = renderUsage([await usageForLog(file, 's.jsonl')])
    expect(text).toContain('模型判无内容 2')
    expect(text).toContain('输出不可用 0')
    expect(text, '这一档是 0 就不带老日志免责').not.toContain('emptyResult')
  })

  it('★ 「输出不可用」非 0 时要交代老日志混档（17 次里混着历史空数组，不许读成 17 次故障）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedExtracts(file, ['输出不可用'])
    const text = renderUsage([await usageForLog(file, 's.jsonl')])
    expect(text).toContain('输出不可用 1')
    expect(text, '★ 免责要指名字段与日期（否则读者会去查一个不存在的解析故障）').toContain('emptyResult')
    expect(text).toContain('2026-10-23')
  })

  it('阴性对照：一次提取都没有 ⇒ 整行不出现（不是「0 次有产出」）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    expect(renderUsage([await usageForLog(file, 's.jsonl')])).not.toContain('提取结果')
  })

  it('★ 只出合计：多份会话也只印一次（逐会话印会把分布淹掉）', async () => {
    const dir = await tempDir()
    await seedExtracts(join(dir, 'a.jsonl'), ['有产出'])
    await seedExtracts(join(dir, 'b.jsonl'), ['模型判无内容'])
    const text = renderUsage(await usageForDir(dir))
    expect(text.match(/提取结果/g), '两份会话、一行合计').toHaveLength(1)
    expect(text).toMatch(/提取结果：2 次——有产出 1 · 判完都拒了 0 · 模型判无内容 1/)
  })

  it('★ 既没产出也没标志位 ⇒ 单列「未标注」，不并进任何一档（不吞不一致）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedExtracts(file, ['未标注'])
    const text = renderUsage([await usageForLog(file, 's.jsonl')])
    expect(text).toContain('未标注 1')
  })
})
