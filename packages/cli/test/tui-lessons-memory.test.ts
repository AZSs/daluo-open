import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { MemoryLog } from '@daluo/memory'
import type { LessonCandidate } from '@daluo/core/internal'
import { 教训记忆Key, 教训记忆载荷, 写入教训记忆 } from '../src/tui/lessons-memory.ts'

/**
 * **采纳教训 → 长期记忆**（`P2`，spec/tui.md 演进「教训闭环进记忆库」）。
 *
 * 判据：①载荷确定（key 由签名派生、正文是可执行做法、condition=触发场景、evidence 指回会话#seq）；
 * ②`source:'consolidation'` + 会话来源（准入闸要求）；③**同 cue 不重复写**（第二次采纳不变记忆、
 * 不追加事件）；④人格隔离沿用记忆库既有判据。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})
async function makeStore(): Promise<MemoryLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lesson-mem-'))
  dirs.push(dir)
  return MemoryLog.restore(join(dir, 'memory.jsonl'))
}
const 候选 = (覆盖: Partial<LessonCandidate> = {}): LessonCandidate => ({
  cue: '要 edit 一个没读过的文件',
  lesson: '先 `read_file` 它再 edit',
  count: 12,
  sessions: 2,
  kind: 'order',
  signature: 'edit 需先 read_file：<路径>',
  evidence: [{ file: 's-1.jsonl', seq: 170, tool: 'edit', error: 'edit 需先 read_file：/p/a.ts' }],
  ...覆盖,
})

describe('教训记忆载荷（纯函数）', () => {
  it('★ key 由签名派生（稳定）；正文是做法、condition 是触发场景、evidence 指回会话#seq', () => {
    const 条 = 候选()
    expect(教训记忆Key(条.signature)).toBe(教训记忆Key(条.signature))
    expect(教训记忆Key(条.signature), '不同签名不同 key').not.toBe(教训记忆Key('别的签名'))
    const 载荷 = 教训记忆载荷(条)
    expect(载荷.key).toMatch(/^lesson-[0-9a-f]{12}$/)
    expect(载荷.content, '正文要带可执行做法').toContain('先 `read_file` 它再 edit')
    expect(载荷.content).toContain('12 次')
    expect(载荷.condition).toBe(条.cue)
    expect(载荷.evidence).toEqual([{ id: 's-1.jsonl#170', quote: 'edit 需先 read_file：/p/a.ts' }])
  })
})

describe('写入教训记忆（真 MemoryLog）', () => {
  it('★ 首次写入 ⇒ source=consolidation + 会话来源 + condition/evidence；daluo memory show 可见', async () => {
    const store = await makeStore()
    const r = await 写入教训记忆(store, 候选(), { sessionId: 's1' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.已存在).toBe(false)
    const fact = store.state.facts.get(r.key)!
    expect(fact.source).toBe('consolidation')
    expect(fact.memoryType).toBe('feedback')
    expect(fact.origin).toEqual({ kind: 'session', sessionId: 's1', seq: 1 })
    expect(fact.condition).toBe(候选().cue)
    expect(fact.evidence?.[0]?.id).toBe('s-1.jsonl#170')
    // `daluo memory show` 读的就是这份投影（recall 能查到 = show 能看见）
    expect(store.recall('read_file').some((f) => f.key === r.key)).toBe(true)
  })

  it('★ 同 cue 不重复写：第二次采纳 ⇒ 已存在、不追加事件、条目仍一条', async () => {
    const store = await makeStore()
    const 第一次 = await 写入教训记忆(store, 候选(), { sessionId: 's1' })
    expect(第一次.ok).toBe(true)
    const 事件数 = store.snapshot().length
    const 第二次 = await 写入教训记忆(store, 候选({ count: 13 }), { sessionId: 's1' })
    expect(第二次.ok).toBe(true)
    if (!第二次.ok) return
    expect(第二次.已存在).toBe(true)
    expect(第二次.回执).toContain('没有重复写')
    expect(store.snapshot().length, '重复采纳不追加事件').toBe(事件数)
  })

  it('受人格隔离（沿用记忆库既有判据）：他人格的同 key 写入被拒并如实返回', async () => {
    const store = await makeStore()
    expect((await 写入教训记忆(store, 候选(), { sessionId: 's1', persona: 'a' })).ok).toBe(true)
    const r = await 写入教训记忆(store, 候选({ count: 99 }), { sessionId: 's1', persona: 'b' })
    // 同 key 已属人格 a ⇒ remember 拒（人格记忆隔离），编排层拿到 ok:false 并如实报告
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('人格')
  })
})
