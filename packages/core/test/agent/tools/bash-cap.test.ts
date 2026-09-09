import { describe, expect, it } from 'vitest'

import { bashTool, MAX_BASH_OUTPUT_CHARS } from '../../../src/agent/tools/bash.ts'

/** bash 输出护栏（回炉照上游 truncated/spill 思路的 v1）：超长输出截断 + 提示重定向，防灌爆 LLM 上下文。 */

describe('bash 输出护栏', () => {
  it('正常输出不截断', async () => {
    const out = await bashTool.run({ command: 'echo hi' })
    expect(out).toEqual({ kind: 'success', output: 'hi' })
  })

  it('超 MAX_BASH_OUTPUT_CHARS 的输出 → 截断保留头 + 提示（不把 200KB+ 灌给 LLM）', async () => {
    const out = await bashTool.run({ command: `head -c ${MAX_BASH_OUTPUT_CHARS + 20_000} < /dev/zero | tr '\\0' 'x'` })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') {
      const s = String(out.output)
      // 截断：保留前 MAX + 尾部提示（含标记）
      expect(s.length).toBeLessThan(MAX_BASH_OUTPUT_CHARS + 300)
      expect(s).toContain('…[输出超长截断')
      expect(s).toContain('重定向')
    }
  }, 20_000)

  it('stderr 长同样截断（error detail 也护栏）', async () => {
    const out = await bashTool.run({ command: `head -c ${MAX_BASH_OUTPUT_CHARS + 10_000} < /dev/zero | tr '\\0' 'e' >&2; exit 1` })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') {
      expect(out.message.length).toBeLessThan(MAX_BASH_OUTPUT_CHARS + 300)
    }
  }, 20_000)
})
