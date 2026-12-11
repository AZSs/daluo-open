import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog, withEventLogWriteLock } from '../../src/session/event-log.ts'
import { createWorkflowRegistry } from '../../src/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { createAgentSession } from '../../src/session/agent-session.ts'
import { enqueueInput } from '../../src/session/inbox.ts'
import { loadEvents } from '../../src/session/storage/jsonl.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 可嵌入的最小面：`createAgentSession` + 内存 session + 会话级订阅（`spec/embedding-sdk.md`，`G9-14`）。
 *
 * 判据全部钉在**真数据**上：真 `AgentRunner` + 脚本化 `LlmClient` + 真事件（订阅拿到的那份 = 日志那一份）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-session-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应（超出后重复最后一条）的 mock LLM。 */
function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200 })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

const decisions: Context[] = []
function newDecision(): Context {
  const ctx = new Context()
  decisions.push(ctx)
  return ctx
}
afterEach(async () => {
  await Promise.all(decisions.splice(0).map((d) => d.fiber.dispose()))
})

describe('createAgentSession：可嵌入的最小面', () => {
  it('★ 三行跑起来（上游形态的最小复现）：工厂 → subscribe → run', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '你好，我是 daluo' }]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    session.subscribe((e) => seen.push(e))
    const out = await session.run('你好')

    expect(out.reply).toBe('你好，我是 daluo')
    expect(seen.length).toBeGreaterThan(0)
  })

  it('★ 省略 logFile ⇒ 内存会话：RunOutput.logFile 是标签、且盘上真的没有那个文件', async () => {
    const dir = await tempDir()
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const out = await session.run('问')

    expect(session.logFile.startsWith('memory:')).toBe(true)
    expect(out.logFile).toBe(session.logFile)
    // 内存会话不落盘：标签不是路径，临时目录里也一个文件都不该有。
    expect(existsSync(session.logFile)).toBe(false)
    expect(existsSync(join(dir, session.logFile))).toBe(false)
    expect(await readdir(dir)).toEqual([])
  })

  it('★ #118 复审：runner 取 prompt seq 与 live queue 入队同锁，不撞 seq', async () => {
    const dir = await tempDir()
    const file = join(dir, 'race.jsonl')
    const session = createAgentSession({
      sessionId: 's-race',
      logFile: file,
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const 原append = EventLog.prototype.append
    let 已到user!: () => void
    const 到user = new Promise<void>((r) => { 已到user = r })
    let 延迟 = true
    let runnerLog: EventLog | undefined
    const spy = vi.spyOn(EventLog.prototype, 'append').mockImplementation(async function (this: EventLog, event) {
      if (延迟 && event.type === 'message/user') {
        延迟 = false
        runnerLog = this
        已到user()
        await new Promise((r) => setTimeout(r, 80)) // 把 runner 卡在「已取号、未落盘」
      }
      return 原append.call(this, event)
    })
    try {
      const run = session.run('第一句')
      await 到user
      // 用 runner 的**同一实例**入队（生产 /queue 写 live 实例）：若 runner 在锁外取号，
      // 这条会在它落盘前抢先推进 seq，runner 再落旧号就撞非单调。
      await withEventLogWriteLock(file, async () => {
        if (runnerLog === undefined) throw new Error('没捕获到 runner 日志实例')
        await enqueueInput(runnerLog, { content: '并发入队' })
      })
      await expect(run).resolves.toMatchObject({ reply: '答' })
    } finally {
      spy.mockRestore()
    }
    const log = await EventLog.restore(file)
    const seq = log.snapshot().map((event) => event.seq)
    expect(new Set(seq).size).toBe(seq.length)
    expect(seq).toEqual(seq.map((_, i) => i + 1))
    expect(log.snapshot().some((event) => event.type === 'inbox/queued' && event.content === '并发入队')).toBe(true)
  })

})

describe('会话级订阅', () => {
  it('★ 订阅事件与日志逐字同源：内存会话的事件序列 === 文件会话日志的事件序列', async () => {
    const dir = await tempDir()

    const mem = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const got: SessionEvent[] = []
    mem.subscribe((e) => got.push(e))
    await mem.run('问')

    const file = join(dir, 's1.jsonl')
    const onDisk = createAgentSession({
      sessionId: 's1',
      logFile: file,
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    await onDisk.run('问')

    const logged = await loadEvents(file)
    expect(got.map((e) => e.type)).toEqual(logged.map((e) => e.type))
    expect(got.length).toBeGreaterThan(0)
  })

  it('★ 订一次、跨多次 run 都收得到；seq 承接（单调、不重号）', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '第一次' }, { content: '第二次' }]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    session.subscribe((e) => seen.push(e))

    await session.run('第一问')
    const afterFirst = seen.length
    await session.run('第二问')

    expect(afterFirst).toBeGreaterThan(0)
    expect(seen.length).toBeGreaterThan(afterFirst)
    expect(seen.map((e) => e.seq)).toEqual(seen.map((_, i) => i + 1))
    expect(new Set(seen.map((e) => e.sessionId))).toEqual(new Set(['s1']))
  })

  it('订阅者抛错不影响 run（隔离语义，同 RunRegistry.subscribe）', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    session.subscribe(() => {
      throw new Error('订阅者自己炸了')
    })
    session.subscribe((e) => seen.push(e))
    const out = await session.run('问')
    expect(out.reply).toBe('答')
    expect(seen.length).toBeGreaterThan(0)
  })

  it('退订后不再收到', async () => {
    const session = createAgentSession({
      sessionId: 's1',
      llm: llmWith([{ content: '第一次' }, { content: '第二次' }]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    const off = session.subscribe((e) => seen.push(e))
    await session.run('第一问')
    const afterFirst = seen.length
    off()
    await session.run('第二问')
    expect(afterFirst).toBeGreaterThan(0)
    expect(seen.length).toBe(afterFirst)
  })
})

describe('会话工作目录（`cwd` 一个来源，五处跟随）', () => {
  const 一条流程 = {
    name: '日报',
    nodes: [{ id: 'a', task: '统计今天的改动' }],
    dependsOn: {},
  } as const

  it('★ 工厂给的 cwd 真的到了 `env.cwd`：workflow 工具按它读注册表，不是 process.cwd()', async () => {
    const dir = await tempDir()
    // 宿主侧的真实用法：同一个 cwd 交给注册表与会话。
    const registry = createWorkflowRegistry({ cwd: dir })
    expect(await registry.define(一条流程)).toEqual({ ok: true, replaced: false })

    const session = createAgentSession({
      sessionId: 's1',
      cwd: dir,
      // workflow 工具要显式开（`RunInput.enableWorkflow`，缺省关）——本刀只验证 cwd 透传，不改变这个开关。
      run: { enableWorkflow: true },
      llm: llmWith([
        { toolCalls: [{ id: 'c1', type: 'function', name: 'workflow', arguments: JSON.stringify({ action: 'list' }) }] },
        { content: '看到了' },
      ]),
      decision: newDecision(),
    })
    const seen: SessionEvent[] = []
    session.subscribe((e) => seen.push(e))
    await session.run('看看有哪些流程')

    expect(session.cwd).toBe(dir)
    const result = seen.find((e) => e.type === 'tool/result' && e.toolCallId === 'c1')
    // 事件里的 `output` 已是模型看到的文本（`[耗时 …]\n已注册流程（1）：…`）。
    const output = result?.type === 'tool/result' && typeof result.output === 'string' ? result.output : ''
    // 变异：把 `run()` 里的 cwd 透传去掉 ⇒ 注册表落到 process.cwd() ⇒ 这里读到「注册表为空」
    expect(output).toContain('已注册流程（1）')
    expect(output).toContain('日报')
  })

  it('★ `run()` 的 env 逐键合并：只给 `date` 不许把工厂的 `gitStatus` 和 cwd 一起吞掉', async () => {
    const dir = await tempDir()
    const session = createAgentSession({
      sessionId: 's1',
      cwd: dir,
      run: { env: { gitStatus: 'M a.ts' } }, // 工厂级 env：run 时只补 date，这个键不许丢
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const spy = vi.spyOn(AgentRunner.prototype, 'run')
    try {
      await session.run('问', { env: { date: '2026-11-10' } })
      expect(spy.mock.calls.at(-1)?.[0]?.env).toEqual({ gitStatus: 'M a.ts', date: '2026-11-10', cwd: dir })
    } finally {
      spy.mockRestore()
    }
  })

  it('显式 `env.cwd` 仍逐 run 优先（运行中换目录是既有能力，字段只是缺省值）', async () => {
    const dir = await tempDir()
    const other = await tempDir()
    const session = createAgentSession({
      sessionId: 's1',
      cwd: dir,
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    const spy = vi.spyOn(AgentRunner.prototype, 'run')
    try {
      await session.run('问', { env: { cwd: other } })
      expect(spy.mock.calls.at(-1)?.[0]?.env?.cwd).toBe(other)
      expect(session.cwd).toBe(dir) // 会话字段不被改写
    } finally {
      spy.mockRestore()
    }
  })

  it('不给 cwd ⇒ 落到 process.cwd()（旧行为不变，`opts.run.env.cwd` 这条老路仍认）', async () => {
    const dir = await tempDir()
    const 缺省 = createAgentSession({ sessionId: 's1', llm: llmWith([{ content: '答' }]), decision: newDecision() })
    expect(缺省.cwd).toBe(process.cwd())

    const 老路 = createAgentSession({
      sessionId: 's2',
      run: { env: { cwd: dir } },
      llm: llmWith([{ content: '答' }]),
      decision: newDecision(),
    })
    expect(老路.cwd).toBe(dir)
  })
})

describe('文件会话（回归护栏）', () => {
  it('★ 给 logFile ⇒ 落盘、可续跑：第二次沿用日志里的历史 sessionId', async () => {
    const dir = await tempDir()
    const file = join(dir, 's1.jsonl')

    const first = createAgentSession({
      sessionId: 's-original',
      logFile: file,
      llm: llmWith([{ content: '第一答' }]),
      decision: newDecision(),
    })
    const r1 = await first.run('第一问')
    expect(r1.sessionId).toBe('s-original')

    // 另一个工厂实例打开同一份日志：入参 id 与历史 id 不同 ⇒ 必须沿用历史 id（--resume 语义）。
    const second = createAgentSession({
      sessionId: 's-新开的',
      logFile: file,
      llm: llmWith([{ content: '第二答' }]),
      decision: newDecision(),
    })
    const r2 = await second.run('第二问')

    expect(r2.sessionId).toBe(r1.sessionId)
    const logged = await loadEvents(file)
    expect(logged.length).toBeGreaterThan(0)
    expect(new Set(logged.map((e) => e.sessionId))).toEqual(new Set(['s-original']))
  })
})

/**
 * issue #59：盘上会话有写者锁，内存会话什么都没有——同一 `AgentSession` 并发两次 `run()` 会各自
 * `nextSeq()` 写到同一份内存日志上（重复 seq / 交错事件）。判据：同一会话并发 run **严格串行**。
 */
describe('会话级串行（issue #59）', () => {
  it('★ 同一内存 session 并发两次 run：第二次等第一次结束，事件 seq 严格单调无重复', async () => {
    const 轨迹: string[] = []
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      const 本次 = n
      轨迹.push(`call${本次}-start`)
      await new Promise((r) => setTimeout(r, 30))
      轨迹.push(`call${本次}-end`)
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: `答${本次}` } }],
      }), { status: 200 })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
    const session = createAgentSession({ sessionId: 's-concurrent', llm, decision: newDecision() })
    const 事件: SessionEvent[] = []
    session.subscribe((e) => 事件.push(e))

    const [a, b] = await Promise.all([session.run('第一问'), session.run('第二问')])
    expect([a.reply, b.reply]).toEqual(['答1', '答2'])
    // 严格串行：call1 完整结束之后 call2 才开始（并发时会是 start,start,…）
    expect(轨迹).toEqual(['call1-start', 'call1-end', 'call2-start', 'call2-end'])
    const seqs = 事件.map((e) => e.seq)
    expect(new Set(seqs).size, '不许重复 seq').toBe(seqs.length)
    expect([...seqs].sort((x, y) => x - y), '必须单调递增（订阅序）').toEqual(seqs)
  })
})
