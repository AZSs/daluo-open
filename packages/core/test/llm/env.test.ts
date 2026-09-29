import { describe, expect, it } from 'vitest'

import { charsPerTokenOf, DEFAULT_CHARS_PER_TOKEN, loadLlmConfig } from '../../src/llm/env.ts'

/** LLM 环境配置解析（spec/llm-transport.md 决策 1：zod 单一来源，收 env 对象注入）。 */

const validEnv = {
  DALUO_LLM_BASE_URL: 'https://ai.yunxinapi.com/hub/v1',
  DALUO_LLM_API_KEY: 'sk-test',
  DALUO_LLM_MODEL: 'deepseek-v4-flash',
}

describe('loadLlmConfig', () => {
  it('合法 env → LlmConfig', () => {
    expect(loadLlmConfig(validEnv)).toEqual({
      baseUrl: 'https://ai.yunxinapi.com/hub/v1',
      apiKey: 'sk-test',
      model: 'deepseek-v4-flash',
    })
  })

  it('缺 API key → throw（fail loud）', () => {
    const { DALUO_LLM_API_KEY: _drop, ...rest } = validEnv
    expect(() => loadLlmConfig(rest)).toThrow()
  })

  it('base URL 非 url → throw', () => {
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_BASE_URL: 'not-a-url' })).toThrow()
  })

  it('model 为空 → throw', () => {
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_MODEL: '' })).toThrow()
  })

  it('可选 retry 旋钮：maxRetries/fallbackModels 解析', () => {
    expect(loadLlmConfig({ ...validEnv, DALUO_LLM_MAX_RETRIES: '5', DALUO_LLM_FALLBACK_MODELS: 'm2, m3' })).toEqual({
      baseUrl: validEnv.DALUO_LLM_BASE_URL,
      apiKey: validEnv.DALUO_LLM_API_KEY,
      model: validEnv.DALUO_LLM_MODEL,
      maxRetries: 5,
      fallbackModels: ['m2', 'm3'],
    })
  })

  it('可选旋钮：DALUO_LLM_TIMEOUT_MS 解析（spec「超时默认 120s，可配」的落点）', () => {
    expect(loadLlmConfig({ ...validEnv, DALUO_LLM_TIMEOUT_MS: '600000' })).toEqual({
      baseUrl: validEnv.DALUO_LLM_BASE_URL,
      apiKey: validEnv.DALUO_LLM_API_KEY,
      model: validEnv.DALUO_LLM_MODEL,
      timeoutMs: 600_000,
    })
    // 缺省不 set 键（v1 三键不破，与 maxRetries 同款约定）
    expect(loadLlmConfig(validEnv)).not.toHaveProperty('timeoutMs')
    // 过小/非法值 fail loud：<1s 的超时必然误杀正常请求
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_TIMEOUT_MS: '500' })).toThrow()
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_TIMEOUT_MS: 'abc' })).toThrow()
  })

  it('非法 maxRetries（负/非数字）→ throw；空 fallback 不产生键', () => {
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_MAX_RETRIES: '-1' })).toThrow()
    const cfg = loadLlmConfig({ ...validEnv, DALUO_LLM_FALLBACK_MODELS: ' , ' })
    expect(cfg).toEqual({
      baseUrl: validEnv.DALUO_LLM_BASE_URL,
      apiKey: validEnv.DALUO_LLM_API_KEY,
      model: validEnv.DALUO_LLM_MODEL,
    }) // 空白 fallback → 无键
  })
})

describe('DALUO_LLM_CONTEXT_WINDOW_TOKENS（模型上下文窗口，客户在配置 provider 时声明）', () => {
  const base = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }
  it('未声明 → 配置里没有该字段（保持 v1 三键契约，不塞默认值）', () => {
    const c = loadLlmConfig(base)
    expect('contextWindowTokens' in c).toBe(false)
  })
  it('声明 → 解析为 contextWindowTokens（数字）', () => {
    expect(loadLlmConfig({ ...base, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000' }).contextWindowTokens).toBe(1_000_000)
  })
  it('★ 非法 → fail loud（不静默忽略）', () => {
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '0' })).toThrow()
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CONTEXT_WINDOW_TOKENS: 'abc' })).toThrow()
  })
})


describe('DALUO_LLM_STREAM_USAGE（流式 usage 开关，G1-26）', () => {
  const base = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }
  it('未设置 → 配置里没有该键（缺省=开，由客户端按 `!== false` 判定；v1 三键契约不破）', () => {
    expect('streamIncludeUsage' in loadLlmConfig(base)).toBe(false)
  })
  it('显式关（0/false/off）→ streamIncludeUsage: false', () => {
    for (const v of ['0', 'false', 'off']) {
      expect(loadLlmConfig({ ...base, DALUO_LLM_STREAM_USAGE: v }).streamIncludeUsage, v).toBe(false)
    }
  })
  it('显式开（1/true/on）→ true；乱值 fail loud', () => {
    expect(loadLlmConfig({ ...base, DALUO_LLM_STREAM_USAGE: '1' }).streamIncludeUsage).toBe(true)
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_STREAM_USAGE: 'yes' })).toThrow()
  })
})

describe('DALUO_LLM_CHARS_PER_TOKEN（token 密度声明，spec/token-meter.md 决策 3）', () => {
  const base = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }

  it('未声明 → 配置里没有该字段（v1 三键契约不破，缺省由 charsPerTokenOf 落 4）', () => {
    expect('charsPerToken' in loadLlmConfig(base)).toBe(false)
  })

  it('声明 → 解析为数字', () => {
    expect(loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN: '2.5' }).charsPerToken).toBe(2.5)
  })

  it('★ 非法 → fail loud（不静默夹到合法区间）', () => {
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN: '0' })).toThrow()
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN: '-1' })).toThrow()
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN: 'abc' })).toThrow()
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN: '65' })).toThrow() // 超上限 64
  })

  it('每模型表：`模型=值` 逗号分隔 → Record<模型, 数>', () => {
    expect(loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN_MODELS: 'gpt-4o=2, glm=1.5' }).charsPerTokenByModel).toEqual({
      'gpt-4o': 2,
      glm: 1.5,
    })
  })

  it('★ 每模型表坏条目 / 坏值 → fail loud', () => {
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN_MODELS: 'm' })).toThrow() // 缺 =
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN_MODELS: 'm=0' })).toThrow()
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN_MODELS: 'm=1e3' })).toThrow() // 只收裸十进制
    // 空白 + 逗号**不是**「空表」而是两个坏条目——「整串空白 = 未设置」只认真正的空白串
    expect(() => loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN_MODELS: ' , ' })).toThrow()
  })

  it('整串空白 → 空表（键在，值为 {}；不报错）', () => {
    expect(loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN_MODELS: '   ' }).charsPerTokenByModel).toEqual({})
  })
})

describe('charsPerTokenOf：模型级 > provider 级 > 缺省 4', () => {
  const base = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }

  it('★ 都没声明 → 缺省 4（既有行为逐字不变）', () => {
    expect(DEFAULT_CHARS_PER_TOKEN).toBe(4)
    expect(charsPerTokenOf(loadLlmConfig(base))).toBe(4)
  })

  it('★ 模型表命中 → 用它', () => {
    const c = loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN: '2', DALUO_LLM_CHARS_PER_TOKEN_MODELS: 'm=1.5, other=9' })
    expect(charsPerTokenOf(c)).toBe(1.5)
  })

  it('★ 模型表没命中 → 落 provider 兜底（不是缺省 4）', () => {
    const c = loadLlmConfig({ ...base, DALUO_LLM_CHARS_PER_TOKEN: '2', DALUO_LLM_CHARS_PER_TOKEN_MODELS: 'other=9' })
    expect(charsPerTokenOf(c)).toBe(2)
  })
})
