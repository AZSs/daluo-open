import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { forkSession } from '../../src/session/lifecycle.ts'
import { branchSummaryText } from '../../src/session/branch-summary.ts'
import { SESSION_EVENT_TYPES, SessionEvent } from '../../src/session/event/schema.ts'
import type { SessionEvent as SessionEventType } from '../../src/session/event/schema.ts'

/**
 * 分支摘要（spec: spec/session-tree.md 决策 2）——fork 时把**被放弃路径**带进新会话。
 * 「回退不是删除」：源在切割点之后走的那段（另一条路）以摘要进入新分支，新分支不失上下文。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-branch-summary-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const TS = '2026-10-08T00:00:00.000Z'

/** 造 5 事件源（created + 两轮 user/assistant），返回日志。 */
async function seedSource(dir: string): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, 's-src.jsonl'))
  const events: SessionEventType[] = [
    { sessionId: 's-src', seq: 1, ts: TS, type: 'session/created' },
    { sessionId: 's-src', seq: 2, ts: TS, type: 'message/user', content: '第一问' },
    { sessionId: 's-src', seq: 3, ts: TS, type: 'message/assistant', content: [{ type: 'text', text: '第一答' }] },
    { sessionId: 's-src', seq: 4, ts: TS, type: 'message/user', content: '第二问' },
    { sessionId: 's-src', seq: 5, ts: TS, type: 'message/assistant', content: [{ type: 'text', text: '第二答' }] },
  ]
  for (const event of events) await log.append(event)
  return log
}

/** 造带工具调用的源：created(1)/user(2)/assistant+tool-call(3)/tool-result(4)/assistant(5)。 */
async function seedWithTool(dir: string): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, 's-tool.jsonl'))
  const events: SessionEventType[] = [
    { sessionId: 's-tool', seq: 1, ts: TS, type: 'session/created' },
    { sessionId: 's-tool', seq: 2, ts: TS, type: 'message/user', content: '看一下文件' },
    { sessionId: 's-tool', seq: 3, ts: TS, type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'a.ts' } }] },
    { sessionId: 's-tool', seq: 4, ts: TS, type: 'tool/result', toolCallId: 'c1', output: 'ok' },
    { sessionId: 's-tool', seq: 5, ts: TS, type: 'message/assistant', content: [{ type: 'text', text: '看完了' }] },
  ]
  for (const event of events) await log.append(event)
  return log
}

describe('branchSummaryText：确定性渲染**被放弃路径**（源的 [atSeq+1..]）', () => {
  it('★ 只收切割点之后的：含第二问/第二答，不含第一问/第一答', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const text = branchSummaryText(source.snapshot(), 3)
    expect(text).toContain('第二问')
    expect(text).toContain('第二答')
    expect(text).not.toContain('第一问')
    expect(text).not.toContain('第一答')
  })

  it('★ 工具调用以工具名出现（被放弃路径里「调过什么」要可见）', async () => {
    const dir = await tempDir()
    const source = await seedWithTool(dir)
    const text = branchSummaryText(source.snapshot(), 2)
    expect(text).toContain('read_file')
    expect(text).toContain('看完了') // 之后的助手正文也在
  })

  it('★ 没有可放弃路径（atSeq = 末条）⇒ 空串（调用方据此不注入）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    expect(branchSummaryText(source.snapshot(), 5)).toBe('')
  })

  it('超长时保留**末尾**并标注省略（不假装是完整历史）', async () => {
    const dir = await tempDir()
    const log = await EventLog.restore(join(dir, 's-long.jsonl'))
    const events: SessionEventType[] = [{ sessionId: 's-long', seq: 1, ts: TS, type: 'session/created' }]
    for (let i = 0; i < 40; i++) {
      events.push({ sessionId: 's-long', seq: 2 + i * 2, ts: TS, type: 'message/user', content: `第 ${i} 问 `.repeat(40) })
      events.push({ sessionId: 's-long', seq: 3 + i * 2, ts: TS, type: 'message/assistant', content: [{ type: 'text', text: `第 ${i} 答` }] })
    }
    for (const e of events) await log.append(e)
    const text = branchSummaryText(log.snapshot(), 1)
    expect(text).toContain('第 39 答') // 末尾内容保留
    expect(text.length).toBeLessThanOrEqual(2100) // 有上限（不把整段灌进去）
    expect(text).toContain('省略') // 如实标注省略了多少
  })
})

describe('forkSession(branchSummary)：把被放弃路径注入新会话', () => {
  it('★ 注入为**最后一条**事件 + abandoned 三字段在位 + 前缀仍与源逐条对齐', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const atSeq = 3
    const forked = await forkSession({
      sourceFile: source.file,
      atSeq,
      newFile: join(dir, 's-fork.jsonl'),
      branchSummary: '被放弃路径：用户问第二问，得到第二答',
      now: () => TS,
    })
    const events = forked.snapshot()
    expect(events).toHaveLength(atSeq + 1) // 出生记录 + 源 [2..atSeq] + 摘要
    const last = events.at(-1)!
    expect(last.type).toBe('session/branch-summary')
    if (last.type !== 'session/branch-summary') throw new Error('unreachable')
    expect(last.summary).toBe('被放弃路径：用户问第二问，得到第二答')
    expect(last.abandoned).toEqual({ sessionId: 's-src', file: 's-src.jsonl', fromSeq: atSeq })
    // **决策 2 判据① 不破**：前缀仍与源除 sessionId 外逐条对齐
    const newId = events[0]!.sessionId
    for (let i = 1; i < atSeq; i++) {
      expect({ ...source.snapshot()[i]!, sessionId: newId }).toEqual(events[i])
    }
  })

  it('★ fold 出**模型可见**的消息（[分支摘要]，user 侧 + source=context）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const forked = await forkSession({
      sourceFile: source.file,
      atSeq: 3,
      newFile: join(dir, 's-fork.jsonl'),
      branchSummary: '另一条路：第二问/第二答',
      now: () => TS,
    })
    const last = forked.state.messages.at(-1)!
    expect(last.role).toBe('user')
    if (last.role !== 'user') throw new Error('unreachable')
    expect(last.content).toContain('[分支摘要]')
    expect(last.content).toContain('另一条路：第二问/第二答')
    expect(last.source).toBe('context') // 与真实用户消息区分（既有约定）
    // 前缀两条 messages 原样（第一问 / 第一答）+ 摘要一条
    expect(forked.state.messages).toHaveLength(3)
    expect(forked.state.messages[0]).toEqual({ role: 'user', content: '第一问', seq: 2 })
  })

  it('★ atSeq = 末条（fork 整个会话）⇒ **不注入**（没有可放弃路径）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const forked = await forkSession({
      sourceFile: source.file,
      atSeq: 5,
      newFile: join(dir, 's-fork.jsonl'),
      branchSummary: '不该出现',
      now: () => TS,
    })
    expect(forked.snapshot()).toHaveLength(5)
    expect(forked.snapshot().some((e) => e.type === 'session/branch-summary')).toBe(false)
  })

  it('★ 缺省不注入 ⇒ 既有 fork 行为逐字不变（回归防线）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const forked = await forkSession({ sourceFile: source.file, atSeq: 3, newFile: join(dir, 's-fork.jsonl'), now: () => TS })
    expect(forked.snapshot()).toHaveLength(3)
    expect(forked.snapshot().some((e) => e.type === 'session/branch-summary')).toBe(false)
  })

  it('空白摘要视同没给（不写一条空事件）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const forked = await forkSession({
      sourceFile: source.file, atSeq: 3, newFile: join(dir, 's-fork.jsonl'), branchSummary: '   ', now: () => TS,
    })
    expect(forked.snapshot().some((e) => e.type === 'session/branch-summary')).toBe(false)
  })
})

describe('session/branch-summary 契约', () => {
  const valid = {
    sessionId: 's1', seq: 2, ts: TS, type: 'session/branch-summary',
    summary: '被放弃路径', abandoned: { sessionId: 's0', file: 's0.jsonl', fromSeq: 3 },
  }

  it('★ 已进事件类型集合（从 union 派生，加新事件自动进集合）', () => {
    expect(SESSION_EVENT_TYPES.has('session/branch-summary')).toBe(true)
  })

  it('合法 fixture parse 通过', () => {
    expect(SessionEvent.safeParse(valid).success).toBe(true)
  })

  it('★ 空 summary / fromSeq 非正 → fail loud', () => {
    expect(SessionEvent.safeParse({ ...valid, summary: '' }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...valid, abandoned: { ...valid.abandoned, fromSeq: 0 } }).success).toBe(false)
    expect(SessionEvent.safeParse({ ...valid, abandoned: { sessionId: 's0', file: 's0.jsonl' } }).success).toBe(false)
  })
})
