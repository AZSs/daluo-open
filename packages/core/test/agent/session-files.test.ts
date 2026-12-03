import { describe, expect, it } from 'vitest'

import { sessionWrittenPaths, type SessionEventLike } from '../../src/agent/session-files.ts'

/**
 * `T-04`（2026-12-03）：`write_file`→`write` 改名后，**旧会话日志**里的写调用仍要算进
 * 「本会话写过的文件」——否则旧会话续跑时 `git_commit` 只暂存本会话文件会漏掉它们
 * （偏保守：合法提交被拒），或 `ownershipScoped` 判定少算。
 */
const 写调用 = (id: string, toolName: string, path: string): SessionEventLike => ({
  type: 'message/assistant',
  content: [{ type: 'tool-call', toolCallId: id, toolName, input: { path } }],
})
const 写结果 = (id: string): SessionEventLike => ({ type: 'tool/result', toolCallId: id, output: 'ok' })

describe('sessionWrittenPaths 旧名兼容（T-04）', () => {
  it('旧日志里的 write_file 仍算本会话写过的文件', () => {
    expect(sessionWrittenPaths([写调用('c1', 'write_file', '/a.txt'), 写结果('c1')])).toEqual(['/a.txt'])
  })

  it('新名 write 照常', () => {
    expect(sessionWrittenPaths([写调用('c2', 'write', '/b.txt'), 写结果('c2')])).toEqual(['/b.txt'])
  })

  it('读调用不算归属（read / 旧名 read_file 都不算）', () => {
    expect(sessionWrittenPaths([写调用('c3', 'read', '/c.txt'), 写结果('c3')])).toEqual([])
    expect(sessionWrittenPaths([写调用('c4', 'read_file', '/d.txt'), 写结果('c4')])).toEqual([])
  })

  it('失败结果不算归属', () => {
    const 失败: SessionEventLike = { type: 'tool/result', toolCallId: 'c5', output: { error: 'denied' } }
    expect(sessionWrittenPaths([写调用('c5', 'write_file', '/e.txt'), 失败])).toEqual([])
  })
})
