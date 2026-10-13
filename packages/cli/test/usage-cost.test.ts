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
