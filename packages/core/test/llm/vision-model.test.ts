import { describe, expect, it } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'

/**
 * 视觉能力位的**解析点**（spec/mcp-client.md 决议节，2026-09-20 演进）：
 * `supportsVision` = `visionByModel[当前模型] ?? vision（兜底）`，**在 LlmClient 现算**——
 * 换模型（withModel：成员/议事会席位/会话内切换）时能力位自动跟着换，不再把 A 模型的能力
 * 带到 B 模型上。env 侧只编「兜底 + 每模型表」，坏格式 fail loud。
 */

const base = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k' }

describe('DALUO_LLM_VISION_MODELS：每模型表（env 解析）', () => {
  it('★ `a=1,b=0` ⇒ 表如数解析；空串 ⇒ 空表不抛', () => {
    const cfg = loadLlmConfig({ ...base, DALUO_LLM_MODEL: 'a', DALUO_LLM_VISION_MODELS: 'a=1,b=0' })
    expect(cfg.visionByModel).toEqual({ a: true, b: false })
    expect(loadLlmConfig({ ...base, DALUO_LLM_MODEL: 'a', DALUO_LLM_VISION_MODELS: '' }).visionByModel).toEqual({})
  })

  it('★ 坏条目 fail loud（能力位是权限级声明，宽容解析会把「写错」悄悄变成「没声明」）', () => {
    for (const bad of ['a=2', 'a', 'a=true', 'a=1,,b=0']) {
      expect(() => loadLlmConfig({ ...base, DALUO_LLM_MODEL: 'a', DALUO_LLM_VISION_MODELS: bad }), `坏条目要抛：${bad}`).toThrow()
    }
  })
})

describe('supportsVision：模型条目 ?? 兜底（现算）', () => {
  const client = (model: string, visionByModel?: Record<string, boolean>, vision?: boolean): LlmClient =>
    new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model, ...(visionByModel ? { visionByModel } : {}), ...(vision !== undefined ? { vision } : {}) })

  it('★ 解析序四例：表赢（含否决）；无表项走兜底；啥都没有 = false（fail-closed）', () => {
    expect(client('a', { a: true }, false).supportsVision, '表 true，兜底 false ⇒ 表赢').toBe(true)
    expect(client('a', { a: false }, true).supportsVision, '表 false，兜底 true ⇒ **模型条目赢**（判别性）').toBe(false)
    expect(client('c', { a: true }, true).supportsVision, '没这一条的表项 ⇒ 兜底说话').toBe(true)
    expect(client('c', { a: true }).supportsVision, '表和兜底都没说 ⇒ 不发图').toBe(false)
  })

  it('★ withModel 跟换（关掉「换模型不换能力位」那条边界）：真换一次，能力位跟着变', () => {
    const c = client('a', { a: true, b: false }, true)
    expect(c.supportsVision).toBe(true)
    expect(c.withModel('b').supportsVision, '切到声明 false 的模型 ⇒ 立刻不发图').toBe(false)
    expect(c.withModel('c').supportsVision, '切到未声明的模型 ⇒ 退兜底（true）').toBe(true)
    expect(client('a', { a: true, b: false }).withModel('c').supportsVision, '没有兜底时未声明 = false').toBe(false)
    expect(c.withModel('a').supportsVision, '换回原模型 ⇒ 能力位还原（现算，无残留）').toBe(true)
  })
})
