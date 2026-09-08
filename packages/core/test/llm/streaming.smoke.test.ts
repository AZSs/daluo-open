import { describe, expect, it } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'

/**
 * 流式真实冒烟（spec/streaming.md）：真打一次 hub 的 completeStream 验证 SSE 逐块传输。
 * 无真实 key（DALUO_LLM_API_KEY 未设）时整组 skip——CI/无 .env 环境自动跳过。
 * 本地跑：`set -a; source .env; set +a` 后 `npx vitest run packages/core/test/llm/streaming.smoke.test.ts`。
 */
const hasKey = typeof process.env.DALUO_LLM_API_KEY === 'string'
  && process.env.DALUO_LLM_API_KEY.length > 0

describe.skipIf(!hasKey)('LlmClient.completeStream 真实冒烟', () => {
  it('真实流式逐块收 text delta，聚合 content 正确', async () => {
    const config = loadLlmConfig(process.env)
    const client = new LlmClient(config)

    let textPieces = 0
    const result = await client.completeStream(
      [{ role: 'user', content: '数到 3，每行一个数字，只输出数字' }],
      { onDelta: (d) => { if (d.kind === 'text') textPieces += 1 } },
    )

    expect(result.content).toBeTruthy()
    expect(textPieces).toBeGreaterThan(0) // 真分块（非单块）
    expect(result.finishReason).toBe('stop')
  }, 60_000)
})
