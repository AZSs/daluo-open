import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner, MAX_QUEUED_TURNS_PER_RUN } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { editInput, enqueueInput, pendingInputs, removeInput } from '../../src/session/inbox.ts'

/**
 * 输入队列 E2E（spec/input-queue.md 决策 2）：mock LLM + **真 AgentRunner**。
 * 判据的核心是「**steer 真改变下一轮请求**」——不是「落盘了就算」。
 *
 * 时序：入队用**工具自身**（工具 `run` 被 await，确定性地发生在两轮之间），
 * 而不用 `onToolCall`（那是同步回调，不 await，在里面 await 入队会与下一轮请求抢时序）。
 * stub 工具用 `readOnly: true`：避开完成契约（否则会有 `[system 纠正]` 追加请求，把序列数打乱）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-inbox-e2e-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): {
  llm: LlmClient
  fetchMock: ReturnType<typeof vi.fn>
} {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(callCount, responses.length - 1)]!
    callCount += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { reasoning_content: '测试工具调用思考' } : {}),
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

/** 只读 stub：`run` 里做点事（入队/改队列），不影响完成契约。 */
function stubTool(name: string, run: () => Promise<void>): Tool {
  return {
    name,
    readOnly: true,
    description: 'stub（测试用）',
    parameters: { type: 'object', properties: {}, required: [] },
    async run() {
      await run()
      return { kind: 'success', output: 'ok' }
    },
  }
}

const callTool = (id: string, name: string): LlmToolCall => ({ id, type: 'function', name, arguments: '{}' })

/** 预置一条会话日志（session/created + 若干 inbox 事件），返回文件路径。 */
async function seedLog(dir: string, extra: (log: EventLog) => Promise<void> = async () => {}): Promise<string> {
  const file = join(dir, 's.jsonl')
  const log = await EventLog.restore(file)
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' })
  await extra(log)
  return file
}

const bodyOf = (fetchMock: ReturnType<typeof vi.fn>, index: number): string =>
  (fetchMock.mock.calls[index]![1] as RequestInit).body as string

describe('inbox E2E：steering 真改变下一轮请求', () => {
  it('★ 运行中入队的 steering 项出现在**下一轮 request** 里，且投递回执落盘', async () => {
    const dir = await tempDir()
    const logFile = await seedLog(dir)
    const { llm, fetchMock } = sequencedLlm([
      { toolCalls: [callTool('c1', 'sneak_steer')] }, // 第 1 轮：调工具（工具里模拟「用户插话」）
      { content: '好，改看 b.ts' },                      // 第 2 轮：带上插话后再答
    ])
    let live: EventLog | undefined
    await new AgentRunner().run({
      prompt: '先读 a.ts',
      sessionId: 's1',
      logFile,
      llm,
      decision: new Context(),
      onSessionLog: (log) => { live = log },
      tools: [stubTool('sneak_steer', async () => {
        await enqueueInput(live!, { content: '停一下，先看 b.ts', placement: 'steering' })
      })],
    })

    // ① 下一轮请求**真的带着**这句话（不是只落盘）
    expect(bodyOf(fetchMock, 1)).toContain('停一下，先看 b.ts')
    expect(bodyOf(fetchMock, 0)).not.toContain('停一下，先看 b.ts') // 第一轮当然没有

    // ② 投递回执在日志里，且该项已不再待发（否则下一轮还会重复送上）
    const log = await EventLog.restore(logFile)
    const delivered = log.state.messages.filter((m) => m.role === 'user' && m.inboxId !== undefined)
    expect(delivered).toEqual([{ role: 'user', content: '停一下，先看 b.ts', inboxId: expect.any(String), seq: expect.any(Number) }])
    expect(pendingInputs(log)).toEqual([])
  })
})

describe('inbox E2E：queued 项是**下一回合**的输入', () => {
  it('★ 这一轮跑完后自动开新回合，新回合的 prompt = 队列内容，且回执在 message/user 上', async () => {
    const dir = await tempDir()
    let queuedId = ''
    const logFile = await seedLog(dir, async (log) => {
      queuedId = await enqueueInput(log, { content: '接着把 b.ts 也改了' }) // placement 缺省 queued
    })
    const { llm, fetchMock } = sequencedLlm([{ content: '第一问的答案' }, { content: '第二问的答案' }])
    const result = await new AgentRunner().run({
      prompt: '第一问',
      sessionId: 's1',
      logFile,
      llm,
      decision: new Context(),
    })

    expect(fetchMock).toHaveBeenCalledTimes(2) // 两个回合
    expect(bodyOf(fetchMock, 0)).not.toContain('接着把 b.ts 也改了') // 第一回合看不到它
    expect(bodyOf(fetchMock, 1)).toContain('接着把 b.ts 也改了')     // 第二回合以它为 prompt
    // reply 取**最后**那一回合的产出（队列消费完才返回）
    expect(result.reply).toContain('第二问的答案')

    const log = await EventLog.restore(logFile)
    expect(pendingInputs(log)).toEqual([])
    const users = log.state.messages.filter((m) => m.role === 'user')
    expect(users.at(-1)).toEqual({ role: 'user', content: '接着把 b.ts 也改了', inboxId: queuedId, seq: expect.any(Number) })
  })

  it('`consumeQueue: false` → 不消费（队列留着，只有一回合）', async () => {
    const dir = await tempDir()
    const logFile = await seedLog(dir, async (log) => { await enqueueInput(log, { content: '别理我' }) })
    const { llm, fetchMock } = sequencedLlm([{ content: '答' }])
    await new AgentRunner().run({ prompt: '问', sessionId: 's1', logFile, llm, decision: new Context(), consumeQueue: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(pendingInputs(await EventLog.restore(logFile))).toHaveLength(1)
  })

  it('★ 运行中可**编辑/删除**待发项：投递的是编辑后的内容，被删的永不投递', async () => {
    const dir = await tempDir()
    let keepId = ''
    let dropId = ''
    const logFile = await seedLog(dir, async (log) => {
      keepId = await enqueueInput(log, { content: '原内容（待改）' })
      dropId = await enqueueInput(log, { content: '这条要被删掉' })
    })
    const { llm, fetchMock } = sequencedLlm([{ toolCalls: [callTool('c1', 'edit_queue')] }, { content: '答' }])
    let live: EventLog | undefined
    await new AgentRunner().run({
      prompt: '问',
      sessionId: 's1',
      logFile,
      llm,
      decision: new Context(),
      onSessionLog: (log) => { live = log },
      tools: [stubTool('edit_queue', async () => {
        await editInput(live!, keepId, '改过的内容')  // 运行中编辑
        await removeInput(live!, dropId)              // 运行中删除
      })],
    })
    // queued 项是**新回合**的 prompt ⇒ 它出现在最后一个请求里，而不是第一回合的续轮里
    const bodies = fetchMock.mock.calls.map((_, i) => bodyOf(fetchMock, i))
    expect(bodies.some((b) => b.includes('改过的内容'))).toBe(true)
    expect(bodies.every((b) => !b.includes('原内容（待改）'))).toBe(true) // 编辑前的旧内容不该再出现
    expect(bodies.every((b) => !b.includes('这条要被删掉'))).toBe(true)   // 删掉的那条从未投递
    const log = await EventLog.restore(logFile)
    expect(log.state.messages.some((m) => m.content === '这条要被删掉')).toBe(false) // 从未投递
  })

  it('★ 撞 queued 回合上限 → 收尾并**如实说明**（队列还剩多少），不静默丢下', async () => {
    const dir = await tempDir()
    const logFile = await seedLog(dir, async (log) => { await enqueueInput(log, { content: '轮不到我' }) })
    const { llm, fetchMock } = sequencedLlm([{ content: '答' }])
    const result = await new AgentRunner().run({
      prompt: '问',
      sessionId: 's1',
      logFile,
      llm,
      decision: new Context(),
      queuedTurns: MAX_QUEUED_TURNS_PER_RUN, // 已达上限（内部计数）
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.reply).toContain('输入队列还有 1 条未消费')
    expect(pendingInputs(await EventLog.restore(logFile))).toHaveLength(1)
  })
})
