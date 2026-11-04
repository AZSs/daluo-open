import { describe, expect, it } from 'vitest'

import { 测试文案 } from '../src/providerTestText.ts'

const 底 = { ok: true, ms: 869, baseUrl: 'https://api.deepseek.com/v1' } as const

describe('「测试」按钮的结果文案（用户 2026-11-04：测试=测连通，不是拉模型）', () => {
  it('★ 全通：只说连通用时 + 补全型号 + 清单状态，**绝不铺模型名清单**', () => {
    const text = 测试文案({
      ...底,
      models: ['deepseek-flash', 'deepseek-v4-pro'],
      modelsOk: true,
      completionOk: true,
      probedModel: 'deepseek-flash',
      errors: [],
    })
    expect(text).toBe('连通 ✓ 869ms · 补全 ✓（deepseek-flash）')
    expect(text).not.toContain('deepseek-v4-pro') // 清单归「获取模型」，测试不铺
    expect(text).not.toContain('个模型')
  })

  it('补全没测通 ⇒ 不通，并带上逐条人话（模型名仍不出现，只报状态）', () => {
    const text = 测试文案({
      ...底,
      ok: false,
      modelsOk: true,
      completionOk: false,
      errors: ['补全 401：key 无效'],
    })
    expect(text).toBe('不通 · 补全未测通 · 补全 401：key 无效')
  })

  it('本地端点没有 /models 目录但真能出话 ⇒ 仍报「连通」；清单未拉到只作附注（且不铺清单）', () => {
    const text = 测试文案({ ...底, ok: false, modelsOk: false, completionOk: true, probedModel: 'local-7b', errors: ['GET /models 404'] })
    expect(text.startsWith('连通 ✓')).toBe(true)
    expect(text).toContain('清单未拉到')
    expect(text).toContain('local-7b')
    expect(text).not.toContain('个模型')
  })

  it('旧接口的 error 单字段也带出来，不吞失败原因', () => {
    expect(测试文案({ ...底, ok: false, modelsOk: false, completionOk: false, error: 'ECONNREFUSED' })).toContain('ECONNREFUSED')
  })
})
