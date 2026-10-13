import { describe, expect, it } from 'vitest'

import { describeConfig, type ConfigSnapshot } from '../src/debug-config.ts'

/** `/debug-config` 的渲染（`G8-09`，`spec/b1-cli.md` 演进节）：纯函数，输入快照 → 给人看的一段文本。 */

const 基: ConfigSnapshot = {
  model: 'm-1',
  profile: 'workspace',
  budget: { maxTurns: 200 },
  compact: { contextWindowTokens: 128000, keepMessages: 40 },
  planMode: 'auto',
  goalMode: false,
  projectDocs: false,
}

describe('describeConfig', () => {
  it('★ 摊开生效值：模型 / 档位 / 预算 / 窗口 / 计划 / 目标 / 项目规范', () => {
    const t = describeConfig({ ...基, projectDocs: true, goalMode: true })
    expect(t).toContain('m-1')
    expect(t).toContain('workspace')
    expect(t).toContain('maxTurns=200')
    expect(t).toContain('128000')
    expect(t).toContain('保留 40')
    expect(t).toContain('auto')
    expect(t).toMatch(/目标模式\s+on/)
    expect(t).toMatch(/项目规范\s+已读/)
  })

  it('★ **没配定价要说清后果**（成本列不出现 + maxCost 会在装配期报错），不是含糊的「未设置」', () => {
    const t = describeConfig(基)
    expect(t).toMatch(/定价\s+未配/)
    expect(t).toContain('maxCost')
    expect(describeConfig({ ...基, pricing: { currency: 'USD', models: 3 } })).toContain('USD · 3 个模型有价')
  })

  it('预算只列**设过**的维度；一个都没设 ⇒ 明说无限制（不印空行）', () => {
    expect(describeConfig(基)).not.toContain('maxCost=')
    expect(describeConfig({ ...基, budget: {} })).toMatch(/运行预算\s+无限制/)
    expect(describeConfig({ ...基, budget: { maxTurns: 50, maxCost: 5 } })).toContain('maxTurns=50 / maxCost=5')
  })
})
