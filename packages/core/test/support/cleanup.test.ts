import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { 清理, 清理同步, 清理们, 清理重试 } from './cleanup.ts'

/**
 * **[AC-32] 测试清理要容忍「目录正在被写」（D-07b）**：
 * 会起子进程的测试，子进程正在往 `<cwd>/.daluo/` 里写，而 `rm -r` 是「列目录 → 逐个删」——
 * 撞上新条目就是 `ENOTEMPTY`，在**与改动无关**的测试上刷红。
 */
describe('[AC-32] 共享清理：重试参数与容错（D-07b）', () => {
  const 造 = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'daluo-cleanup-'))
    mkdirSync(join(d, '.daluo', 'sessions'), { recursive: true })
    writeFileSync(join(d, '.daluo', 'processes.jsonl'), '{}\n')
    writeFileSync(join(d, 'a.txt'), 'x')
    return d
  }

  it('★ 重试参数真的带着（不是「以后再补」）：`maxRetries > 0` 且 `retryDelay > 0`', () => {
    expect(清理重试.maxRetries).toBeGreaterThan(0)
    expect(清理重试.retryDelay).toBeGreaterThan(0)
  })

  it('★ 能删掉带嵌套目录的树（不是只删空目录）', async () => {
    const d = 造()
    await 清理(d)
    expect(existsSync(d)).toBe(false)
  })

  it('★ 路径不存在不算错（`force: true`）——`afterEach` 里最怕这里抛', async () => {
    await expect(清理(join(tmpdir(), 'daluo-不存在-xyz'))).resolves.toBeUndefined()
    expect(() => { 清理同步(join(tmpdir(), 'daluo-不存在-xyz')) }).not.toThrow()
  })

  it('★ 同步版同样能删（`afterEach` 用得多）', () => {
    const d = 造()
    清理同步(d)
    expect(existsSync(d)).toBe(false)
  })

  it('★ 批量删：全都删掉，空数组也不炸', async () => {
    const a = 造(); const b = 造()
    await 清理们([a, b])
    expect([existsSync(a), existsSync(b)]).toEqual([false, false])
    await expect(清理们([])).resolves.toBeUndefined()
  })
})
