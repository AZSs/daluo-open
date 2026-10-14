import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { compactSession } from '../../src/session/compaction.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 压缩**降级路径主动披露**（`TODO.md` 的 `G1-43`）。
 *
 * 缺陷对象：LLM 摘要**不可用**（回调抛错 / 返回空）时，`compactSession` **静默**回落规则摘要
 * —— 用户与日志都看不出「这次的摘要其实是首尾截断，不是语义摘要」。规则摘要本身是对的兜底
 * （摘要绝不能成为会话新故障点，见 `spec/compaction.md` 演进），但**兜底必须留痕**：
 * ① 事件里记 `summarySource`（可审计的事实）；② 真降级时**出声**（本仓「降级 + 出声」纪律，
 * 与 `side-channel` 同款），且**正常路径（本来就没给 LLM 摘要）不许出声**——否则噪音会淹没真信号。
 */

const dirs: string[] = []
async function tempLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cpsrc-'))
  dirs.push(dir)
  return EventLog.create(join(dir, 's.jsonl'))
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 种一段够大的历史（过 reclaim 闸，保证真的提交压缩）。 */
async function seed(log: EventLog, turns = 40, width = 400): Promise<void> {
  let seq = 0
  const push = async (event: Record<string, unknown>): Promise<void> => {
    seq += 1
    await log.append({ sessionId: 's1', seq, ts: '2026-10-14T00:00:00.000Z', ...event } as SessionEvent)
  }
  await push({ type: 'session/created' })
  for (let i = 0; i < turns; i += 1) {
    await push({ type: 'message/user', content: `问${i}:${'u'.repeat(width)}` })
    await push({ type: 'message/assistant', content: [{ type: 'text', text: `答${i}:${'a'.repeat(width)}` }] })
  }
}

/** 最后一次提交的压缩事件。 */
function 摘要事件(log: EventLog): { summarySource?: string; summary: string } | undefined {
  return log.snapshot().filter((e) => e.type === 'compaction/summary').at(-1) as { summarySource?: string; summary: string } | undefined
}

describe('压缩降级路径主动披露（G1-43）', () => {
  it('★ 显式 summary ⇒ 记 `explicit`，且**不出声**（调用方自己给的，不是降级）', async () => {
    const log = await tempLog()
    await seed(log)
    const 出声: string[] = []
    const verdict = await compactSession(log, { keepMessages: 1, summary: '短摘要', warn: (m) => 出声.push(m) })
    expect(verdict.committed).toBe(true)
    expect(摘要事件(log)?.summarySource).toBe('explicit')
    expect(出声).toEqual([])
  })

  it('★ LLM 摘要成功 ⇒ 记 `llm`，且不出声', async () => {
    const log = await tempLog()
    await seed(log)
    const 出声: string[] = []
    await compactSession(log, { keepMessages: 1, summarize: async () => '模型写的摘要', warn: (m) => 出声.push(m) })
    expect(摘要事件(log)?.summarySource).toBe('llm')
    expect(摘要事件(log)?.summary).toBe('模型写的摘要')
    expect(出声).toEqual([])
  })

  it('★ LLM 摘要**抛错** ⇒ 回落规则摘要：记 `rule` + **出声一条**（含原因）', async () => {
    const log = await tempLog()
    await seed(log)
    const 出声: string[] = []
    await compactSession(log, {
      keepMessages: 1,
      summarize: async () => { throw new Error('provider 不支持摘要') },
      warn: (m) => 出声.push(m),
    })
    expect(摘要事件(log)?.summarySource).toBe('rule-degraded')
    expect(出声.length, '降级必须出声').toBe(1)
    expect(出声[0]).toContain('provider 不支持摘要')
    expect(出声[0], '出声要说明「这是降级」').toContain('降级')
  })

  it('★ LLM 摘要**返回空串** ⇒ 同样记 `rule` + 出声（空不是可用摘要）', async () => {
    const log = await tempLog()
    await seed(log)
    const 出声: string[] = []
    await compactSession(log, { keepMessages: 1, summarize: async () => '', warn: (m) => 出声.push(m) })
    expect(摘要事件(log)?.summarySource).toBe('rule-degraded')
    expect(出声.length).toBe(1)
    expect(出声[0]).toContain('空')
  })

  it('★ **没给** LLM 摘要（默认规则摘要）⇒ 记 `rule` 但**不出声**（正常路径不是降级，别造噪音）', async () => {
    const log = await tempLog()
    await seed(log)
    const 出声: string[] = []
    await compactSession(log, { keepMessages: 1, warn: (m) => 出声.push(m) })
    expect(摘要事件(log)?.summarySource).toBe('rule')
    expect(出声).toEqual([])
  })

  it('★ 旧日志照读：没有 `summarySource` 的压缩事件不改语义（零迁移）', async () => {
    const log = await tempLog()
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-10-14T00:00:00.000Z', type: 'session/created' } as SessionEvent)
    await log.append({
      sessionId: 's1', seq: 2, ts: '2026-10-14T00:00:00.000Z', type: 'compaction/summary',
      summary: '老摘要', keepMessages: 0, shadowedToolCallIds: [],
    } as SessionEvent)
    expect(log.state.messages.map((m) => m.role)).toEqual(['assistant'])
    expect(JSON.stringify(log.state.messages[0]?.content)).toContain('老摘要')
  })
})
