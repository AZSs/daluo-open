import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import { POLICY_DENY_PREFIX } from '../../../src/agent/denial.ts'
import { createDenialGuardStep } from '../../../src/session/scheduler/steps/denial-guard.ts'

/**
 * `denial-guard`：**循环中**的拒绝熔断（spec/policy.md「拒绝熔断」，2026-09-13 真跑后加固）。
 *
 * 真跑证据（Run 5）：模型最长**连续被拒 10 次**、累计 17 次，却**一次提醒都没发**——
 * 因为检查只在结束门、且连续是尾部语义（它中途用只读命令做对照、末尾又调了成功的
 * declare_unverifiable，到门口连续已归零）。本文件锁的就是修好之后的行为：
 * ①**连续跨档就提醒**（不等它收尾）；②同一档不重复刷屏、连续归零后重新计；
 * ③**累计越限直接中止**（模型从不停手也会被停下来）。
 */
const TS = '2026-09-13T00:00:00.000Z'
const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-denialguard-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function appenderFor(log: EventLog) {
  // seq 取自日志实际长度：**guard 自己会插提醒事件**，靠本地自增会与真实 seq 撞（EventLog 校验单调）
  const push = async (event: Record<string, unknown>): Promise<void> => {
    await log.append({ sessionId: 's1', seq: log.snapshot().length + 1, ts: TS, ...event } as never)
  }
  return {
    sessionCreated: () => push({ type: 'session/created' }),
    /** 一次「工具被拒」：EventLog 拒收孤儿 result，故先落 tool-call。 */
    deny: async (id: string, reason = '越界写'): Promise<void> => {
      await push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'bash', input: { command: 'x' } }] })
      await push({ type: 'tool/result', toolCallId: id, output: { error: `${POLICY_DENY_PREFIX}${reason}` } })
    },
    /** 一次**成功**的工具结果（用来验「连续归零」）。 */
    ok: async (id: string): Promise<void> => {
      await push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'bash', input: { command: 'echo hi' } }] })
      await push({ type: 'tool/result', toolCallId: id, output: 'hi' })
    },
  }
}
async function makeLog(): Promise<{ log: EventLog; a: ReturnType<typeof appenderFor> }> {
  const log = await EventLog.create(await tempFile())
  const a = appenderFor(log)
  await a.sessionCreated()
  return { log, a }
}
const corrections = (log: EventLog): string[] =>
  log.snapshot().filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]')).map((e) => (e.type === 'message/user' ? e.content : ''))

describe('denial-guard：循环中的连续提醒', () => {
  it('连续未到档位 → 直接放行（零打扰）', async () => {
    const { log, a } = await makeLog()
    await a.deny('c1')
    await a.deny('c2')
    expect(await createDenialGuardStep().run({}, log)).toEqual({ next: 'budget-guard' })
    expect(corrections(log)).toHaveLength(0)
  })

  it('★ 连续跨到 3 → 立刻提醒（文案点名次数与最近原因）', async () => {
    const { log, a } = await makeLog()
    await a.deny('c1')
    await a.deny('c2')
    await a.deny('c3', 'bash 规则禁止 rm')
    expect(await createDenialGuardStep().run({}, log)).toEqual({ next: 'budget-guard', reason: 'denial-nudged-3' })
    const [text] = corrections(log)
    expect(text).toContain('已经被连续拒绝了 3 次')
    expect(text).toContain('bash 规则禁止 rm')
    expect(text).toContain('撞同一类拒绝不会成功')
  })

  it('同一档不重复刷屏；跨到 5 再提醒一次', async () => {
    const { log, a } = await makeLog()
    for (const id of ['c1', 'c2', 'c3']) await a.deny(id)
    const step = createDenialGuardStep()
    expect((await step.run({}, log)).reason).toBe('denial-nudged-3')
    await a.deny('c4')
    expect(await step.run({}, log)).toEqual({ next: 'budget-guard' }) // 仍是第 3 档，不重复
    await a.deny('c5')
    expect((await step.run({}, log)).reason).toBe('denial-nudged-5')
    expect(corrections(log)).toHaveLength(2)
  })

  it('★ 连续归零后重新计（新的一段打转值得再提醒）', async () => {
    const { log, a } = await makeLog()
    const step = createDenialGuardStep()
    for (const id of ['c1', 'c2', 'c3']) await a.deny(id)
    expect((await step.run({}, log)).reason).toBe('denial-nudged-3')
    await a.ok('ok1') // 成功结果 → 连续归零（模型不再打转）
    expect(await step.run({}, log)).toEqual({ next: 'budget-guard' })
    for (const id of ['d1', 'd2', 'd3']) await a.deny(id)
    expect((await step.run({}, log)).reason).toBe('denial-nudged-3') // 新一段 → 再提醒
    expect(corrections(log)).toHaveLength(2)
  })
})

describe('denial-guard：累计越限直接中止（不等模型自己收尾）', () => {
  it('★ 累计 ≥20 且模型**从不发文本**也能被停下来（这正是挪进循环的意义）', async () => {
    const { log, a } = await makeLog()
    const step = createDenialGuardStep()
    for (let i = 1; i <= 19; i += 1) await a.deny(`c${i}`)
    // 19 连续：先提醒（跨到第 8 档）——但仍是「继续跑」，不是中止
    expect((await step.run({}, log)).reason).toBe('denial-nudged-8')
    await a.deny('c20')
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'denial-loop-abandoned' })
  })

  it('阈值可配（maxTotal 收紧）', async () => {
    const { log, a } = await makeLog()
    await a.deny('c1')
    await a.deny('c2')
    expect(await createDenialGuardStep({ maxTotal: 2 }).run({}, log))
      .toEqual({ next: 'end', reason: 'denial-loop-abandoned' })
  })

  it('阈值可配（thresholds 收紧为 [2]）', async () => {
    const { log, a } = await makeLog()
    await a.deny('c1')
    await a.deny('c2')
    expect((await createDenialGuardStep({ thresholds: [2] }).run({}, log)).reason).toBe('denial-nudged-2')
  })
})
