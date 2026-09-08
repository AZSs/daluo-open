import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldSession } from '../../src/session/fold.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { compactSession, ruleSummary } from '../../src/session/compaction.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/** Compaction（spec/compaction.md）：compaction/summary 事件 fold 语义 + LLM 上下文裁剪。 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cp-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一轮消息：user + assistant(tool-call) + tool/result。 */
function round(sessionId: string, seq: number, text: string): SessionEvent[] {
  return [
    { sessionId, seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `问题${text}` },
    {
      sessionId, seq: seq + 1, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: `c_${seq}`, toolName: 'bash', input: { command: text } }],
    },
    { sessionId, seq: seq + 2, ts: '2026-09-07T00:00:00.000Z', type: 'tool/result', toolCallId: `c_${seq}`, output: `out_${text}` },
  ]
}

describe('compaction fold 语义', () => {
  it('fold 遇 compaction/summary → messages 折叠为 [摘要]+保留 N，shadowed toolCalls 清空', () => {
    const sessionId = 's1'
    const events: SessionEvent[] = [{ sessionId, seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' }]
    // 2 轮完整历史（seq 2-7）
    let seq = 2
    for (const r of [round(sessionId, seq, 'A'), round(sessionId, seq + 3, 'B')]) {
      events.push(...r)
      seq += 6
    }
    // 若干纯文本消息（seq 8-9）被摘要
    events.push(
      { sessionId, seq: 8, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '中间问题' },
      { sessionId, seq: 9, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant', content: [{ type: 'text', text: '中间回答' }] },
    )
    // 最后一条要保留的消息（seq 10）
    events.push(
      { sessionId, seq: 10, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '最近问题' },
    )
    // compaction/summary（seq 11）：折叠到只保留最近 1 条（'最近问题'），遮蔽两轮 tool 结果
    events.push({
      sessionId, seq: 11, ts: '2026-09-07T00:00:00.000Z', type: 'compaction/summary',
      summary: '之前解决了 A 和 B', keepMessages: 1, shadowedToolCallIds: ['c_2', 'c_8'],
    })

    const state = foldSession(events)
    // messages = [摘要] + 保留最近 1 条（'最近问题'）
    expect(state.messages.map((m) => m.role)).toEqual(['assistant', 'user'])
    // 摘要消息含 [前文摘要] 文本（fold 投影产物）
    const all = JSON.stringify(state.messages)
    expect(all).toContain('前文摘要')
    expect(all).toContain('最近问题')
    // 遮蔽的 toolCalls 清空
    expect(state.toolCalls.has('c_2')).toBe(false)
    expect(state.toolCalls.has('c_8')).toBe(false)
  })

  it('compaction 后 foldToLlmMessages 只喂摘要 + 保留轮（LLM 上下文裁剪）', () => {
    const sessionId = 's1'
    const events: SessionEvent[] = [{ sessionId, seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' }]
    let seq = 2
    for (const r of [round(sessionId, seq, 'A'), round(sessionId, seq + 3, 'B')]) {
      events.push(...r)
      seq += 6
    }
    events.push(
      { sessionId, seq: 10, ts: '2026-09-07T00:00:00.000Z', type: 'compaction/summary', summary: '解决A和B', keepMessages: 0, shadowedToolCallIds: ['c_2', 'c_8'] },
    )
    const state = foldSession(events)

    const llmMessages = foldToLlmMessages(state)
    // 只含摘要消息（assistant）+ 可能无 tool（keepMessages 0 → 只摘要）
    expect(llmMessages.length).toBeGreaterThan(0)
    // 不含被遮蔽的 tool result content
    const all = JSON.stringify(llmMessages)
    expect(all).not.toContain('out_A')
    expect(all).not.toContain('out_B')
  })
})

describe('compactSession 触发原语', () => {
  it('真 EventLog append 会话 → compact → 折叠为 [摘要]+保留窗口，遮蔽 toolCalls 清空', async () => {
    const logFile = await tempLogFile()
    const log = await EventLog.create(logFile)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '帮我写排序' })
    await log.append({
      sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'sort' } }],
    })
    await log.append({ sessionId: 's1', seq: 4, ts: '2026-09-07T00:00:00.000Z', type: 'tool/result', toolCallId: 'c1', output: 'done' })
    await log.append({ sessionId: 's1', seq: 5, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '最近的追问' })

    await compactSession(log, { keepMessages: 1 })

    const restored = await EventLog.restore(logFile)
    const msgs = restored.snapshot().map((e) => e.type)
    expect(msgs).toContain('compaction/summary') // 事件已 append
    // 折叠后 messages = [摘要] + 保留最近 1 条
    expect(restored.state.messages.map((m) => m.role)).toEqual(['assistant', 'user'])
    // c1 tool result 被遮蔽（keepMessages 1 只留最后 user，c1 在遮蔽范围）
    expect(restored.state.toolCalls.has('c1')).toBe(false)
  })

  it('ruleSummary 确定性生成摘要', () => {
    const summary = ruleSummary([
      { role: 'user', content: '帮我写排序' },
      { role: 'assistant', content: [{ type: 'text', text: '已实现冒泡' }] },
    ])
    expect(summary).toContain('user: 帮我写排序')
    expect(summary).toContain('assistant: 已实现冒泡')
  })
})
