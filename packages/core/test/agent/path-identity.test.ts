import { describe, expect, it } from 'vitest'
import { normalizePath, normalizeWriteGlob, writeSetsIntersect } from '../../src/agent/path-identity.ts'

/** 路径/写集身份唯一归一化点（2026-11-29）：幂等 + 不同写法同键 + glob 相交口径。 */

describe('normalizePath', () => {
  it('相对路径按会话 cwd 变绝对；`.`/`..`/`\\`/重复斜杠都归一；幂等', () => {
    const cwd = '/ws/proj'
    expect(normalizePath('src/../src/a.ts', cwd)).toBe('/ws/proj/src/a.ts')
    expect(normalizePath('./src\\a.ts', cwd)).toBe('/ws/proj/src/a.ts')
    expect(normalizePath('/ws//proj/src/a.ts', cwd)).toBe('/ws/proj/src/a.ts')
    expect(normalizePath('src/a.ts', cwd)).toBe(normalizePath('src/a.ts', cwd))
  })

  it('空串保持空串（调用方据此判「没给路径」）', () => {
    expect(normalizePath('  ', '/ws')).toBe('')
  })
})

describe('writeSetsIntersect', () => {
  it('同文件 / 目录 glob vs 文件 / 根 ** / 目录字面量都相交', () => {
    expect(writeSetsIntersect(['src/a.ts'], ['src/a.ts'])).toBe(true)
    expect(writeSetsIntersect(['src/router/**'], ['src/router/index.ts'])).toBe(true)
    expect(writeSetsIntersect(['**/*.ts'], ['src/**'])).toBe(true)
    expect(writeSetsIntersect(['src'], ['src/a.ts'])).toBe(true)
  })

  it('无关写集不相交', () => {
    expect(writeSetsIntersect(['src/a.ts'], ['src/b.ts'])).toBe(false)
    expect(writeSetsIntersect(['src/**'], ['lib/**'])).toBe(false)
  })

  it('写集归一：`./`、`\\`、尾斜杠', () => {
    expect(normalizeWriteGlob('./src\\router/')).toBe('src/router')
  })
})
