import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { 文件指纹, 锁未被改写 } from '../../../../scripts/install-lock.ts'

/**
 * **npm ci 的锁未改写判据**（`P2`，spec/tech-stack.md 演进「依赖锁走 npm ci 判据」）。
 * 判据：装前/后同文件指纹一致才通过；被改写/为空都红（空 = 判据根本不成立，不是通过）。
 */

const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true })
})

describe('锁未被改写（npm ci 可复现判据）', () => {
  it('★ 同内容 ⇒ 通过；内容变了 ⇒ 人话报错并给前后指纹', () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-lock-'))
    清理.push(dir)
    const 锁 = join(dir, 'package-lock.json')
    writeFileSync(锁, '{"lockfileVersion":3}\n')
    const 一 = 文件指纹(锁)
    expect(锁未被改写(一, 文件指纹(锁))).toBeUndefined()
    writeFileSync(锁, '{"lockfileVersion":3,"packages":{}}\n')
    const 坏 = 锁未被改写(一, 文件指纹(锁))
    expect(坏).toContain('改写了 package-lock.json')
    expect(坏).toContain('不可复现')
  })

  it('★ 空指纹 ⇒ 红（没生成锁不是通过）', () => {
    expect(锁未被改写('', 'abcd')).toContain('锁指纹为空')
    expect(锁未被改写('abcd', '')).toContain('锁指纹为空')
  })
})
