import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../src/llm/client.ts'
import { EventLog } from '../src/session/event-log.ts'
import type { Tool } from '../src/agent/tool.ts'
import { enqueueInput } from '../src/session/inbox.ts'

/**
 * **时长预算的作用域**（`spec/budget-duration-observability.md`，2026-12-02 对抗审查发现）：
 * queued 输入会让 `runInner` 递归、每个回合各建一份预算状态 → `elapsedMs` 只反映最后一段，
 * 而调用方（编排器）看到的是一个 `POST /chat` / 一次 `run()`。
 *
 * 三条行为判据（真跑 `AgentRunner` + mock LLM，不是源码级 regex）：
 * ① `runElapsedMs` 是**整段**墙钟（含 queued 回合），且 ≥ 最后一段的 `elapsedMs`；
 * ② 预算已耗尽时**不再开启新回合**（否则调用方看到「成功」，实际超预算多跑了）；
 * ③ 预警在**整次 run 里只报一次**（跨 queued 回合也不行）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-budget-scope-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const callTool = (id: string, name: string): LlmToolCall => ({ id, type: 'function', name, arguments: '{}' })

/** 按序列回包，每次可带一点延时（制造「两个回合各花一段墙钟」）。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[]; delayMs?: number }[]): { llm: LlmClient; fetchMock: ReturnType<typeof vi.fn> } {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    if (r.delayMs !== undefined) await sleep(r.delayMs)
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
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

function stubTool(name: string, run: () => Promise<void>): Tool {
  return {
    name,
    readOnly: true, // 只读：避开完成契约（它会在末尾多追一次请求）
    description: 'stub（测试用）',
    parameters: { type: 'object', properties: {}, required: [] },
    async run() {
      await run()
      return { kind: 'success', output: 'ok' }
    },
  }
}

async function seedLog(dir: string, extra: (log: EventLog) => Promise<void> = async () => {}): Promise<string> {
  const file = join(dir, 's.jsonl')
  const log = await EventLog.restore(file)
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-12-02T00:00:00.000Z', type: 'session/created' })
  await extra(log)
  return file
}

// **回合收尾快照（4386cf47）会占用真实时间**，而本文件测的是「时长预算/心跳」的判定，不测快照。
// 快照开着时，它那 ~150ms 会算进 `maxDurationMs`，在慢机器/高负载下把预算吃穿 ⇒ 假红
// （实测：开快照 1047ms/2 次 LLM 调用，关快照 1814ms/4 次）。快照本身由
// `packages/core/test/workspace/turn-end-checkpoint.test.ts` 覆盖。
const 原快照开关 = process.env.DALUO_SNAPSHOT
beforeAll(() => { process.env.DALUO_SNAPSHOT = 'off' })
afterAll(() => {
  if (原快照开关 === undefined) delete process.env.DALUO_SNAPSHOT
  else process.env.DALUO_SNAPSHOT = 原快照开关
})

describe('时长预算的作用域（queued 回合，spec/budget-duration-observability.md）', () => {
  it('[AC-10] ★ `runElapsedMs` 是整段墙钟：queued 两个回合各花一段时，它显著大于最后一段的 `elapsedMs`', async () => {
    const dir = await tempDir()
    const logFile = await seedLog(dir, async (log) => {
      await enqueueInput(log, { content: '接着做第二件事' })
    })
    const { llm, fetchMock } = sequencedLlm([
      { content: '第一问的答案', delayMs: 80 },
      { content: '第二问的答案', delayMs: 80 },
    ])
    const out = await new AgentRunner().run({
      prompt: '第一问',
      sessionId: 's1',
      logFile,
      llm,
      decision: new Context(),
      budget: { maxTurns: 200 },
    })
    expect(fetchMock, '两个回合都跑了').toHaveBeenCalledTimes(2)
    expect(typeof out.runElapsedMs, '整段墙钟必须给出').toBe('number')
    expect(typeof out.elapsedMs, '最后一段的墙钟照旧').toBe('number')
    expect(out.runElapsedMs!).toBeGreaterThanOrEqual(160) // 两段各 80ms
    expect(
      out.runElapsedMs! - out.elapsedMs!,
      '整段与最后一段的差 ≈ 第一个回合的耗时（这就是此前看不到的那部分）',
    ).toBeGreaterThanOrEqual(40)
  })

  it('[AC-11] ★ 预算已耗尽时不再开启新回合：队列有货也停，并如实说明（对照：没耗尽则续跑）', async () => {
    const dir = await tempDir()
    const 耗尽 = await seedLog(dir, async (log) => {
      await enqueueInput(log, { content: '第二件事' })
    })
    const a = sequencedLlm([{ content: '第一问的答案' }])
    const out = await new AgentRunner().run({
      prompt: '第一问',
      sessionId: 's1',
      logFile: 耗尽,
      llm: a.llm,
      decision: new Context(),
      budget: { maxTurns: 1 }, // 第一回合结束即命中 budget-turns
    })
    expect(a.fetchMock, '没有开第二个回合').toHaveBeenCalledTimes(1)
    expect(out.stopReason).toBe('budget-turns')
    expect(out.reply, '要如实说队列里还有货、为什么没继续').toContain('预算已耗尽')
    expect(out.reply).toContain('budget-turns')

    // 对照：同样的队列，预算充足 ⇒ 续跑（证明上面的「只跑一次」不是队列没货）
    const dir2 = await tempDir()
    const 充足 = await seedLog(dir2, async (log) => {
      await enqueueInput(log, { content: '第二件事' })
    })
    const b = sequencedLlm([{ content: '第一问' }, { content: '第二问' }])
    await new AgentRunner().run({ prompt: '第一问', sessionId: 's1', logFile: 充足, llm: b.llm, decision: new Context(), budget: { maxTurns: 200 } })
    expect(b.fetchMock, '预算充足时续跑').toHaveBeenCalledTimes(2)
  })

  it('[AC-12] ★ 预警在整次 run 里只报一次（跨 queued 回合也不行）', async () => {
    const dir = await tempDir()
    const logFile = await seedLog(dir, async (log) => {
      await enqueueInput(log, { content: '第二件事' })
    })
    // 每回合：先调工具（耗 260ms，跨过 80% 阈值 240ms），再 stop 收尾；queued 让整段跑两个回合。
    const { llm, fetchMock } = sequencedLlm([
      { toolCalls: [callTool('c1', 'slow')] },
      { content: '第一段答案' },
      { toolCalls: [callTool('c2', 'slow')] },
      { content: '第二段答案' },
    ])
    const warnings: unknown[] = []
    let 次 = 0
    const out = await new AgentRunner().run({
      prompt: '第一问',
      sessionId: 's1',
      logFile,
      llm,
      decision: new Context(),
      // 时间窗给宽：`850ms` 工具 + `1000ms` 上限在慢 runner 上会先撞上限、回合被截断
      // （2026-12-14 macOS CI 实测）。改成第一回合 4.3s 跨过 80%（4s）、第二回合只 0.1s，
      // 整段 4.4s 低于 5s 上限——预警在第二回合边界发出，run 仍能跑满两个回合。
      budget: { maxTurns: 200, maxDurationMs: 5000 }, // 80% = 4000ms
      onBudgetWarning: (w) => warnings.push(w),
      tools: [stubTool('slow', async () => {
        次 += 1
        await sleep(次 === 1 ? 4300 : 100)
      })],
    })
    expect(fetchMock).toHaveBeenCalledTimes(4) // 两个回合 × (工具轮 + 收尾轮)
    expect(warnings, '整次 run 只报一次（此前每个 queued 回合各报一次）').toHaveLength(1)
    expect(typeof out.runElapsedMs).toBe('number')
  })
})
