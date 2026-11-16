import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import type { ContentPart, SessionEvent } from '../../src/session/event/schema.ts'
import { closeInterruptedTurn } from '../../src/session/recovery.ts'

/**
 * **ghost tool-call**（issue #19）：`compaction/summary` 的 `shadowedToolCallIds` 是写入方**自报**的清单，
 * 折叠时若清单漏列，旧实现会留下一个已从 `messages` 里消失的悬空调用 —— 下一次 `closeInterruptedTurn`
 * 就为它 append 一条 `tool/result`：**为模型看不见的调用伪造了结果**（若是 `bash` 这类危险操作，
 * 中断提示还会让模型以为它「可能已部分执行」，诱导重跑）。
 *
 * 判据钉的是「投影的真相由看得见的消息说了算」，所以每条都配一个**对照**：
 * 不压缩时该关的照关（证明 close 本身没坏）、保留窗口内的调用不被误删（证明没有过度删除）。
 */

const dirs: string[] = []
async function tempLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ghost-'))
  dirs.push(dir)
  return EventLog.create(join(dir, 's.jsonl'))
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const TS = '2026-11-13T00:00:00.000Z'
const 创建 = (seq: number): SessionEvent => ({ sessionId: 's1', seq, ts: TS, type: 'session/created' })
const 用户 = (seq: number, content: string): SessionEvent => ({ sessionId: 's1', seq, ts: TS, type: 'message/user', content })
const 助手 = (seq: number, content: ContentPart[]): SessionEvent => ({ sessionId: 's1', seq, ts: TS, type: 'message/assistant', content })
const 压缩 = (seq: number, keepMessages: number, shadowedToolCallIds: string[]): SessionEvent => ({
  sessionId: 's1', seq, ts: TS, type: 'compaction/summary', summary: '摘要', keepMessages, shadowedToolCallIds,
})

function 调用块(toolCallId: string, command: string): ContentPart[] {
  return [{ type: 'tool-call', toolCallId, toolName: 'bash', input: { command } }]
}

describe('#19 折叠时不信自报的 shadowedToolCallIds', () => {
  it('清单漏列 ⇒ 压缩后不留悬空调用，也不为它写结果', async () => {
    const log = await tempLog()
    await log.append(创建(1))
    await log.append(用户(2, 'do it'))
    await log.append(助手(3, 调用块('ghost', 'rm -rf /tmp/x')))
    await log.append(压缩(4, 0, []))

    // 前提：模型确实已经看不见它了（消息里只剩摘要）——否则下面「不该关」就没有意义
    expect(log.state.messages).toHaveLength(1)
    expect(JSON.stringify(log.state.messages)).not.toContain('ghost')
    expect([...log.state.toolCalls.keys()]).toEqual([])

    const r = await closeInterruptedTurn(log)
    expect(r.closedToolCallIds).toEqual([])
    expect(log.snapshot().map((e) => e.type)).not.toContain('tool/result')
  })

  it('对照：同一份日志不压缩时，closeInterruptedTurn 照常收尾（证明上面不是 close 坏了）', async () => {
    const log = await tempLog()
    await log.append(创建(1))
    await log.append(用户(2, 'do it'))
    await log.append(助手(3, 调用块('ghost', 'rm -rf /tmp/x')))

    const r = await closeInterruptedTurn(log)
    expect(r.closedToolCallIds).toEqual(['ghost'])
    expect(log.snapshot().map((e) => e.type)).toContain('tool/result')
  })

  it('保留窗口里的调用不被误删，且自报清单「多列」也删不掉它', async () => {
    const log = await tempLog()
    await log.append(创建(1))
    await log.append(用户(2, '早期问题'))
    await log.append(助手(3, 调用块('kept-call', 'ls')))
    // keepMessages=1 ⇒ 保留最后一条（那条带 kept-call 的 assistant 消息）；但事件把 kept-call 也列进了遮蔽名单
    await log.append(压缩(4, 1, ['kept-call']))

    expect([...log.state.toolCalls.keys()]).toEqual(['kept-call'])
    const r = await closeInterruptedTurn(log)
    expect(r.closedToolCallIds).toEqual(['kept-call'])
  })

  it('窗口外的调用一律删干净（不只看自报清单里的那几个）', async () => {
    const log = await tempLog()
    await log.append(创建(1))
    await log.append(助手(2, 调用块('a', 'ls')))
    await log.append(助手(3, 调用块('b', 'pwd')))
    await log.append(用户(4, '最近问题'))
    // 自报清单只列了 a（写入方 bug 的典型形态：漏列 b）
    await log.append(压缩(5, 1, ['a']))

    expect([...log.state.toolCalls.keys()]).toEqual([])
    const r = await closeInterruptedTurn(log)
    expect(r.closedToolCallIds).toEqual([])
  })
})
