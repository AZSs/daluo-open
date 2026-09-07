import { describe, expect, it } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'

/**
 * 真实冒烟（spec/llm-transport.md）：真打一次 hub 验证真实协议。
 * 无真实 key（DALUO_LLM_API_KEY 未设）时整组 skip——CI/无 .env 环境自动跳过，不入 pre-commit 依赖。
 * 本地跑：在仓库根用 .env 注入环境变量后 `npx vitest run` 即真打。
 * 注：vitest 不自动加载 .env，需 `set -a; source .env; set +a` 或自行导出变量后运行。
 */
const hasKey = typeof process.env.DALUO_LLM_API_KEY === 'string'
  && process.env.DALUO_LLM_API_KEY.length > 0

describe.skipIf(!hasKey)('LlmClient 真实冒烟', () => {
  it('用真实配置打一次 chat.completions，解析 content', async () => {
    const config = loadLlmConfig(process.env)
    const client = new LlmClient(config)

    const result = await client.complete([{ role: 'user', content: '用一句话回答：1+1=? 只答数字' }])

    expect(result.content).toBeTruthy()
    expect(typeof result.finishReason).toBe('string')
    expect(result.reasoning).toBeDefined() // deepseek-v4-flash 返回思维链
  }, 60_000)
})
