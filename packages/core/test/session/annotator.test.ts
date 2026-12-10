import { describe, expect, it } from 'vitest'

import { makeAnnotator } from '../../src/session/annotator.ts'
import type { EventLog } from '../../src/session/event-log.ts'

/**
 * issue #53：串行 annotator 的一次失败曾让**整条链永久 rejected**（`chain = chain.then(...)` 的
 * 失败会跳过后续的 onFulfilled）——本会话之后所有 `goal/set`、`todo/update`、`subagent/start`
 * 都静默失败。判据：单次失败只影响**那一次**调用，下一次仍能 append 且 seq 单调。
 */
let 假日志序号 = 0
function 假日志(opts: { 失败次数: number }): { log: EventLog; seqs: number[] } {
  let seq = 0
  const seqs: number[] = []
  let 剩 = opts.失败次数
  const log = {
    // annotator 与 EventLog.append 共用按日志引用分键的写闸；替身也必须给稳定身份。
    file: `memory:annotator-test-${++假日志序号}`,
    state: { sessionId: 's1' },
    nextSeq: () => seq + 1,
    append: async (event: { seq: number }) => {
      if (剩 > 0) {
        剩 -= 1
        throw new Error('磁盘满')
      }
      seq = event.seq
      seqs.push(seq)
    },
  } as unknown as EventLog
  return { log, seqs }
}

const 事件 = { type: 'goal/set', goal: { status: 'active', text: '目标' } } as unknown as Parameters<ReturnType<typeof makeAnnotator>>[0]

describe('annotator 串行链（issue #53）', () => {
  it('★ 一次 append 失败之后，下一次仍能成功（链不永久 rejected）', async () => {
    const { log, seqs } = 假日志({ 失败次数: 1 })
    const annotate = makeAnnotator(log)

    await expect(annotate(事件)).rejects.toThrow('磁盘满')
    await expect(annotate(事件)).resolves.toBeUndefined()
    expect(seqs).toEqual([1])

    // 再写一条：seq 继续单调（不是重取同一条）
    await expect(annotate(事件)).resolves.toBeUndefined()
    expect(seqs).toEqual([1, 2])
  })

  it('★ 连续失败也只坏各自那一次，恢复后照常', async () => {
    const { log, seqs } = 假日志({ 失败次数: 2 })
    const annotate = makeAnnotator(log)
    await expect(annotate(事件)).rejects.toThrow('磁盘满')
    await expect(annotate(事件)).rejects.toThrow('磁盘满')
    await expect(annotate(事件)).resolves.toBeUndefined()
    expect(seqs).toEqual([1])
  })
})
