import { describe, expect, it } from 'vitest'

import { bashTool } from '../../../src/agent/tools/bash.ts'

/**
 * bash 无工具层 cap（spec/result-budget.md 回炉0）：截断从工具 run 移除，超长输出真实透传到工具结果，
 * 由 dispatch 统一预算管线（tool-result-budget）落盘/stub。本测试证明工具层不再自封顶。
 */

describe('bash 结果预算移交（工具层无 cap）', () => {
  it('正常输出不截断', async () => {
    const out = await bashTool.run({ command: 'echo hi' })
    expect(out).toEqual({ kind: 'success', output: 'hi' })
  })

  it('超 200KB 输出不再在工具层截断——完整透传到 run 结果（预算在 dispatch）', async () => {
    const out = await bashTool.run({ command: `head -c 240000 < /dev/zero | tr '\\0' 'x'` })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') {
      const s = String(out.output)
      expect(s.length).toBeGreaterThan(200_000) // 完整保留，工具不截
      expect(s).not.toContain('输出超长截断') // 无工具层贴片标记
    }
  }, 20_000)

  it('stderr 大输出同样完整透传（error detail 由 dispatch 预算）', async () => {
    const out = await bashTool.run({ command: `head -c 150000 < /dev/zero | tr '\\0' 'e' >&2; exit 1` })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') {
      expect(out.message.length).toBeGreaterThan(100_000)
    }
  }, 20_000)
})
