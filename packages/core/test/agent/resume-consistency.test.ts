import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { IgnoredEventInfo } from '../../src/session/storage/jsonl.ts'

/**
 * 续跑（resume）时的**链完整性自检**（`TODO.md` 的 `G3-19`，上游 `G#25`）。
 *
 * 上游的原话是「用流里 checkpoint 的 `messageCount` 与重建链上位置比对，检测**链被截断**」。
 * 本仓的等价物更强、也更省：**不引入任何「期望计数」这类第二真相**——
 * - **中间丢行** ⇒ `seq` 逐条 `+1` 连续性校验（`jsonl.ts` 的 `loadEventsDetailed`，fail loud）；
 * - **末行写一半** ⇒ torn tail 容忍 + `onTruncated` 如实报告（`chat.ts:181` / `run.ts:331` 打 ⚠）；
 * - **「日志比代码新」的条目被跳过** ⇒ `ignorable` 信封 + `onIgnored` 报告。
 *
 * **前两条早就在续跑路径上**；第三条此前**只接在 `daluo log` 上**（`log.ts:209`），
 * 而 `AgentRunner` 从不给 `EventLog.restore` 传 `onIgnored`（`runner.ts` 只传 `onTruncated` / `onAppend`）
 * ⇒ 续跑遇到「更新的 harness 写的、且声明了可安全跳过」的事件时，**链少一段而一声不吭**。
 * 这与 `spec/session-lifecycle.md` 演进节的原话直接冲突：*「跳过必须报告，不许静默」*
 * ——`onIgnored` 是「跳过事件被丢弃时**唯一**的通知通道（本仓禁止静默丢）」，缺了它续跑就是静默丢。
 *
 * 本片补的就是这一条：**让续跑路径也接上 `onIgnored`**（并把「不认识的必需条目」的 fail loud 钉住）。
 * 边界如实记：**按行边界的静默尾截断**（`head -n k` 那种，seq 仍连续、无残行）**本仓检测不到**
 * ——那需要一个外部记下的期望计数，而引入它就等于给「会话真相 = 事件日志」开第二条真相。**不造。**
 */

const HEADER = '{"$daluoFormat":1}\n'
const ISO = '2026-10-13T00:00:00.000Z'
const created = (seq = 1): string =>
  JSON.stringify({ sessionId: 's1', seq, ts: ISO, type: 'session/created' }) + '\n'
const user = (seq: number, content: string): string =>
  JSON.stringify({ sessionId: 's1', seq, ts: ISO, type: 'message/user', content }) + '\n'
/** 未来版本写的一条事件（本版本不认识）。`ignorable` 决定它是「可跳过」还是「必需」。 */
const future = (seq: number, ignorable?: boolean): string =>
  JSON.stringify({
    sessionId: 's1', seq, ts: ISO, type: 'telemetry/heartbeat', beat: 7,
    ...(ignorable === true ? { ignorable: true } : {}),
  }) + '\n'

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-resume-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 只回一句话的 mock LLM（续跑只需一次补全就能跑完一轮）。 */
function stubLlm(): LlmClient {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '回应' } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('G3-19 续跑一致性自检：链不允许静默少一段', () => {
  it('★ 续跑遇到「比代码新且可跳过」的条目 → 经 onIgnored 如实报出（不是静默丢）', async () => {
    const logFile = await tempLogFile()
    // 第 4 行（1-based，含版本头行）是一条本版本不认识的、声明了可安全跳过的事件，占 seq 3。
    await writeFile(logFile, HEADER + created() + user(2, '第一问') + future(3, true), 'utf8')

    const decision = new Context()
    const ignored: IgnoredEventInfo[] = []
    const runner = new AgentRunner()
    await runner.run({
      prompt: '第二问', sessionId: 's1', logFile, llm: stubLlm(), decision,
      onIgnored: (info) => ignored.push(info),
    })

    expect(ignored).toEqual([{ file: logFile, line: 4, type: 'telemetry/heartbeat', seq: 3 }])
    await decision.fiber.dispose()
  })

  it('★ 跳过的条目**占着 seq**：续跑接着写 seq 4，日志读完仍逐条连续（不撞号）', async () => {
    const logFile = await tempLogFile()
    await writeFile(logFile, HEADER + created() + user(2, '第一问') + future(3, true), 'utf8')

    const decision = new Context()
    const runner = new AgentRunner()
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm: stubLlm(), decision })

    const log = await EventLog.restore(logFile)
    // 被跳过的那条不在 fold 里（它没语义），但它的 seq 被续写**跳过**——这正是「不撞号」的含义。
    expect(log.snapshot().map((e) => e.seq)).toEqual([1, 2, 4, 5, 6, 7])
    // 判别式：磁盘上那条还在（我们没删没改它），重建链里却一条都没有——「少了 / 没静默藏起来」都钉住了。
    expect(await readFile(logFile, 'utf8')).toContain('telemetry/heartbeat')
    expect(log.snapshot().some((e) => (e as { type: string }).type === 'telemetry/heartbeat')).toBe(false)
    await decision.fiber.dispose()
  })

  it('★ 续跑遇到「比代码新但必需」的条目 → 拒跑（fail loud，不是静默折出错的会话）', async () => {
    const logFile = await tempLogFile()
    await writeFile(logFile, HEADER + created() + user(2, '第一问') + future(3), 'utf8')

    const decision = new Context()
    const runner = new AgentRunner()
    const err = await runner.run({
      prompt: '第二问', sessionId: 's1', logFile, llm: stubLlm(), decision,
    }).then(() => undefined, (e: unknown) => e as Error)

    expect(err).toBeInstanceOf(Error)
    expect(err?.message).toContain('更新的 harness')
    await decision.fiber.dispose()
  })

  it('正控：干净日志续跑 → onIgnored 零调用（不吵）', async () => {
    const logFile = await tempLogFile()
    await writeFile(logFile, HEADER + created() + user(2, '第一问'), 'utf8')

    const decision = new Context()
    const onIgnored = vi.fn()
    const runner = new AgentRunner()
    await runner.run({
      prompt: '第二问', sessionId: 's1', logFile, llm: stubLlm(), decision, onIgnored,
    })

    expect(onIgnored).not.toHaveBeenCalled()
    await decision.fiber.dispose()
  })
})
