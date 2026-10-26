import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, loadSettingsSync, saveSettings, setSetting, SETTING_PRICING_CURRENCY, SETTING_PRICING_MODELS } from '@daluo/core/internal'
import type { PricingTable } from '@daluo/core/internal'

import { pricingFromSettings, renderUsage, usageForDir, usageForLog } from '../src/usage.ts'

/**
 * `daluo usage` 的成本列（`spec/pricing.md`，`G8-30` 第 2+3 段）：定价表**配置**的真消费方。
 *
 * 没有它，`pricing.models` 就是个死字段（本仓有 `Tool.timeoutMs` 的前车之鉴）。
 * 两条纪律在此钉住：**没配定价 ⇒ 整块不出现**（不是显示 0）；**无定价的模型 ⇒ 如实标「未定价」**。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-usage-cost-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const TABLE: PricingTable = {
  currency: 'USD',
  models: { 'm-1': { promptPerMillion: 1, completionPerMillion: 2, cachedPromptPerMillion: 0.1 } },
}

/** 真 `EventLog` 造一个会话：一轮带 model+usage 的 assistant。 */
async function seed(file: string, rounds: { model?: string; promptTokens: number; completionTokens: number; cachedTokens?: number }[]): Promise<void> {
  const log = await EventLog.restore(file)
  const ts = '2026-10-13T00:00:00.000Z'
  await log.append({ sessionId: 's1', seq: 1, ts, type: 'session/created' })
  let seq = 2
  for (const r of rounds) {
    await log.append({
      sessionId: 's1', seq: seq++, ts, type: 'message/assistant',
      content: [{ type: 'text', text: 'x' }],
      usage: { promptTokens: r.promptTokens, completionTokens: r.completionTokens, ...(r.cachedTokens !== undefined ? { cachedTokens: r.cachedTokens } : {}) },
      ...(r.model !== undefined ? { model: r.model } : {}),
    })
  }
}

describe('daluo usage 成本列', () => {
  it('★ 配了定价 ⇒ 出费用行与跨会话费用合计（逐项可核）', async () => {
    const dir = await tempDir()
    const a = join(dir, 'a.jsonl')
    await seed(a, [{ model: 'm-1', promptTokens: 1_000_000, cachedTokens: 400_000, completionTokens: 500_000 }])

    const report = await usageForLog(a, 'a.jsonl', TABLE)
    expect(report.cost?.total).toBeCloseTo(1.64, 10)
    const text = renderUsage([report])
    expect(text).toContain('费用')
    expect(text).toContain('1.64 USD')

    const 目录 = await usageForDir(dir, TABLE)
    expect(renderUsage(目录)).toMatch(/费用合计[^\n]*1\.64 USD/)
  })

  it('★ 没配定价 ⇒ **整块不出现**（不是显示 0）', async () => {
    const dir = await tempDir()
    const a = join(dir, 'a.jsonl')
    await seed(a, [{ model: 'm-1', promptTokens: 10, completionTokens: 1 }])
    const text = renderUsage([await usageForLog(a, 'a.jsonl')])
    expect(text).not.toContain('费用')
  })

  it('★ 无定价的模型**如实标「未定价」**，且不计进费用合计', async () => {
    const dir = await tempDir()
    const a = join(dir, 'a.jsonl')
    await seed(a, [
      { model: 'm-1', promptTokens: 1_000_000, completionTokens: 0 },
      { model: '贵模型', promptTokens: 999_999, completionTokens: 999_999 },
    ])
    const report = await usageForLog(a, 'a.jsonl', TABLE)
    expect(report.cost?.total).toBeCloseTo(1, 10) // 只算 m-1
    const text = renderUsage([report])
    expect(text).toContain('未定价')
    expect(text).toContain('贵模型')
  })

  /**
   * 2026-10-23：**「不知道」不许印成 0**（同一条纪律在成本列的落点）。
   *
   * 真日志现场：`pricing.models` 只配了一个模型时，`.daluo/sessions` 里**老日志没有 `model` 字段**
   * （早于 `session/model-changed`），这些轮全是「未定价」，而旧输出给每份会话都印
   * `费用 0 USD · 未定价 43 轮（未知模型）`，合计行还印 `费用合计 0 USD` ——
   * 一行 `0` 顶替了「折算不出来」，而合计那行正是大家唯一会引用的数。
   */
  it('★ 一份会话全都未定价 ⇒ 不印 `费用 0`，改说「无法折算」（0 是花了 0，这里是不知）', async () => {
    const dir = await tempDir()
    const a = join(dir, 'a.jsonl')
    await seed(a, [{ model: '贵模型', promptTokens: 1_000_000, completionTokens: 1_000_000 }])
    const report = await usageForLog(a, 'a.jsonl', TABLE)
    expect(report.cost?.byModel, '一行价都折不出来').toHaveLength(0)
    const text = renderUsage([report])
    expect(text, '不许把「不知道」印成 0').not.toMatch(/费用 0(\.0+)? USD/)
    expect(text).toContain('无法折算')
    expect(text, '说清是哪几轮（点名模型）').toContain('贵模型')
  })

  it('★ 合计要说出被漏掉的轮次：有价的那份进金额，未定价的单独交代', async () => {
    const dir = await tempDir()
    await seed(join(dir, 'a.jsonl'), [{ model: 'm-1', promptTokens: 1_000_000, completionTokens: 0 }])
    await seed(join(dir, 'b.jsonl'), [{ model: '贵模型', promptTokens: 10, completionTokens: 10 }])
    const text = renderUsage(await usageForDir(dir, TABLE))
    expect(text, '有价的那份照旧折算').toMatch(/费用合计[^\n]*1 USD/)
    expect(text, '★ 合计必须说还有几轮没算进去（否则读成「总花费就这么多」）').toMatch(/另有 1 轮未定价/)
  })

  it('★ 整目录都未定价 ⇒ 合计不印 `0 USD`（那时金额整段无从谈起）', async () => {
    const dir = await tempDir()
    await seed(join(dir, 'b.jsonl'), [{ model: '贵模型', promptTokens: 10, completionTokens: 10 }])
    const text = renderUsage(await usageForDir(dir, TABLE))
    expect(text).not.toMatch(/费用合计[^\n]*\b0(\.0+)? USD/)
    expect(text).toMatch(/费用合计[^\n]*无法折算/)
  })

  it('★ 从用户设置装载（`pricing.models` / `pricing.currency`）；没配 ⇒ undefined；坏形状 ⇒ 抛', async () => {
    const dir = await tempDir()
    const file = join(dir, 'settings.json')
    expect(pricingFromSettings(file)).toBeUndefined() // 文件不存在 = 没配

    let s = setSetting(loadSettingsSync(file), SETTING_PRICING_MODELS, { 'm-1': { promptPerMillion: 1, completionPerMillion: 2 } })
    s = setSetting(s, SETTING_PRICING_CURRENCY, 'CNY')
    await saveSettings(file, s)
    expect(pricingFromSettings(file)).toEqual({ currency: 'CNY', models: { 'm-1': { promptPerMillion: 1, completionPerMillion: 2 } } })

    await saveSettings(file, setSetting(loadSettingsSync(file), SETTING_PRICING_MODELS, { 'm-1': { promptPerMillion: 'x', completionPerMillion: 2 } }))
    expect(() => pricingFromSettings(file), '坏值不许静默当有效值').toThrow(/promptPerMillion/)
  })
})
