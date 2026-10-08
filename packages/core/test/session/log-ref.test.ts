import { describe, expect, it } from 'vitest'

import { MEMORY_LOG_PREFIX, isMemoryLogRef, memoryLogRef } from '../../src/session/log-ref.ts'

/**
 * 会话日志引用（`spec/embedding-sdk.md`，`G9-14`）：造标签 / 认标签的**唯一一处**。
 *
 * 关键是**反向**判据：普通路径不许被认成内存标签 —— 否则真会话会被当内存会话处理，**静默不落盘**。
 */

describe('会话日志引用（log-ref）', () => {
  it('memoryLogRef 造出的标签被 isMemoryLogRef 认出', () => {
    const ref = memoryLogRef('s1')
    expect(ref.startsWith(MEMORY_LOG_PREFIX)).toBe(true)
    expect(isMemoryLogRef(ref)).toBe(true)
  })

  it('★ 反向：普通文件名 / 绝对路径 / 只带前缀词（memory）都不许被认成内存标签', () => {
    expect(isMemoryLogRef('s1.jsonl')).toBe(false)
    expect(isMemoryLogRef('/tmp/x/s1.jsonl')).toBe(false)
    expect(isMemoryLogRef('memory')).toBe(false)
    expect(isMemoryLogRef('memory-s1.jsonl')).toBe(false)
    // 前缀之后必须有 id：「memory:」是空标签，不是会话。
    expect(isMemoryLogRef('memory:')).toBe(false)
    // 只认**整串**前缀——中缀出现的 `memory:` 是普通路径（文件名里带冒号在 POSIX 上合法）。
    expect(isMemoryLogRef('/tmp/memory:s1.jsonl')).toBe(false)
  })

  it('标签带得出 id（同一 id 造出的标签相同）', () => {
    expect(memoryLogRef('abc')).toBe(memoryLogRef('abc'))
    expect(memoryLogRef('abc')).not.toBe(memoryLogRef('abd'))
  })
})
