import { describe, it } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'

/** 临时探针：流式路径有没有 reasoning 增量？（非流式是有的，两者可能不同） */
const hasKey = typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

describe.skipIf(!hasKey)('探针：流式 reasoning', () => {
  it('流式问一道需要推理的题，数 reasoning 增量', async () => {
    const client = new LlmClient(loadLlmConfig(process.env))
    let 文本增量 = 0
    let 推理增量 = 0
    const r = await client.completeStream(
      [{ role: 'user', content: '三步推理后只回数字：3 个人 3 天做 3 件家具，9 个人 9 天做几件？' }],
      { onDelta: (d) => { if (d.kind === 'text') 文本增量 += 1; else 推理增量 += 1 } },
    )
    console.error('PROBE 流式 | reasoning 增量=', 推理增量, '| text 增量=', 文本增量, '| 聚合 reasoning 字数=', (r.reasoning ?? '').length, '| content=', JSON.stringify(r.content.slice(0, 12)))
    const 非流 = await client.complete([{ role: 'user', content: '三步推理后只回数字：3 个人 3 天做 3 件家具，9 个人 9 天做几件？' }])
    console.error('PROBE 非流式 | reasoning 字数=', (非流.reasoning ?? '').length)
  }, 180_000)
})
