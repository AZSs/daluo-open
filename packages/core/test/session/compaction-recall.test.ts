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
