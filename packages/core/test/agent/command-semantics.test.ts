import { describe, expect, it } from 'vitest'

import { interpretNonZeroExit, lastSegmentProgram } from '../../src/agent/command-semantics.ts'

/**
 * 命令退出码语义表（spec/tools.md 演进「退出码不是布尔」，G2-20）。
 *
 * 缺陷对象：bash 工具此前**只区分成功/超时/abort**——任何非零退出码都被当成 error result，
 * 于是 `grep` 找不到匹配（exit 1）被呈现成工具故障，模型据此无谓重试，完成门也把它记成「验证失败」。
 */

describe('lastSegmentProgram（末段程序名，启发式）', () => {
  it('单命令取首词', () => {
    expect(lastSegmentProgram('grep -rn foo src/')).toBe('grep')
    expect(lastSegmentProgram('  ls -la  ')).toBe('ls')
  })

  it('管道/与或/分号链取**最后**一段（退出码由它决定）', () => {
    expect(lastSegmentProgram('cat f | grep x')).toBe('grep')
    expect(lastSegmentProgram('npm run build && npm test')).toBe('npm')
    expect(lastSegmentProgram('cd /tmp; grep x f')).toBe('grep')
    expect(lastSegmentProgram('grep x f || true')).toBe('true')
  })

  it('引号里的分隔符不是分隔符', () => {
    expect(lastSegmentProgram('echo "a|b;c" | grep z')).toBe('grep')
    expect(lastSegmentProgram(`echo 'x && y' | diff - a.txt`)).toBe('diff')
  })

  it('剥掉路径前缀（/usr/bin/grep → grep）', () => {
    expect(lastSegmentProgram('/usr/bin/grep -q x f')).toBe('grep')
    expect(lastSegmentProgram('git diff --stat')).toBe('git diff')
    expect(lastSegmentProgram('git    grep -n x')).toBe('git grep')
  })

  it('空命令 / 认不出 → 空串（调用方按失败处理）', () => {
    expect(lastSegmentProgram('')).toBe('')
    expect(lastSegmentProgram('   ')).toBe('')
  })
})

describe('interpretNonZeroExit（非零退出码的语义判定）', () => {
  it('grep 系：1 = 无匹配（不是故障）', () => {
    for (const cmd of ['grep -rn foo src/', 'egrep x f', 'fgrep x f', 'rg --files | rg foo']) {
      const v = interpretNonZeroExit(cmd, 1)
      expect(v.class, cmd).toBe('negative')
      expect(v.label).toContain('无匹配')
    }
  })

  it('grep 系：2+ 仍是故障（真错——用法错/文件不存在）', () => {
    expect(interpretNonZeroExit('grep -rn foo src/', 2).class).toBe('failure')
  })

  it('diff 1 = 有差异 / test·[ 1 = 条件为假', () => {
    expect(interpretNonZeroExit('diff a.txt b.txt', 1).label).toContain('差异')
    expect(interpretNonZeroExit('test -f x', 1).label).toContain('条件为假')
    expect(interpretNonZeroExit('[ -f x ]', 1).label).toContain('条件为假')
  })

  it('find 1 = 部分目录不可访问（结果不完整，不是故障）', () => {
    expect(interpretNonZeroExit("find /x -name '*.ts'", 1).class).toBe('negative')
  })

  it('git 子命令：git diff / git grep 的 1 同源语义', () => {
    expect(interpretNonZeroExit('git diff --exit-code', 1).label).toContain('差异')
    expect(interpretNonZeroExit('git grep -n foo', 1).label).toContain('无匹配')
  })

  it('表外的命令一律算故障（保守——不猜）', () => {
    expect(interpretNonZeroExit('npm test', 1).class).toBe('failure')
    expect(interpretNonZeroExit('ls /nope', 1).class).toBe('failure')
    expect(interpretNonZeroExit('git status', 1).class).toBe('failure')
  })

  it('表内的命令用**未登记**的码也是故障（只有明确的码才算否定）', () => {
    expect(interpretNonZeroExit('diff a b', 2).class).toBe('failure')
    expect(interpretNonZeroExit('test -f x', 3).class).toBe('failure')
  })

  it('只认末段：`grep x f && npm test` 的 1 **不**当否定（可能是测试真失败，短路语义不可靠）', () => {
    expect(interpretNonZeroExit('grep x f && npm test', 1).class).toBe('failure')
  })

  it('末段是表内命令即成立（即便前面有别的命令）', () => {
    expect(interpretNonZeroExit('npm run build && diff a b', 1).class).toBe('negative')
  })

  it('失败判定带 label=undefined（不编造理由）', () => {
    expect(interpretNonZeroExit('npm test', 1).label).toBeUndefined()
  })
})
