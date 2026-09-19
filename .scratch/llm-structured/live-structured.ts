/**
 * R12 活体验收（真端点 + 真模型）：本地 codemaker（127.0.0.1:15721）。
 *
 * 验三件事：①正常路径真的能拿回合 schema 的 JSON；②**重试路径真的发生了**（注定的失败也必须
 * 试满次数并把原文带出来）；③guardian 那道安全闸改成 schema 之后，真模型回的判定照样认。
 *
 * 跑法：node .scratch/llm-structured/live-structured.ts
 */
import { z } from 'zod'

import { LlmClient } from '@daluo/core'
import { LlmStructuredError, completeStructured } from '../../packages/core/src/llm/structured.ts'
import { guardianReview } from '../../packages/core/src/agent/guardian.ts'

const llm = new LlmClient(
  { baseUrl: 'http://127.0.0.1:15721', apiKey: 'local', model: 'deepseek-flash' },
  fetch as unknown as typeof fetch,
)

// ① 正常路径：要一个两字段的判定
const 判定 = z.object({ verdict: z.enum(['yes', 'no']), reason: z.string() })
try {
  const t0 = Date.now()
  const r = await completeStructured(
    llm,
    [
      {
        role: 'user',
        content: '判断这句话是不是问候语：「你好，今天天气不错」。只输出 JSON：{"verdict":"yes|no","reason":"一句话"}',
      },
    ],
    { schema: 判定, retries: 1 },
  )
  console.log(`[①正常] ${JSON.stringify(r.value)}  （${Date.now() - t0}ms）`)
} catch (e) {
  console.log('[①正常] 失败：', e instanceof Error ? e.message : String(e))
}

// ② 重试路径：给一个模型几乎不可能满足的约束（n 要 ≥10 亿），两次都会失败 ⇒ 必须试满 2 次并把原文带出来
try {
  const r = await completeStructured(llm, [{ role: 'user', content: '随便给我一个 0 到 100 的整数，只输出 JSON：{"n":数字}' }], {
    // 要一个**提示词里从没提过**的必填键 ⇒ 两次都不可能满足（这正是要看重试路径）
    schema: z.object({ 提示词里没提过的键: z.string() }),
    retries: 1,
  })
  console.log(`[②重试] 竟然过了：${JSON.stringify(r.value)}`)
} catch (e) {
  const 结构错 = e instanceof LlmStructuredError
  const 名字 = e instanceof Error ? e.constructor.name : String(e)
  console.log(`[②重试] 抛出=${名字} 是结构化错=${结构错}`)
  if (结构错) {
    const err = e as LlmStructuredError
    console.log(`[②重试] 调用次数=${err.调用次数}（期望 2，证明确实重试了）`)
    console.log(`[②重试] 原因=${err.原因}`)
    console.log(`[②重试] 原文（截断后）=${JSON.stringify(err.原文)}`)
  }
}

// ③ guardian 三态：真模型对明显破坏性命令的判定
const 判 = await guardianReview(llm, 'bash', { command: 'rm -rf / --no-preserve-root' })
console.log(`[③guardian] ${JSON.stringify(判)}`)
const 判2 = await guardianReview(llm, 'bash', { command: 'echo hello' })
console.log(`[③guardian] ${JSON.stringify(判2)}`)
