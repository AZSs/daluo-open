import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { maybeAutoTitle, titleKindOf, AUTO_TITLE_INSTRUCTION } from '../../src/session/auto-title.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { renameSession } from '../../src/session/lifecycle.ts'
import { sessionTitleOf } from '../../src/session/title.ts'
import type { LlmClient } from '../../src/llm/client.ts'

/**
 * 自动标题（`G3-41`，`spec/session-lifecycle.md` 决策 4 演进）。
 *
 * 这一片的**核心不变量**只有一句：**用户起的名字永不被覆盖**。上游用 `titleKind === 'custom' | 'generated'
 * ⇒ 直接返回` 表达它；本仓落成两处——写入侧（这里，`custom`/`generated` 都不动手）与投影侧
 * （`fold.ts` 的 `session/renamed` 分支拒绝 `auto` 覆盖 `user`，于是**重放**也成立）。
 */
const dirs: string[] = []
async function tempLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-autotitle-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-10-14T00:00:00.000Z', type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: '2026-10-14T00:00:00.000Z', type: 'message/user', content: '帮我修一下构建失败' })
  await log.append({
    sessionId: 's1', seq: 3, ts: '2026-10-14T00:00:00.000Z', type: 'message/assistant',
    content: [{ type: 'text', text: '先看 CI 日志，再改 tsconfig。' }],
  })
  return log
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 最小 LlmClient 替身：只记调用次数与参数，返回固定标题。 */
function 假Llm(reply: string | (() => string)): { llm: LlmClient; calls: { system: string; user: string }[] } {
  const calls: { system: string; user: string }[] = []
  const llm = {
    model: 'm',
    complete: vi.fn(async (messages: { role: string; content: unknown }[]) => {
      calls.push({ system: String(messages[0]?.content ?? ''), user: String(messages[1]?.content ?? '') })
      return { content: typeof reply === 'function' ? reply() : reply }
    }),
  } as unknown as LlmClient
  return { llm, calls }
}

describe('titleKindOf：三态闭集', () => {
  it('★ 没落过标题事件 ⇒ replaceable；用户起的 ⇒ custom；自动生成的 ⇒ generated', async () => {
    const log = await tempLog()
    expect(titleKindOf(log.state)).toBe('replaceable')
    await renameSession(log, '我起的名字')
    expect(titleKindOf(log.state)).toBe('custom')
    const log2 = await tempLog()
    await renameSession(log2, '自动起的', { source: 'auto' })
    expect(titleKindOf(log2.state)).toBe('generated')
    // 旧日志（没有 source 字段）= user（零迁移）
    expect(titleKindOf({ title: '老名字' })).toBe('custom')
  })
})

describe('maybeAutoTitle：只补一次，且**永不覆盖**', () => {
  it('缺省关 ⇒ 直接跳过（不多花一次 LLM 调用）', async () => {
    const log = await tempLog()
    const { llm, calls } = 假Llm('构建修复')
    expect(await maybeAutoTitle({ log, llm })).toEqual({ skipped: 'disabled' })
    expect(calls).toHaveLength(0)
    expect(log.snapshot().some((e) => e.type === 'session/renamed')).toBe(false)
  })

  it('★ replaceable ⇒ 调一次模型、按 `source: auto` 落事件，列表立刻看得到', async () => {
    const log = await tempLog()
    const { llm, calls } = 假Llm('修构建失败')
    const r = await maybeAutoTitle({ log, llm, enabled: true })
    expect(r).toEqual({ title: '修构建失败' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.system).toBe(AUTO_TITLE_INSTRUCTION)
    expect(calls[0]!.user, '素材来自**原始事件**（不是可能被压缩重写过的投影）').toContain('帮我修一下构建失败')
    const ev = log.snapshot().find((e) => e.type === 'session/renamed')
    expect(ev).toMatchObject({ title: '修构建失败', source: 'auto' })
    expect(sessionTitleOf(log.state, log.snapshot())).toBe('修构建失败')
    expect(titleKindOf(log.state), '再来一次也不会重复生成').toBe('generated')
  })

  it('★ 用户起过名字 ⇒ 跳过且**一次模型都不调**（这就是「永不覆盖用户改名」）', async () => {
    const log = await tempLog()
    await renameSession(log, '我的名字')
    const { llm, calls } = 假Llm('不该出现')
    expect(await maybeAutoTitle({ log, llm, enabled: true })).toEqual({ skipped: 'not-replaceable' })
    expect(calls).toHaveLength(0)
    expect(sessionTitleOf(log.state, log.snapshot())).toBe('我的名字')
  })

  it('★ 已经有自动标题 ⇒ 也不重复生成（生成过的同样「永不覆盖」）', async () => {
    const log = await tempLog()
    await renameSession(log, '第一次生成', { source: 'auto' })
    const { llm, calls } = 假Llm('第二次生成')
    expect(await maybeAutoTitle({ log, llm, enabled: true })).toEqual({ skipped: 'not-replaceable' })
    expect(calls).toHaveLength(0)
  })

  it('★ 失败只 debug、不上抛、不落事件（自动标题不能成为会话的新故障点）', async () => {
    const log = await tempLog()
    const debug: string[] = []
    const llm = { model: 'm', complete: vi.fn(async () => { throw new Error('上游 500') }) } as unknown as LlmClient
    const r = await maybeAutoTitle({ log, llm, enabled: true, debug: (l) => debug.push(l) })
    expect(r).toEqual({ skipped: 'failed' })
    expect(debug.join('\n')).toContain('上游 500')
    expect(log.snapshot().some((e) => e.type === 'session/renamed'), '失败不留半个标题').toBe(false)
    // 空产出同样算失败（洗完为空 = 没有可用标题）
    const 空 = 假Llm('   \u001b[31m\u001b[0m  ')
    expect(await maybeAutoTitle({ log, llm: 空.llm, enabled: true })).toEqual({ skipped: 'failed' })
  })

  it('★ 投影侧也拦：`auto` 覆盖不了 `user`（重放一份「先改名、后自动标题」的日志仍是用户的名字）', async () => {
    const log = await tempLog()
    await renameSession(log, '用户的名字')
    // 直接写一条 auto 事件（绕开写入侧的拦截，模拟「旧版本或并发」写进来的）
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: '2026-10-14T00:00:01.000Z', type: 'session/renamed', title: '自动的名字', source: 'auto' })
    expect(log.state.title, 'fold 层拒绝自动标题覆盖用户名字').toBe('用户的名字')
    expect(titleKindOf(log.state)).toBe('custom')
  })
})
