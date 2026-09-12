import { describe, expect, it } from 'vitest'

import { isNormalizedWriteScope, normalizeWriteScope, normalizeWriteScopes, scopesOverlap } from '../../src/session/team-write-scope.ts'

/**
 * 写作用域纯逻辑（spec/agent-team.md 决策 16，对齐 dsh `validation.ts:26-33` + `task-board.ts:21-23`）。
 * 防的是「两个成员并行改同一片文件」——作用域声明是给 Lead 的**重叠告警**依据，不阻塞。
 */

describe('normalizeWriteScope 归一化', () => {
  it('反斜杠转正斜杠（Windows 路径也可声明）', () => {
    expect(normalizeWriteScope('src\\agent\\runner.ts')).toBe('src/agent/runner.ts')
  })

  it('去前导 ./ 与尾部 /（前导只剥**一次**——对齐 dsh validation.ts:27）', () => {
    expect(normalizeWriteScope('./src/core/')).toBe('src/core')
    // 只剥一次：`././a/b` 剥后剩 `.` 段 → 拒（dsh 同：不层层宽容）
    expect(normalizeWriteScope('././a/b')).toBeNull()
  })

  it('保留目录层级与文件名原样（仅结构规范化，不改大小写）', () => {
    expect(normalizeWriteScope('packages/core/src/index.ts')).toBe('packages/core/src/index.ts')
  })

  it('拒绝空 / 纯空白', () => {
    expect(normalizeWriteScope('')).toBeNull()
    expect(normalizeWriteScope('   ')).toBeNull()
  })

  it('拒绝绝对路径与盘符（作用域必须相对项目根）', () => {
    expect(normalizeWriteScope('/etc/passwd')).toBeNull()
    expect(normalizeWriteScope('C:/Windows')).toBeNull()
    expect(normalizeWriteScope('c:\\Windows')).toBeNull()
  })

  it('拒绝 `.` / `..` 段（逃逸项目根）', () => {
    expect(normalizeWriteScope('..')).toBeNull()
    expect(normalizeWriteScope('../outside')).toBeNull()
    expect(normalizeWriteScope('src/../etc')).toBeNull()
    expect(normalizeWriteScope('.')).toBeNull()
  })

  it('拒绝空段（双斜杠 / 尾斜杠造成的空段）', () => {
    expect(normalizeWriteScope('src//a.ts')).toBeNull()
    expect(normalizeWriteScope('//src')).toBeNull()
  })
})

describe('isNormalizedWriteScope（fold 层独立校验用）', () => {
  it('规范化形态为真', () => {
    expect(isNormalizedWriteScope('src/a.ts')).toBe(true)
    expect(isNormalizedWriteScope('src')).toBe(true)
  })

  it('需归一化的形态为假（fold 不应接受未规范化输入）', () => {
    expect(isNormalizedWriteScope('./src')).toBe(false)
    expect(isNormalizedWriteScope('src/')).toBe(false)
    expect(isNormalizedWriteScope('src\\a.ts')).toBe(false)
    expect(isNormalizedWriteScope('/abs')).toBe(false)
    expect(isNormalizedWriteScope('a/../b')).toBe(false)
    expect(isNormalizedWriteScope('')).toBe(false)
  })
})

describe('normalizeWriteScopes 批量', () => {
  it('去重且保序', () => {
    const r = normalizeWriteScopes(['./src/a.ts', 'src/a.ts', 'src/b.ts'])
    expect(r.scopes).toEqual(['src/a.ts', 'src/b.ts'])
    expect(r.invalid).toEqual([])
  })

  it('非法项进 invalid（不静默丢弃——调用方据此报错）', () => {
    const r = normalizeWriteScopes(['src/a.ts', '/abs', '../x'])
    expect(r.scopes).toEqual(['src/a.ts'])
    expect(r.invalid).toEqual(['/abs', '../x'])
  })
})

describe('scopesOverlap 按路径段前缀判重叠', () => {
  it('相同路径重叠', () => {
    expect(scopesOverlap('src/a.ts', 'src/a.ts')).toBe(true)
  })

  it('目录包含其下文件/子目录 → 重叠', () => {
    expect(scopesOverlap('src', 'src/a.ts')).toBe(true)
    expect(scopesOverlap('src/a', 'src/a/b/c.ts')).toBe(true)
    expect(scopesOverlap('packages/core', 'packages/core/src')).toBe(true)
  })

  it('同前缀但非完整段 → 不重叠（src 与 srcx 是两回事）', () => {
    expect(scopesOverlap('src', 'srcx/a.ts')).toBe(false)
    expect(scopesOverlap('src/a', 'src/ab')).toBe(false)
  })

  it('不同子树不重叠', () => {
    expect(scopesOverlap('src/a.ts', 'test/a.ts')).toBe(false)
    expect(scopesOverlap('packages/core', 'packages/cli')).toBe(false)
  })
})
