import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { createAgentSession } from '../../src/session/agent-session.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 扩展面显式二分：**事件只读观察 vs 决策点可改执行**（`spec/extension-surface.md`，`G9-16`）。
 *
 * 要钉死的性质（不变式）：
 * 1. **观察面不得改变任何行为** —— 观察者（谁、怎么用）都改不动控制流、也改不动日志；
 * 2. **执行面是唯一可变缝** —— 要改执行只能经 `ctx.waterfall` 决策点；
 * 3. 两个面不共享可变状态。
 *
 * 判据钉在**真数据**上：真 `AgentRunner` + 脚本化 `LlmClient` + 真事件日志（不手写事件、不绕过 dispatch）。
 * 旧行为下「只读」只是编译期的 `readonly`：`snapshot()` 交出内部数组、`onAppend` 交出日志内部那个对象 ⇒
 * 观察者改一个字段就把**内存日志真相**改掉（磁盘仍是原值 ⇒ 静默分叉）。所以本文件在实现前应当**真红**。
 */

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-extsurf-'))
  dirs.push(dir)
  return join(dir, 's1.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const decisions: Context[] = []
function newDecision(): Context {
  const ctx = new Context()
  decisions.push(ctx)
  return ctx
}
afterEach(async () => {
  await Promise.all(decisions.splice(0).map((d) => d.fiber.dispose()))
})

const created = (
  seq: number,
  forkedFrom?: { sessionId: string; file: string; seq: number },
): SessionEvent => ({
  sessionId: 's1',
  seq,
  ts: '2026-10-08T00:00:00.000Z',
  type: 'session/created',
  ...(forkedFrom !== undefined ? { forkedFrom } : {}),
})
const branchSummary = (seq: number): SessionEvent => ({
  sessionId: 's1',
  seq,
  ts: '2026-10-08T00:00:01.000Z',
  type: 'session/branch-summary',
  summary: '被放弃的那条路',
  abandoned: { sessionId: 's0', file: 's0.jsonl', fromSeq: 3 },
})

/** 捕获每次请求体的 mock LLM（对照判据要看真发出去的 `model`）。 */
function llmCapturing(bodies: Record<string, unknown>[]): LlmClient {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '答' } }] }),
      { status: 200 },
    )
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: '原模型' }, fetchMock as unknown as typeof fetch)
}

describe('观察面只读：事件进日志即冻结', () => {
  it('★ 观察者拿到的就是日志内部那条，但改不动（顶层）—— 内存真相不被改坏', async () => {
    const seen: SessionEvent[] = []
    const log = await EventLog.createInMemory('memory:g9-16-a', { onAppend: (e) => seen.push(e) })
    await log.append(created(1))

    const 给观察者的 = seen[0]!
    const 日志里的 = log.snapshot()[0]!
    expect(给观察者的).toBe(日志里的) // 同一条（不是第二份拷贝）——「同一语义只有一张表」
    expect(Object.isFrozen(给观察者的)).toBe(true)
    expect(() => {
      ;(给观察者的 as { ts: string }).ts = '被观察者改过'
    }).toThrow()
    expect(log.snapshot()[0]!.ts).toBe('2026-10-08T00:00:00.000Z')
  })

  it('★ 深冻结：嵌套对象与数组元素同样改不动（只冻顶层等于只兑现一半契约）', async () => {
    const log = await EventLog.createInMemory('memory:g9-16-b')
    await log.append(created(1))
    await log.append(branchSummary(2))

    const 摘要 = log.snapshot()[1] as unknown as { summary: string; abandoned: { fromSeq: number } }
    expect(Object.isFrozen(摘要.abandoned)).toBe(true)
    expect(() => {
      摘要.abandoned.fromSeq = 99
    }).toThrow()
    expect(() => {
      摘要.summary = '改过'
    }).toThrow()
    expect((log.snapshot()[1] as unknown as { abandoned: { fromSeq: number } }).abandoned.fromSeq).toBe(3)
  })

  it('★ snapshot() 不再是内部数组：push / splice 都改不动日志', async () => {
    const log = await EventLog.createInMemory('memory:g9-16-c')
    await log.append(created(1))
    const 快照 = log.snapshot() as unknown as SessionEvent[]

    expect(Object.isFrozen(快照)).toBe(true)
    expect(() => 快照.push(created(2))).toThrow()
    expect(() => 快照.splice(0, 1)).toThrow()
    expect(log.snapshot().length).toBe(1)
    expect(log.nextSeq()).toBe(2)
  })

  it('★ restore 这条入口也冻结（不能只有 append 那条走同一机制）', async () => {
    const file = await tempFile()
    const 写入侧 = await EventLog.create(file)
    await 写入侧.append(created(1))
    await 写入侧.append(branchSummary(2))

    const 读回 = await EventLog.restore(file)
    const 事件 = 读回.snapshot()[0]!
    expect(Object.isFrozen(事件)).toBe(true)
    expect(() => {
      ;(事件 as { ts: string }).ts = '改过'
    }).toThrow()
    expect(读回.snapshot()[0]!.ts).toBe('2026-10-08T00:00:00.000Z')
  })

  it('fold 投影共享到的子对象也冻结（state.forkedFrom 改不动）', async () => {
    const log = await EventLog.createInMemory('memory:g9-16-d')
    await log.append(created(1, { sessionId: 's0', file: 's0.jsonl', seq: 7 }))

    const from = log.state.forkedFrom
    expect(from).toBeDefined()
    expect(Object.isFrozen(from)).toBe(true)
    expect(() => {
      ;(from as { seq: number }).seq = 99
    }).toThrow()
    expect(log.state.forkedFrom?.seq).toBe(7)
  })
})

describe('观察面不得改变任何行为（端到端）', () => {
  it('★ 订阅者既改事件又抛错：run 照常跑完，日志一条都没被改', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmCapturing([]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    session.subscribe((e) => {
      seen.push(e)
      try {
        ;(e as { ts: string }).ts = '被订阅者改过'
      } catch {
        /* 冻结：预期 */
      }
      throw new Error('订阅者自己炸了')
    })

    const out = await session.run('问')

    expect(out.reply).toBe('答')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.some((e) => (e as { ts: string }).ts === '被订阅者改过')).toBe(false)
    // 日志真相也没被改（观察者手里的那条 = 日志里那条）。
    const log = await EventLog.restore(session.logFile)
    expect(log.snapshot().some((e) => (e as { ts: string }).ts === '被订阅者改过')).toBe(false)
  })
})

describe('对照：执行面（决策点）确实可改 —— 二分不是「两边都不可改」', () => {
  it('★ before/request listener 改 model ⇒ 真发出去的请求体里是改后的模型', async () => {
    const ctx = newDecision()
    ctx.on('before/request', (req) => ({ ...req, model: '改过的模型' }))
    const bodies: Record<string, unknown>[] = []

    const session = createAgentSession({ sessionId: 's1', llm: llmCapturing(bodies), decision: ctx })
    const out = await session.run('问')

    expect(out.reply).toBe('答')
    expect(bodies.length).toBeGreaterThan(0)
    expect(bodies[0]!.model).toBe('改过的模型')
  })

  it('★ before/request listener 改 messages ⇒ 真发出去的请求体里是改后的（不是被静默丢弃的原件）', async () => {
    // 2026-10-23 修（`G1-04` 自审 M1 的真因）：此前 `request-step` 派发完决策点后仍用**派发前**的
    // `chatMessages` 拼请求体 ⇒ 改 `model` 生效、改 `messages` **静默丢弃**。这个二分最误导的地方是
    // 「请求不变式」那条判据恰好也在测 `request.messages`（它看得见分叉），于是分叉被拦下、却没人发现
    // 「就算不拦，改的东西也发不出去」。
    const ctx = newDecision()
    ctx.on('before/request', (req) => ({
      ...req,
      messages: req.messages.map((m) => (m.role === 'user' ? { ...m, content: '插件改过的问法' } : m)),
    }))
    const bodies: Record<string, unknown>[] = []

    const session = createAgentSession({ sessionId: 's1', llm: llmCapturing(bodies), decision: ctx })
    const out = await session.run('问')

    expect(out.reply).toBe('答')
    const 发出去的 = bodies[0]!.messages as { role: string; content?: unknown }[]
    const 用户话 = 发出去的.filter((m) => m.role === 'user').map((m) => String(m.content))
    expect(用户话, '改后那份必须真的发出去').toContain('插件改过的问法')
    expect(用户话, '原件不许再出现（否则是「两份都发了」）').not.toContain('问')
  })
})

describe('结构闸：日志面只有「追加 + 读」', () => {
  it('★ EventLog 的公开方法恰好是 {nextSeq, state, snapshot, append} —— 没有「改历史 / 删历史」的动词', () => {
    const 方法 = Object.getOwnPropertyNames(EventLog.prototype)
      .filter((n) => n !== 'constructor')
      .sort()
    expect(方法).toEqual(['append', 'nextSeq', 'snapshot', 'state'])
  })
})

describe('回归护栏', () => {
  it('append 之后 snapshot() 立刻见到（换成冻结拷贝不许改语义）', async () => {
    const log = await EventLog.createInMemory('memory:g9-16-e')
    await log.append(created(1))
    expect(log.snapshot().map((e) => e.seq)).toEqual([1])
    await log.append(branchSummary(2))
    expect(log.snapshot().map((e) => e.seq)).toEqual([1, 2])
  })

  it('onAppend 仍只在成功之后触发：被拒收的那条不进流', async () => {
    const seen: SessionEvent[] = []
    const log = await EventLog.createInMemory('memory:g9-16-f', { onAppend: (e) => seen.push(e) })
    await log.append(created(1))
    await expect(log.append(branchSummary(5))).rejects.toThrow() // seq 不单调 ⇒ 拒收
    expect(seen.map((e) => e.seq)).toEqual([1])
  })
})
