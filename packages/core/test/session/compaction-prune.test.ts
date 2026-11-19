import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { estimateMessagesTokens } from '../../src/session/context-budget.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { compactSession } from '../../src/session/compaction.ts'
import {
  PRUNE_HEAD_CHARS,
  PRUNE_MIN_CHARS,
  PRUNE_TAIL_CHARS,
  pruneCandidates,
  pruneLongToolResults,
} from '../../src/session/prune-tools.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * **分级回收**（`P0-4`，spec/compaction.md 演进）：先裁旧巨型 tool result，够用就不摘要。
 *
 * 判据三组：①候选挑得对（超长 / 未裁 / 不碰「当前这一步」）；②裁剪是**投影**（原文不动、可重放）；
 * ③裁剪过闸才提交（回收不够就什么都不写），且**摘要函数零调用**。
 */

const SID = 's1'
const TS = '2026-11-19T00:00:00.000Z'
const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-prune-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

async function makeLog(): Promise<EventLog> {
  const log = await EventLog.create(await tempLogFile())
  await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, type: 'session/created' } as SessionEvent)
  return log
}

/**
 * 种一段历史：user → assistant(tool-call c1) → tool/result(巨型) → **assistant(text)**。
 *
 * 最后那条 assistant 文本很关键：候选会保护「最近一条 assistant 消息里的 tool-call」，
 * 没有它，c1 属于**最近一条** assistant ⇒ 永远不被裁（那是「当前这一步」的保护）。
 */
async function seedToolResult(log: EventLog, chars: number, opts: { 最后一条assistant带调用?: boolean } = {}): Promise<void> {
  const 大输出 = 'A'.repeat(chars)
  await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, type: 'message/user', content: '跑构建' } as SessionEvent)
  await log.append({
    sessionId: SID, seq: log.nextSeq(), ts: TS, type: 'message/assistant',
    content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'make' } }],
  } as SessionEvent)
  await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, type: 'tool/result', toolCallId: 'c1', output: 大输出 } as SessionEvent)
  if (opts.最后一条assistant带调用 !== true) {
    await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, type: 'message/assistant', content: [{ type: 'text', text: '构建完成' }] } as SessionEvent)
  }
}

const 工具内容 = (log: EventLog): string => {
  const m = foldToLlmMessages(log.state).find((x) => x.role === 'tool')
  return typeof m?.content === 'string' ? m.content : ''
}

describe('裁剪候选（挑得对）', () => {
  it('★ 超长 + 未裁 + 不在最近一条 assistant 消息里 ⇒ 候选', async () => {
    const log = await makeLog()
    await seedToolResult(log, 30_000)
    expect(pruneCandidates(log)).toEqual([
      { toolCallId: 'c1', headChars: PRUNE_HEAD_CHARS, tailChars: PRUNE_TAIL_CHARS, originalChars: 30_000 + 2 },
    ])
  })

  it('★ 保护「当前这一步」：最近一条 assistant 消息里的调用不裁', async () => {
    const log = await makeLog()
    // 最后一条就是 tool-call 消息（没有后续 assistant）⇒ c1 属于最近一条 ⇒ 不裁
    await seedToolResult(log, 30_000, { 最后一条assistant带调用: true })
    expect(pruneCandidates(log)).toEqual([])
  })

  it('★ 小结果（≈{PRUNE_MIN_CHARS} 字符以内）不裁：收益抵不上失真', async () => {
    const log = await makeLog()
    await seedToolResult(log, 4_000)
    expect(pruneCandidates(log)).toEqual([])
  })

  it('★ 已裁过的不再进候选（幂等的另一半）', async () => {
    const log = await makeLog()
    await seedToolResult(log, 30_000)
    expect((await pruneLongToolResults(log)).committed).toBe(true)
    expect(pruneCandidates(log)).toEqual([])
  })
})

describe('裁剪 = 投影有损视图（原文不动、可重放）', () => {
  it('★ 提交后：投影变短 + 带裁剪标记；`tool/result` 原文一个字没改', async () => {
    const log = await makeLog()
    await seedToolResult(log, 30_000)
    const beforeTokens = estimateMessagesTokens(foldToLlmMessages(log.state))

    const r = await pruneLongToolResults(log)

    expect(r.committed).toBe(true)
    expect(r.estimate.reclaimedTokens).toBeGreaterThan(2_000)
    expect(log.snapshot().filter((e) => e.type === 'compaction/prune')).toHaveLength(1)
    const content = 工具内容(log)
    // 工具消息正文是「JSON 序列化后的串」（首尾各一个引号占 1 字符）——按切片验头尾保真
    expect(content.length).toBeLessThan(30_000)
    expect(content).toContain('已裁剪')
    expect(content.slice(0, PRUNE_HEAD_CHARS), '头保真').toBe(`"${'A'.repeat(PRUNE_HEAD_CHARS - 1)}`)
    expect(content.slice(-PRUNE_TAIL_CHARS), '尾保真').toBe(`${'A'.repeat(PRUNE_TAIL_CHARS - 1)}"`)
    expect(estimateMessagesTokens(foldToLlmMessages(log.state))).toBeLessThan(beforeTokens)
    // 原文：tool/result 事件里的 output 仍是 30k 的完整串
    const 结果事件 = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c1')
    expect(结果事件?.type === 'tool/result' ? String(结果事件.output).length : 0).toBe(30_000)
  })

  it('★ 重放同态：restore 之后投影与裁剪前提交状态逐字一致（事件是真相）', async () => {
    const log = await makeLog()
    await seedToolResult(log, 30_000)
    await pruneLongToolResults(log)
    const 原文 = 工具内容(log)

    const restored = await EventLog.restore(log.file)
    expect(工具内容(restored)).toBe(原文)
    expect(restored.state.toolCalls.get('c1')?.clipped).toEqual({
      headChars: PRUNE_HEAD_CHARS,
      tailChars: PRUNE_TAIL_CHARS,
      originalChars: 30_002,
    })
  })

  it('★ 再试一次是 no-op（候选已裁完 ⇒ 一个事件都不写）', async () => {
    const log = await makeLog()
    await seedToolResult(log, 30_000)
    await pruneLongToolResults(log)
    const 前 = log.snapshot().length
    const r = await pruneLongToolResults(log)
    expect(r.committed).toBe(false)
    expect(r.reason).toBe('no-reclaim')
    expect(log.snapshot().length).toBe(前)
  })
})

describe('过闸才提交（回收不够就什么都不写）', () => {
  it('★ 回收低于地板 ⇒ 不提交、无事件（不为了几个 token 炸热前缀）', async () => {
    const log = await makeLog()
    // 9000 字符 ≈ 2.2k token；裁后只剩 5k 字符 ≈ 1.2k token ⇒ 回收 ~1k token < 2k 地板
    await seedToolResult(log, 9_000)
    const 前 = log.snapshot().length
    const r = await pruneLongToolResults(log, { force: false })
    expect(r.committed).toBe(false)
    expect(r.reason).toBe('below-reclaim-floor')
    expect(log.snapshot().length, '零成本路径拒绝时不留裁决事件（没有已付成本要交代）').toBe(前)
    expect(工具内容(log), '拒绝 ⇒ 投影保持原样').not.toContain('已裁剪')
  })

  it('★ force（撞窗口 400 / 溢出恢复）⇒ 地板放行', async () => {
    const log = await makeLog()
    await seedToolResult(log, 9_000)
    const r = await pruneLongToolResults(log, { force: true })
    expect(r.committed).toBe(true)
    expect(工具内容(log)).toContain('已裁剪')
  })
})

describe('与摘要的先后：够用就不摘要（summarize 零调用）', () => {
  it('★ 30k 旧 tool result：compactSession 先裁剪并提交，摘要回调一次都没调', async () => {
    const log = await makeLog()
    await seedToolResult(log, 30_000)
    const summarize = vi.fn(async () => '摘要正文')

    const verdict = await compactSession(log, { keepMessages: 8, summarize })

    expect(verdict.committed, '裁剪已提交').toBe(true)
    expect(summarize, '够用就不摘要').not.toHaveBeenCalled()
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('compaction/prune')
    expect(types, '没有 compaction/summary').not.toContain('compaction/summary')
  })

  it('★ 裁剪后仍要摘要时：第二次调用走摘要路径（候选已空，不会死循环）', async () => {
    const log = await makeLog()
    await seedToolResult(log, 30_000)
    // 多轮历史撑出足够大，使摘要仍有收益
    for (let i = 0; i < 10; i += 1) {
      await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, type: 'message/user', content: `追问${i}` } as SessionEvent)
      await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, type: 'message/assistant', content: [{ type: 'text', text: 'x'.repeat(2_000) }] } as SessionEvent)
    }
    const summarize = vi.fn(async () => '摘要正文')

    const 第一次 = await compactSession(log, { keepMessages: 2, summarize })
    expect(第一次.committed).toBe(true)
    expect(summarize, '第一轮先裁').not.toHaveBeenCalled()

    const 第二次 = await compactSession(log, { keepMessages: 2, summarize, force: true })
    expect(第二次.committed, '第二轮走摘要').toBe(true)
    expect(summarize, '这次才摘要').toHaveBeenCalledTimes(1)
    expect(log.snapshot().map((e) => e.type)).toContain('compaction/summary')
  })
})
