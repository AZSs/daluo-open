import { describe, expect, it } from 'vitest'

import { loadLlmConfig } from '../../src/llm/env.ts'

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
})
