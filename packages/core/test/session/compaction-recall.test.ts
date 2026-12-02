import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { createSessionReadTool } from '../../src/agent/tools/session-read.ts'
import { createSessionSearchTool } from '../../src/agent/tools/session-search.ts'
import { SESSION_READ, SESSION_SEARCH } from '../../src/agent/tools/names.ts'
import { compactSession } from '../../src/session/compaction.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { emptySession, foldEvent, foldSession, type FoldedSession } from '../../src/session/fold.ts'
import { pruneLongToolResults } from '../../src/session/prune-tools.ts'
import { searchSessions } from '../../src/session/search.ts'
import { foldedNote } from '../../src/session/summary-mark.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * **折叠/裁剪后按指针对回原文**（`P0-5`，spec/session-search.md 演进）。
 *
 * 完整链路一条判据走完：`compaction/prune` 把旧工具输出裁掉 → 模型看不到 → `session_search`
 * 按关键词命中拿到 `file#seq` → `session_read` 按**同一个 seq** 把事件原文取回，且**逐字节等于日志原事件**。
 * 这同时修掉 `summary-mark.ts` 此前「用 session_search 找回」的过度承诺（检索面当时不含 tool result）。
 */

const SID = 's1'
const TS = '2026-11-19T00:00:00.000Z'
const NEEDLE = 'NEEDLE-4F2A'
const 原始输出 = `HEAD-${'A'.repeat(5_000)}-${NEEDLE}-${'B'.repeat(5_000)}-TAIL`

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function makeSessionsDir(): Promise<{ dir: string; file: string; log: EventLog }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-recall-'))
  dirs.push(dir)
  const file = join(dir, 's-recall.jsonl')
  const log = await EventLog.create(file)
  const 追加 = async (e: Record<string, unknown>): Promise<void> => {
    await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, ...e } as SessionEvent)
  }
  await 追加({ type: 'session/created' })
  await 追加({ type: 'message/user', content: '跑构建' })
  await 追加({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'make' } }] })
  await 追加({ type: 'tool/result', toolCallId: 'c1', output: 原始输出 })
  // 最后一条 assistant（无 tool-call）：让 c1 不再是「当前这一步」⇒ 分级收理会裁它
  await 追加({ type: 'message/assistant', content: [{ type: 'text', text: '构建完成' }] })
  return { dir, file, log }
}

describe('折叠/裁剪后按指针对回原文（P0-5）', () => {
  it('★ 裁剪 → 投影里没有暗号 → session_search 命中 file#seq → session_read 取回**逐字节相同**的原文', async () => {
    const { dir, file, log } = await makeSessionsDir()

    // ① 分级回收把它裁掉（原文不动，投影变有损视图）
    const r = await pruneLongToolResults(log, { force: true })
    expect(r.committed).toBe(true)
    const 投影 = JSON.stringify(foldToLlmMessages(log.state))
    expect(投影).toContain('已裁剪')
    expect(投影, '投影里已看不到中间那段').not.toContain(NEEDLE)
    // 裁剪标记给出**可执行**的回查手段（不是一句「原文还在」）
    expect(投影).toContain(SESSION_SEARCH)
    expect(投影).toContain(SESSION_READ)

    // ② 检索命中工具输出：拿到 file#seq 指针
    const { hits } = await searchSessions({ dir, query: NEEDLE })
    const 命中 = hits.find((h) => h.role === 'tool' && h.file === 's-recall.jsonl')
    expect(命中, '被裁掉的工具输出应能检索到（检索面含 tool/result）').toBeDefined()
    expect(命中!.seq, '指针就是那条 tool/result 事件的 seq').toBe(4)

    // ③ 按同一个 seq 读回原文：逐字节等于日志原事件
    const read = createSessionReadTool(dir, { currentFile: () => file })
    const out = await read.run({ from_seq: 命中!.seq, to_seq: 命中!.seq })
    expect(out.kind).toBe('success')
    const 文本 = String(out.kind === 'success' ? out.output : '')
    const 行 = 文本.split('\n').find((l) => l.startsWith(`#${命中!.seq} `))
    expect(行).toBeDefined()
    const 事件 = JSON.parse(行!.slice(`#${命中!.seq} `.length)) as SessionEvent
    expect(事件.type).toBe('tool/result')
    expect(事件.type === 'tool/result' ? 事件.output : undefined, '取回的原文与原始事件逐字节相同').toBe(原始输出)
    // 交叉核对：与日志真相里的那条事件完全一致
    const 真相 = log.snapshot().find((e) => e.seq === 命中!.seq)
    expect(事件).toEqual(真相)
  })

  it('★ session_search 工具也能把两个指针工具串起来（描述 + 输出都是可执行的）', async () => {
    const { dir, log } = await makeSessionsDir()
    await pruneLongToolResults(log, { force: true })
    const tool = createSessionSearchTool(dir)
    const out = await tool.run({ query: NEEDLE })
    const 文本 = String(out.kind === 'success' ? out.output : '')
    expect(文本).toContain('s-recall.jsonl#4')
    expect(String(tool.description)).toContain(SESSION_READ)
  })

  it('★ 摘要边界行同样给两个工具（折叠不是丢：检索回、按 seq 读回）', () => {
    const 文本 = foldedNote(3)
    expect(文本).toContain(SESSION_SEARCH)
    expect(文本).toContain(SESSION_READ)
    expect(文本).toContain('工具输出')
  })

  it('★ 真压缩后投影里的边界行带 session_read（旧断言只钉了 session_search）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-recall2-'))
    dirs.push(dir)
    const file = join(dir, 's2.jsonl')
    const log = await EventLog.create(file)
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, ...e } as SessionEvent)
    }
    await 追加({ type: 'session/created' })
    for (let i = 0; i < 10; i += 1) {
      await 追加({ type: 'message/user', content: `问题${i}` })
      await 追加({ type: 'message/assistant', content: [{ type: 'text', text: 'x'.repeat(1_500) }] })
    }
    const verdict = await compactSession(log, { keepMessages: 2, summary: '摘要正文', force: true })
    expect(verdict.committed).toBe(true)
    const 文本 = JSON.stringify(foldToLlmMessages(log.state))
    expect(文本).toContain('本次折叠了')
    expect(文本).toContain(SESSION_READ)
  })
})

/** 从投影首条（压缩摘要）取纯文本。 */
function 摘要文本(state: FoldedSession): string {
  const 首条 = state.messages[0]
  if (首条 === undefined || 首条.role !== 'assistant') throw new Error('投影首条不是压缩摘要')
  return 首条.content.map((p) => (p.type === 'text' ? p.text : '')).join('')
}

/** 摘要里的 `seq a..b`（判据：折叠起点→终点）。 */
function 折叠区间(文本: string): { from: number; to: number } {
  const m = /seq (\d+)\.\.(\d+)/.exec(文本)
  expect(m, `摘要里应有 seq a..b：${文本}`).not.toBeNull()
  return { from: Number(m![1]), to: Number(m![2]) }
}

/** 种 N 轮 user/assistant（消息事件 seq = 2..2N+1；seq 1 是 session/created）。 */
async function makePairsLog(pairs: number): Promise<{ dir: string; file: string; log: EventLog }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-seq-'))
  dirs.push(dir)
  const file = join(dir, 's-seq.jsonl')
  const log = await EventLog.create(file)
  const 追加 = async (e: Record<string, unknown>): Promise<void> => {
    await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, ...e } as SessionEvent)
  }
  await 追加({ type: 'session/created' })
  for (let i = 0; i < pairs; i += 1) {
    await 追加({ type: 'message/user', content: `问题${i}` })
    // 每条足够长：折叠掉的历史必须真的比摘要 + 保留窗口大，reclaim 闸才会提交（即使是 force）
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `答复${i} ${'x'.repeat(1_500)}` }] })
  }
  return { dir, file, log }
}

/**
 * `V-01`：压缩摘要给出**被折叠事件的 seq 区间**（spec/compaction.md 演进「折叠边界给 seq 区间」）。
 *
 * 判据对齐 TODO.md 的 V-01：① 区间与实际折叠范围一致；② 按区间能逐字读回原文；
 * ③ 多次压缩每层各给自己那一段（不串）；④ 老日志重放后再压仍正确。
 * 区间是**纯函数**：每条投影消息带来源事件 seq（`SessionMessage.seq`），fold 从被折叠的消息算 min/max——
 * 不新增存储、不改 `SessionEvent` schema ⇒ 老日志重放同样算得出。
 */
describe('压缩摘要给出被折叠事件的 seq 区间（V-01）', () => {
  it('[AC-1] 真压缩后摘要含 seq a..b，且恰好等于被折叠消息的事件范围', async () => {
    const { log } = await makePairsLog(5) // 消息事件 seq 2..11
    const verdict = await compactSession(log, { keepMessages: 2, summary: '摘要正文', force: true })
    expect(verdict.committed).toBe(true)

    const 文本 = 摘要文本(log.state)
    expect(文本, '摘要把折叠范围给出来，模型不必先检索').toContain('seq 2..9')
    expect(折叠区间(文本)).toEqual({ from: 2, to: 9 }) // 5 轮保留最后 2 条 ⇒ 折叠 seq 2..9
    // 保留窗口（最后 2 条）的事件 seq 在区间之外——区间没把没折的算进去
    expect(log.state.messages.slice(1).map((m) => m.seq)).toEqual([10, 11])
    expect(log.state.messages).toHaveLength(3) // 摘要 + 2 条保留
  })

  it('[AC-2] 按摘要给的 from_seq/to_seq 用 session_read 逐字读回被折叠的原始事件', async () => {
    const { dir, file, log } = await makePairsLog(5)
    await compactSession(log, { keepMessages: 2, summary: '摘要正文', force: true })
    const { from, to } = 折叠区间(摘要文本(log.state))

    const read = createSessionReadTool(dir, { currentFile: () => file })
    const out = await read.run({ from_seq: from, to_seq: to })
    expect(out.kind).toBe('success')
    const 文本 = String(out.kind === 'success' ? out.output : '')
    const 行s = 文本.split('\n').filter((l) => /^#\d+ /.test(l))
    expect(行s, '区间内的每条事件都读得回').toHaveLength(to - from + 1)

    const 真相 = log.snapshot().filter((e) => e.seq >= from && e.seq <= to)
    expect(真相.length).toBeGreaterThan(0)
    for (const 事件 of 真相) {
      const 行 = 行s.find((l) => l.startsWith(`#${事件.seq} `))
      expect(行, `缺 #${事件.seq}`).toBeDefined()
      expect(JSON.parse(行!.slice(`#${事件.seq} `.length))).toEqual(事件) // 逐字节 = 日志真相
    }
  })

  it('[AC-3] 两次压缩：每层边界各给自己那一段（不串）', async () => {
    const { log } = await makePairsLog(5)
    await compactSession(log, { keepMessages: 2, summary: '第一段摘要', force: true })
    expect(折叠区间(摘要文本(log.state)), '第一层折 seq 2..9').toEqual({ from: 2, to: 9 })

    // 追加 3 轮：seq 14..19（12=第一条摘要、13=裁决留痕）
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, ...e } as SessionEvent)
    }
    for (let i = 5; i < 8; i += 1) {
      await 追加({ type: 'message/user', content: `问题${i}` })
      await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `答复${i} ${'x'.repeat(1_500)}` }] })
    }
    await compactSession(log, { keepMessages: 2, summary: '第二段摘要', force: true })

    // 第二层折掉 [摘要(12), 消息 10/11, 14..17] ⇒ min=10、max=17（不是第一层的 2..9）
    expect(折叠区间(摘要文本(log.state))).toEqual({ from: 10, to: 17 })
    expect(摘要文本(log.state), '两层不串').not.toContain('seq 2..9')

    // 折到第一层边界（只重放 seq ≤ 12）应仍读出第一层那一段——每层由当时的投影自己算
    const 首层 = foldSession(log.snapshot().filter((e) => e.seq <= 12))
    expect(折叠区间(摘要文本(首层))).toEqual({ from: 2, to: 9 })
  })

  it('[AC-4] 老日志从磁盘重放后再压：区间仍由事件派生、正确', async () => {
    const { file, log } = await makePairsLog(5)
    await compactSession(log, { keepMessages: 2, summary: '摘要正文', force: true })
    const 首层区间 = 折叠区间(摘要文本(log.state))
    expect(首层区间).toEqual({ from: 2, to: 9 })

    // 进程内状态全丢，只从 JSONL 重放：区间一模一样（不依赖任何新存储）
    const 重放 = await EventLog.restore(file)
    expect(折叠区间(摘要文本(重放.state))).toEqual(首层区间)

    // 重放态上继续追加、再压一层：新区间基于重放出来的 seq
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await 重放.append({ sessionId: SID, seq: 重放.nextSeq(), ts: TS, ...e } as SessionEvent)
    }
    for (let i = 5; i < 8; i += 1) {
      await 追加({ type: 'message/user', content: `问题${i}` })
      await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `答复${i} ${'x'.repeat(1_500)}` }] })
    }
    await compactSession(重放, { keepMessages: 2, summary: '第二段摘要', force: true })
    expect(折叠区间(摘要文本(重放.state))).toEqual({ from: 10, to: 17 })
  })

  it('[AC-5] 被折前缀末条是 tool-call 时，它的 tool/result 也落在区间内（else 被删了却读不到）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-seq-tool-'))
    dirs.push(dir)
    const file = join(dir, 's-tool.jsonl')
    const log = await EventLog.create(file)
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, ...e } as SessionEvent)
    }
    await 追加({ type: 'session/created' }) // #1
    await 追加({ type: 'message/user', content: '跑构建' }) // #2
    await 追加({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'make' } }] }) // #3
    await 追加({ type: 'tool/result', toolCallId: 'c1', output: `OUT-${'y'.repeat(4_000)}` }) // #4
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: '完成' }] }) // #5（保留）

    const verdict = await compactSession(log, { keepMessages: 1, summary: '摘要正文', force: true })
    expect(verdict.committed).toBe(true)
    expect(log.state.toolCalls.has('c1'), '这次调用被折掉了（结果已从投影消失）').toBe(false)
    // 区间右界 = 首条保留消息 #5 的前一条 ⇒ #4（被折掉的 tool/result）包含在内
    expect(折叠区间(摘要文本(log.state))).toEqual({ from: 2, to: 4 })

    const read = createSessionReadTool(dir, { currentFile: () => file })
    const out = await read.run({ from_seq: 2, to_seq: 4 })
    expect(out.kind).toBe('success')
    const 文本 = String(out.kind === 'success' ? out.output : '')
    const 行 = 文本.split('\n').find((l) => l.startsWith('#4 '))
    expect(行, '按摘要区间读得到被折的 tool/result #4').toBeDefined()
    const 事件 = JSON.parse(行!.slice('#4 '.length)) as SessionEvent
    expect(事件.type).toBe('tool/result')
  })

  it('[AC-6] 被折前缀含 context/injected 块时区间仍正确（该块也带来源 seq）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-seq-ctx-'))
    dirs.push(dir)
    const file = join(dir, 's-ctx.jsonl')
    const log = await EventLog.create(file)
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, ...e } as SessionEvent)
    }
    await 追加({ type: 'session/created' }) // #1
    await 追加({ type: 'context/injected', content: '[context:date] 2026-11-29' }) // #2
    await 追加({ type: 'message/user', content: '问题0' }) // #3
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `答复0 ${'x'.repeat(2_500)}` }] }) // #4
    await 追加({ type: 'message/user', content: '问题1' }) // #5（保留）
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `答复1 ${'x'.repeat(1_500)}` }] }) // #6（保留）

    const verdict = await compactSession(log, { keepMessages: 2, summary: '摘要正文', force: true })
    expect(verdict.committed).toBe(true)
    expect(折叠区间(摘要文本(log.state))).toEqual({ from: 2, to: 4 })
  })

  it('[AC-7] 被折前缀含 session/branch-summary 消息时区间仍正确（该消息也带来源 seq）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-seq-branch-'))
    dirs.push(dir)
    const file = join(dir, 's-branch.jsonl')
    const log = await EventLog.create(file)
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, ...e } as SessionEvent)
    }
    await 追加({ type: 'session/created' }) // #1
    await 追加({ type: 'message/user', content: '问' }) // #2
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `答 ${'x'.repeat(2_500)}` }] }) // #3
    await 追加({
      type: 'session/branch-summary', summary: '另一条路：第二问/第二答',
      abandoned: { sessionId: 's-src', file: 's-src.jsonl', fromSeq: 3 },
    }) // #4
    await 追加({ type: 'message/user', content: '新问' }) // #5（保留）
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `新答 ${'x'.repeat(1_500)}` }] }) // #6（保留）

    const verdict = await compactSession(log, { keepMessages: 2, summary: '摘要正文', force: true })
    expect(verdict.committed).toBe(true)
    expect(折叠区间(摘要文本(log.state))).toEqual({ from: 2, to: 4 })
  })

  it('[AC-8] 刚压完紧接再压（不追加消息）：被折的摘要消息自身 seq 取自 compaction/summary 事件', async () => {
    const { log } = await makePairsLog(3) // 消息事件 #2..#7
    await compactSession(log, { keepMessages: 2, summary: 'A'.repeat(1_000), force: true }) // 摘要 #8
    expect(log.state.messages[0]?.seq, '摘要投影消息的 seq = compaction/summary 的 seq').toBe(8)

    await compactSession(log, { keepMessages: 1, summary: '第二段摘要', force: true }) // 摘要 #10
    expect(log.state.messages[0]?.seq).toBe(10)
    // 第二层折掉 [摘要 #8, 消息 #6] ⇒ from=min(8,6)=6，右界=保留 #7 的前一条=6，
    // 被折的摘要事件 #8 不能被漏掉 ⇒ 取大值 8
    expect(折叠区间(摘要文本(log.state))).toEqual({ from: 6, to: 8 })
  })

  it('[AC-9] keepMessages=0（全折叠）时区间落到摘要事件前一条（含夹着的元数据事件）', async () => {
    const { log } = await makePairsLog(3) // 消息事件 #2..#7
    await log.append({ sessionId: SID, seq: log.nextSeq(), ts: TS, type: 'todo/update', todos: [{ id: 'a', content: '待办', status: 'pending' }] } as SessionEvent) // #8
    const verdict = await compactSession(log, { keepMessages: 0, summary: '全折叠', force: true }) // 摘要 #9
    expect(verdict.committed).toBe(true)
    expect(折叠区间(摘要文本(log.state)), '全折叠 ⇒ 右界 = 摘要事件 #9 的前一条 #8').toEqual({ from: 2, to: 8 })
  })

  it('[AC-10] 投影消息缺 seq（SDK 手搓）⇒ 走降级措辞，不给错坐标', () => {
    const 手搓: FoldedSession = {
      ...emptySession(),
      messages: [
        { role: 'user', content: '手搓一' },
        { role: 'assistant', content: [{ type: 'text', text: '手搓二' }] },
      ],
    }
    const after = foldEvent(手搓, {
      sessionId: SID, seq: 10, ts: TS, type: 'compaction/summary',
      summary: '摘要正文', keepMessages: 0, shadowedToolCallIds: [],
    } as SessionEvent)
    const 文本 = 摘要文本(after)
    expect(文本).toContain('本次折叠了 2 条消息')
    expect(文本).toContain('原文仍在本会话日志里')
    expect(文本, '缺 seq ⇒ 不写 seq 区间').not.toMatch(/seq \d+\.\.\d+/)
    expect(文本, '也不给 from_seq/to_seq').not.toContain('from_seq=')
  })
})
