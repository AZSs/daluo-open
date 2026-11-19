import { describe, expect, it, beforeEach, afterEach } from 'vitest'

import { createSubagentTool, type EventBody } from '../../src/agent/tools/subagent.ts'
import { createSendMessageTool } from '../../src/agent/tools/agent-message.ts'
import { asyncAgentRegistry, resetAsyncAgentRegistry } from '../../src/agent/async-agent.ts'
import {
  computeSubagentIdentity,
  describeSubagentIdentity,
  subagentIdentityMismatch,
} from '../../src/agent/subagent-identity.ts'
import { SubagentStartSchema } from '../../src/session/event/schema.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * **子代理身份摘要 + 续跑前校验**（`P1-c`，spec/a3-subagent.md 演进）。
 *
 * 判据：①摘要确定性（工具名顺序无关、cwd 归一）；②`subagent/start` 落身份、后台任务也记；
 * ③续跑（`subagent_send`）身份一致 ⇒ 正常续；cwd/工具面变了 ⇒ **结构化拒绝**且
 * `runSubagent` **没被调用**（⇒ 子日志一个事件都不新增）；④旧任务无身份 ⇒ 跳过比对（零迁移）。
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const subagentIdOf = (output: string): string => {
  const m = output.match(/sub-[a-f0-9]+/)
  if (!m) throw new Error(`未找到 subagentId：${output}`)
  return m[0]
}

const fakeTools = [{ name: 'read_file' }, { name: 'bash' }, { name: 'write_file' }] as unknown as Tool[]
const CWD = '/tmp/daluo-identity-proj'

beforeEach(() => resetAsyncAgentRegistry())
afterEach(() => resetAsyncAgentRegistry())

describe('computeSubagentIdentity / subagentIdentityMismatch（纯函数）', () => {
  it('★ 确定性：工具名顺序无关；cwd 归一成绝对路径；digest 是 64 位 sha256', () => {
    const a = computeSubagentIdentity({ cwd: CWD, toolNames: ['bash', 'read_file'] })
    const b = computeSubagentIdentity({ cwd: `${CWD}/`, toolNames: ['read_file', 'bash'] })
    expect(a.toolsDigest).toHaveLength(64)
    expect(b.toolsDigest, '顺序/尾斜杠不构成身份差异').toBe(a.toolsDigest)
    expect(a.cwd).toBe(CWD)
    const c = computeSubagentIdentity({ toolNames: ['bash', 'read_file'] })
    expect(c.cwd).toBeUndefined()
    expect(describeSubagentIdentity(a)).toContain(CWD)
  })

  it('★ 身份不同 ⇒ 说清差在哪（cwd 变了直说，工具面给摘要前缀）', () => {
    const 原 = computeSubagentIdentity({ cwd: CWD, toolNames: ['bash', 'read_file'] })
    expect(subagentIdentityMismatch(原, { ...原 })).toBeUndefined()
    const 换cwd = computeSubagentIdentity({ cwd: '/tmp/other', toolNames: ['bash', 'read_file'] })
    const 理由 = subagentIdentityMismatch(原, 换cwd)!
    expect(理由).toContain('cwd 从')
    expect(理由).toContain('身份摘要不一致')
    const 换工具 = computeSubagentIdentity({ cwd: CWD, toolNames: ['bash', 'read_file', 'grep'] })
    expect(subagentIdentityMismatch(原, 换工具)).toContain('工具面')
    const 无cwd = computeSubagentIdentity({ toolNames: ['bash', 'read_file'] })
    expect(subagentIdentityMismatch(原, 无cwd)).toContain('（未指定）')
  })
})

describe('契约：subagent/start 的身份字段（可选 ⇒ 旧日志零迁移）', () => {
  it('带 identity 可 parse；旧形态（无该字段）也可 parse；digest 长度不对则拒', () => {
    const base = { sessionId: 's1', seq: 1, ts: '2026-11-19T00:00:00.000Z', type: 'subagent/start' as const, subagentId: 'sub-1', task: 'x' }
    const 身份 = computeSubagentIdentity({ cwd: CWD, toolNames: ['bash'] })
    expect(SubagentStartSchema.safeParse({ ...base, identity: 身份 }).success).toBe(true)
    expect(SubagentStartSchema.safeParse(base).success, '旧日志没有 identity 照旧可读').toBe(true)
    expect(SubagentStartSchema.safeParse({ ...base, identity: { toolsDigest: 'short' } }).success).toBe(false)
  })
})

/** 造工具 + 记录 annotate 事件。 */
function 装配(opts: { runSubagentCalls: string[]; events: EventBody[] }): { subagent: Tool; identityOf: () => ReturnType<typeof computeSubagentIdentity> } {
  const subagent = createSubagentTool({
    annotate: async (e) => {
      opts.events.push(e)
    },
    subagentTools: fakeTools,
    cwd: CWD,
    runSubagent: async ({ prompt }: { prompt: string; logFile: string }) => {
      opts.runSubagentCalls.push(prompt)
      return { reply: `REPLY(${prompt})`, logFile: 'x', sessionId: 'x' }
    },
  })
  return {
    subagent,
    identityOf: () => computeSubagentIdentity({ cwd: CWD, toolNames: fakeTools.map((t) => t.name) }),
  }
}

describe('续跑前校验身份（subagent_send resume）', () => {
  it('★ spawn 的 subagent/start 落身份摘要（审计/回放能回答「以什么身份跑的」）；后台任务也记', async () => {
    const calls: string[] = []
    const events: EventBody[] = []
    const { subagent } = 装配({ runSubagentCalls: calls, events })
    const out = await subagent.run({ task: '探索', run_in_background: true })
    const id = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    await sleep(20)
    const start = events.find((e) => e.type === 'subagent/start') as { identity?: { toolsDigest: string; cwd?: string } } | undefined
    expect(start?.identity?.toolsDigest).toHaveLength(64)
    expect(start?.identity?.cwd).toBe(CWD)
    expect(asyncAgentRegistry().get(id)?.identity?.toolsDigest, '任务上也记（续跑时要拿它比对）').toBe(start?.identity?.toolsDigest)
  })

  it('★ 身份一致 ⇒ 正常续跑（同 logFile，上下文保留）', async () => {
    const calls: string[] = []
    const events: EventBody[] = []
    const { subagent, identityOf } = 装配({ runSubagentCalls: calls, events })
    const out = await subagent.run({ task: '探索', run_in_background: true })
    const id = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    await sleep(20)

    const send = createSendMessageTool(
      async ({ prompt, logFile }: { prompt: string; logFile: string }) => {
        calls.push(`send:${prompt}:${logFile}`)
        return { reply: `REPLY(${prompt})`, logFile: 'x', sessionId: 'x' }
      },
      { identity: identityOf },
    )
    const r = await send.run({ agent_id: id, message: '继续看 B' })
    expect(r.kind).toBe('success')
    expect(calls.some((c) => c.startsWith('send:继续看 B'))).toBe(true)
  })

  it('★ cwd 变了 ⇒ 结构化拒绝、runSubagent 不被调用（子日志一个事件都不新增）', async () => {
    const calls: string[] = []
    const events: EventBody[] = []
    const { subagent } = 装配({ runSubagentCalls: calls, events })
    const out = await subagent.run({ task: '探索', run_in_background: true })
    const id = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    await sleep(20)
    const 调用数前 = calls.length
    const 事件数前 = events.length

    const send = createSendMessageTool(
      async ({ prompt, logFile }: { prompt: string; logFile: string }) => {
        calls.push(`send:${prompt}:${logFile}`)
        return { reply: 'REPLY', logFile: 'x', sessionId: 'x' }
      },
      // 模拟「换了 cwd 再续跑」：装配方给出的当前身份与发起时不同
      { identity: () => computeSubagentIdentity({ cwd: '/tmp/别的目录', toolNames: fakeTools.map((t) => t.name) }) },
    )
    const r = await send.run({ agent_id: id, message: '继续' })
    expect(r.kind).toBe('error')
    const msg = String(r.kind === 'error' ? r.message : '')
    expect(msg).toContain('身份摘要不一致')
    expect(msg).toContain('cwd 从')
    expect(calls.length, '拒绝必须发生在 runSubagent 之前').toBe(调用数前)
    expect(events.length).toBe(事件数前)
  })

  it('★ 工具面变了 ⇒ 拒绝（说清工具面摘要变了）', async () => {
    const calls: string[] = []
    const events: EventBody[] = []
    const { subagent } = 装配({ runSubagentCalls: calls, events })
    const out = await subagent.run({ task: '探索', run_in_background: true })
    const id = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    await sleep(20)
    const send = createSendMessageTool(async () => ({ reply: 'x', logFile: 'x', sessionId: 'x' }), {
      identity: () => computeSubagentIdentity({ cwd: CWD, toolNames: [...fakeTools.map((t) => t.name), 'grep'] }),
    })
    const r = await send.run({ agent_id: id, message: '继续' })
    expect(r.kind).toBe('error')
    expect(String(r.kind === 'error' ? r.message : '')).toContain('工具面')
  })

  it('★ 旧任务没有身份（新增字段之前的）⇒ 跳过比对、照常续跑（零迁移：不知道 ≠ 不匹配）', async () => {
    const calls: string[] = []
    const events: EventBody[] = []
    const { subagent } = 装配({ runSubagentCalls: calls, events })
    const out = await subagent.run({ task: '探索', run_in_background: true })
    const id = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    await sleep(20)
    const task = asyncAgentRegistry().get(id)!
    delete task.identity
    const send = createSendMessageTool(async () => ({ reply: 'REPLY', logFile: 'x', sessionId: 'x' }), {
      identity: () => computeSubagentIdentity({ cwd: '/tmp/别的目录', toolNames: [] }),
    })
    const r = await send.run({ agent_id: id, message: '继续' })
    expect(r.kind).toBe('success')
  })
})
