import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createSessionReadTool } from '../../src/agent/tools/session-read.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * `session_read`（`P0-5`，spec/session-search.md 演进）：**按 seq 读回会话原始事件**。
 *
 * 判据：①读过的事件与日志里的**逐字相同**（JSON 解析后深比较）；②只认文件名（目录构造注入，
 * LLM 拿不到路径）；③预算/页大小用尽时**如实给出续读点**（不静默截、不原地打转）。
 */

const TS = '2026-11-19T00:00:00.000Z'
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function makeSessionsDir(): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sread-'))
  dirs.push(dir)
  const file = join(dir, 's-1.jsonl')
  const log = await EventLog.create(file)
  await log.append({ sessionId: 's1', seq: 1, ts: TS, type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: TS, type: 'message/user', content: '跑构建' })
  await log.append({
    sessionId: 's1', seq: 3, ts: TS, type: 'message/assistant',
    content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'make' } }],
  })
  await log.append({ sessionId: 's1', seq: 4, ts: TS, type: 'tool/result', toolCallId: 'c1', output: `HEAD-${'x'.repeat(9_000)}-TAIL` })
  for (let i = 5; i <= 14; i += 1) {
    await log.append({ sessionId: 's1', seq: i, ts: TS, type: 'message/user', content: `问题${i}` })
  }
  return { dir, file }
}

/** 解析输出里的 `#seq {json}` 行（工具输出可能带首尾说明行）。 */
function 解析事件行(output: string): { seq: number; event: SessionEvent }[] {
  const out: { seq: number; event: SessionEvent }[] = []
  for (const line of output.split('\n')) {
    const m = /^#(\d+) (.+)$/.exec(line.trimEnd())
    if (m === null) continue
    out.push({ seq: Number(m[1]), event: JSON.parse(m[2]!) as SessionEvent })
  }
  return out
}

describe('session_read：按 seq 读回原始事件', () => {
  it('★ 缺省读**当前会话**，读回的每条与日志逐字相同（JSON 深比较）', async () => {
    const { dir, file } = await makeSessionsDir()
    const tool = createSessionReadTool(dir, { currentFile: () => file })
    const out = await tool.run({ from_seq: 1, to_seq: 3 })
    expect(out.kind).toBe('success')
    const 事件 = 解析事件行(String(out.kind === 'success' ? out.output : ''))
    expect(事件.map((x) => x.seq)).toEqual([1, 2, 3])
    const 真相 = (await EventLog.restore(file)).snapshot()
    for (const { seq, event } of 事件) {
      expect(event, `#${seq} 必须与日志事件逐字相同`).toEqual(真相.find((e) => e.seq === seq))
    }
  })

  it('★ 显式 session（基名，可省 .jsonl）；读出 40k 级的工具结果整段', async () => {
    const { dir } = await makeSessionsDir()
    const tool = createSessionReadTool(dir)
    const out = await tool.run({ session: 's-1', from_seq: 4, to_seq: 4, max_chars: 16_000 })
    expect(out.kind).toBe('success')
    const 文本 = String(out.kind === 'success' ? out.output : '')
    const 事件 = 解析事件行(文本)
    expect(事件).toHaveLength(1)
    const e = 事件[0]!.event
    expect(e.type === 'tool/result' ? String(e.output).startsWith('HEAD-') : false).toBe(true)
    // 单条 9k+ 事件在 16k 预算内 ⇒ 原样（与「截断」分支区分得开）
    expect(文本).not.toContain('本条事件超过本次预算')
  })

  it('★ 路径穿越/非会话文件名一律拒（目录由构造注入，LLM 拿不到路径）', async () => {
    const { dir } = await makeSessionsDir()
    const tool = createSessionReadTool(dir)
    for (const 坏 of ['../evil.jsonl', '/etc/passwd', '..', 'a/b.jsonl']) {
      const r = await tool.run({ session: 坏, from_seq: 1 })
      expect(r.kind, `应拒：${坏}`).toBe('error')
    }
    expect(JSON.stringify(tool.parameters)).not.toContain(dir)
  })

  it('★ 找不到会话 / 没有当前会话 / 区间空 ⇒ 都是可读的 error/说明（不抛）', async () => {
    const { dir } = await makeSessionsDir()
    expect((await createSessionReadTool(dir).run({ session: 'nope.jsonl', from_seq: 1 })).kind).toBe('error')
    expect((await createSessionReadTool(dir).run({ from_seq: 1 })).kind).toBe('error')
    const 空 = await createSessionReadTool(dir, { currentFile: () => join(dir, 's-1.jsonl') }).run({ from_seq: 100, to_seq: 120 })
    expect(空.kind).toBe('success')
    expect(String(空.kind === 'success' ? 空.output : '')).toContain('最大 seq')
  })

  it('★ 预算用尽 ⇒ 给出续读点（from_seq=…），续读能接上、不重复', async () => {
    const { dir, file } = await makeSessionsDir()
    const tool = createSessionReadTool(dir, { currentFile: () => file })
    const 第一段 = await tool.run({ from_seq: 5, to_seq: 14, max_chars: 500 })
    const 文本 = String(第一段.kind === 'success' ? 第一段.output : '')
    const m = /续读用 from_seq=(\d+)/.exec(文本)
    expect(m, `预算不足时应给续读点；实际：${文本.slice(0, 200)}`).not.toBeNull()
    const 下一 = await tool.run({ from_seq: Number(m![1]), to_seq: 14, max_chars: 500 })
    const 下一事件 = 解析事件行(String(下一.kind === 'success' ? 下一.output : ''))
    expect(下一事件[0]?.seq).toBe(Number(m![1]))
  })

  it('★ 单条就超预算：返回非空 + 如实标「已截断」，不静默返回空、不原地打转', async () => {
    const { dir, file } = await makeSessionsDir()
    const tool = createSessionReadTool(dir, { currentFile: () => file })
    const out = await tool.run({ from_seq: 4, to_seq: 4, max_chars: 500 })
    const 文本 = String(out.kind === 'success' ? out.output : '')
    expect(文本).toContain('本条事件超过本次预算，已截断')
    expect(文本).toContain('该 seq 单条')
  })

  it('缺 from_seq / 非法 to_seq ⇒ error（工具错误是结果，不抛）', async () => {
    const { dir, file } = await makeSessionsDir()
    const tool = createSessionReadTool(dir, { currentFile: () => file })
    expect(await tool.run({})).toMatchObject({ kind: 'error' })
    expect(await tool.run({ from_seq: 5, to_seq: 3 })).toMatchObject({ kind: 'error' })
  })
})
