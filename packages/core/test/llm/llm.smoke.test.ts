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
    // reasoning 是「非会话真相、仅诊断用」，模型版本可能不返回——若存在则须是 string，不硬断言必返
    if (result.reasoning !== undefined) {
      expect(typeof result.reasoning).toBe('string')
    }
  }, 60_000)


  /**
   * 回归：`request-step` 现在会把「带工具调用那一轮」的文本也记进 `message/assistant`，
   * 回灌时就是「content 非空 + tool_calls」的 assistant 轮。**此前这种形状从未发给过 provider**
   * （文本一直没被记 → content 恒 null），所以「hub 接不接受」是未核实项——本用例就是去核实它。
   */
  it('★ hub 接受 content 非空 + tool_calls 的 assistant 轮（多轮工具回环）', async () => {
    const config = loadLlmConfig(process.env)
    const client = new LlmClient(config)
    const tools = [{
      type: 'function' as const,
      function: {
        name: 'get_time',
        description: '取当前时间（测试用）',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    }]

    const result = await client.complete([
      { role: 'user', content: '用 get_time 查一下时间' },
      {
        role: 'assistant',
        content: '我先调用工具查一下', // ★ 关键：非空 content 与 tool_calls 并存
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_time', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"time":"2026-09-15T12:00:00Z"}' },
    ], { tools })

    // 接受即 200（client 会抛错否则）——形状合法，请求能走完
    expect(typeof result.finishReason).toBe('string')
  }, 60_000)
})
