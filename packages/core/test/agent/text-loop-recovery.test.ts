import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * textLoop 真实接入 E2E（spec/scheduler.md 演进「textLoop 接真实主链」）。
 *
 * **前置事实**（2026-09-14 实测；2026-09-16 复核后改口径）：`completion-guard` 会把文本出口
 * 回归 request 并 append `[system 纠正]`（`completion-guard.ts:512-523`），默认最多 2 次
 * （`completion-guard.ts:44`）——于是「单轮生成即停、结构上无 ≥3 条连续文本源」这条
 * 原「不必接 textLoop」的理由**不再成立**：纠正循环本身就会造出连续多段 assistant 文本。
 * **制造这个循环的闸自 2026-09-16 起是「验证核验」**（改过非文档文件 → 没跑过成功的验证就纠正）；
 * 目标模式已改判为**用户显式开启**（缺省关），故本用例用 `edit` 假工具来驱动循环，
 * 而不是靠旧的「动过手必须声明完成」。
 *
 * **真实缺口**：模型对每次纠正都回**同一段文本**时，纠正循环只是在重复同一句话
 * （同样的输入 → 同样的输出），没有别的信号打破它，只能等 nudges 耗尽。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-text-loop-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应（超出后重复最后一条）的 mock LLM。 */
function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): {
  llm: LlmClient
  fetchMock: ReturnType<typeof vi.fn>
} {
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
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

/**
 * 假工具：非只读，执行不落地（不需要真文件）。
 * 名字取 `edit`（**改动类工具名**）——这是刻意的：目标模式缺省关之后，能把文本出口一次次
 * 顶回 request 的只剩**验证核验**（改过非文档文件 → 没跑过成功的验证就纠正，上限 2 次）。
 * textLoop 要验的是「纠正循环造出连续多段 assistant 文本时能不能识别复读」，与是哪条契约
 * 在制造这个循环无关；用 `edit` 才让这条链在缺省装配下真的转起来（用无名假工具会一轮即停）。
 */
function fakeTool(name: string): Tool {
  return {
    name,
    description: 'test stub',
    parameters: { type: 'object', properties: {} },
    readOnly: false,
    run: async () => ({ kind: 'success', output: 'ok' }),
  }
}

/** 纠正消息（`[system 纠正]` 前缀）的文本列表。 */
function corrections(log: EventLog): string[] {
  return log
    .snapshot()
    .filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    .map((e) => (e as { content: string }).content)
}

describe('textLoop 真实接入（重复文本 → 兜底，而非等 nudges 耗尽）', () => {
  it('★ 调工具不表态 + 每次纠正都回同一段文本 → textLoop 介入并如实收尾（不死循环）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    // 模型对每一次纠正都回**完全相同**的一段文本——纠正循环给不出新信号。
    // 注意 runs 只数**文本出口段**：tool_calls 轮的消息只落 tool-call 块、文本被丢弃
    // （`request-step.ts:266-269`），故第 ① 轮的 content 不进 runs（下面第 3 段才越阈值）。
    const SAME = '我已经把改动完成了，一切正常。'
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })] }, // ① 动过手（非只读工具）→ tool-dispatch
      { content: SAME }, // ② 纯文本、不表态 → runs=1，验证核验纠正 ①
      { content: SAME }, // ③ runs=2，仍没跑验证 → 验证核验纠正 ②
      { content: SAME }, // ④ runs=3 → 越过阈值 → textLoop 命中 → 换措辞纠正
      { content: SAME }, // ⑤ 仍同 → 恢复 ②
      { content: SAME }, // ⑥ 仍同 → 恢复超限 → 如实收尾
    ])
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '把这个功能做完',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [fakeTool('edit')],
    })

    const log = await EventLog.restore(logFile)
    const all = corrections(log)

    // textLoop 的纠正（措辞与完成契约的「未声明完成」不同）真落了日志
    expect(all.some((c) => c.includes('重复输出'))).toBe(true)
    // 有界：6 次 LLM 往返后由 recover 上限收束——若无上限，detect→recover→request 会无限回环
    expect(fetchMock.mock.calls.length).toBe(6)
    // 完成契约（这里是验证核验）同时也在发纠正（两条闸各司其职，不是互相顶替）
    expect(all.some((c) => !c.includes('重复输出'))).toBe(true)
    expect(result.reply).toContain(SAME)
    await decision.fiber.dispose()
  })

  it('每轮回不同文本 → textLoop 静默（正常完成契约往返不受影响）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = llmWith([
      { toolCalls: [call('c1', 'edit', { path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })], content: '先动手改一下（第 1 轮）。' },
      { content: '改动完成，我看看结果（第 2 轮）。' },
      { content: '再确认一遍效果（第 3 轮）。' },
      { content: '最终结论：已经全部就绪（第 4 轮）。' },
    ])
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '把这个功能做完',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [fakeTool('edit')],
    })

    const log = await EventLog.restore(logFile)
    // 文本各不相同 → 不是循环，textLoop 一次都不该出声（勿把「正常的多次汇报」当复读）
    expect(corrections(log).some((c) => c.includes('重复输出'))).toBe(false)
    expect(fetchMock.mock.calls.length).toBe(4)
    await decision.fiber.dispose()
  })
})
