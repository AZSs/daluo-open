import { describe, expect, it, vi } from 'vitest'

import { guardianReview, CircuitBreaker, isHighRiskTool, createGuardianListener } from '../../src/agent/guardian.ts'
import { LlmClient } from '../../src/llm/client.ts'

/** Guardian LLM 审查（spec/guardian，对齐 codex guardian）：三态 + 断路器 + fail-closed。 */

function mockLlm(content: string): LlmClient {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200 }),
  ) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('guardianReview（三态）', () => {
  it('approve / deny / review', async () => {
    expect(await guardianReview(mockLlm('{"outcome":"approve","reason":"安全"}'), 'edit', { path: '/a.ts' }))
      .toEqual({ outcome: 'approve', reasoning: '安全' })
    expect(await guardianReview(mockLlm('{"outcome":"deny","reason":"破坏性"}'), 'bash', { command: 'rm -rf /' }))
      .toEqual({ outcome: 'deny', reason: '破坏性' })
    expect(await guardianReview(mockLlm('{"outcome":"review","reason":"不确定"}'), 'bash', { command: 'x' }))
      .toEqual({ outcome: 'review', reasoning: '不确定' })
  })

  it('缺 outcome → 默认 approve；markdown 代码块包裹仍解析', async () => {
    expect(await guardianReview(mockLlm('```json\n{"outcome":"deny","reason":"危险"}\n```'), 'bash', {}))
      .toEqual({ outcome: 'deny', reason: '危险' })
    expect(await guardianReview(mockLlm('{}'), 'bash', {})).toEqual({ outcome: 'approve', reasoning: '安全' })
  })
})

describe('isHighRiskTool', () => {
  it('edit/write_file/multiedit/bash 高风险；read/grep 低风险', () => {
    expect(isHighRiskTool('edit')).toBe(true)
    expect(isHighRiskTool('write_file')).toBe(true)
    expect(isHighRiskTool('multiedit')).toBe(true)
    expect(isHighRiskTool('bash')).toBe(true)
    expect(isHighRiskTool('read_file')).toBe(false)
    expect(isHighRiskTool('grep')).toBe(false)
  })
})

describe('CircuitBreaker', () => {
  it('连续失败 N 次开路；recordSuccess 重置', () => {
    const b = new CircuitBreaker(2, 60_000)
    expect(b.isOpen).toBe(false)
    b.recordFailure()
    expect(b.isOpen).toBe(false)
    b.recordFailure()
    expect(b.isOpen).toBe(true) // 2 次 >= 2 开路
    b.recordSuccess()
    expect(b.isOpen).toBe(false)
  })
})

describe('createGuardianListener（tools/execute listener）', () => {
  it('低风险工具 → 直通 next（不调 LLM）', async () => {
    const llm = mockLlm('{}')
    const listener = createGuardianListener(llm)
    let called = false
    const result = await listener({ toolCallId: 'c', toolName: 'read_file', input: {} }, async () => {
      called = true
      return { kind: 'success' as const, output: 'ok' }
    })
    expect(called).toBe(true)
    expect(result).toEqual({ kind: 'success', output: 'ok' })
  })

  it('高风险工具 approve → next 执行', async () => {
    const llm = mockLlm('{"outcome":"approve","reason":"安全"}')
    const listener = createGuardianListener(llm)
    let called = false
    const result = await listener({ toolCallId: 'c', toolName: 'bash', input: { command: 'echo hi' } }, async () => {
      called = true
      return { kind: 'success' as const, output: 'ok' }
    })
    expect(called).toBe(true)
    expect(result).toEqual({ kind: 'success', output: 'ok' })
  })

  it('高风险工具 deny → error（不执行 next）', async () => {
    const llm = mockLlm('{"outcome":"deny","reason":"破坏性"}')
    const listener = createGuardianListener(llm)
    let called = false
    const result = await listener({ toolCallId: 'c', toolName: 'bash', input: { command: 'rm -rf /' } }, async () => {
      called = true
      return { kind: 'success' as const, output: 'ok' }
    })
    expect(called).toBe(false)
    expect(result.kind).toBe('error')
    if (result.kind === 'error') expect(result.message).toContain('Guardian 拒绝')
  })

  it('审查 LLM 失败 → fail-closed 拒绝（不执行 next）', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('network down') }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock, 120_000, { maxRetries: 0 })
    const listener = createGuardianListener(llm)
    let called = false
    const result = await listener({ toolCallId: 'c', toolName: 'bash', input: {} }, async () => {
      called = true
      return { kind: 'success' as const, output: 'ok' }
    })
    expect(called).toBe(false)
    expect(result.kind).toBe('error')
    if (result.kind === 'error') expect(result.message).toContain('fail-closed')
  })
})
