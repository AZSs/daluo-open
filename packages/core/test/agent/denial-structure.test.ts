import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { bashTool } from '../../src/agent/tools/index.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { countDenials, isDeniedToolResult, POLICY_DENY_CODE } from '../../src/agent/denial.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **「边界用可表达的类型写出来」落到「拒绝」这条边界上**（`TODO.md` 的 `G10-25`；上游 `F§4.4#3`）。
 *
 * 上游那场事故（0004）的根因**不是判断写错**，而是**结果类型只能表达「一袋子子串」**：
 * 「某类失败」只能靠文案前缀 / 整行文本来认 ⇒ 文案一改、或别的东西**恰好长得像**，判定就错
 * （它们的修法是把规则升成结构 `RunnerFailureRule`）。本仓此前正踩在同一条线上：
 * `isDeniedToolResult` 只认 `权限拒绝：` 前缀 —— 一个**正常**结果只要恰好以这串开头，
 * 就会被算成「又被拒了一次」（换来一串假的熔断提醒）。
 *
 * 现在：`tool/result` 的结构化载荷带 `code: 'policy-denied'` + `reason`，**有结构就以结构为准**；
 * 文案前缀只负责人读，以及**老日志**（本字段引入前的会话）的兜底。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-deny-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

const 事件 = (output: unknown): never[] => [{ type: 'tool/result', output }] as never[]

describe('拒绝的结构化识别（G10-25：不靠文案前缀判边界）', () => {
  it('★ 有结构就以结构为准：撞前缀但 code 不是 policy-denied ⇒ 不算策略拒绝', () => {
    // 上游事故的形态：正常结果恰好长得像「拒绝」（文案以那串前缀开头）——但它带了别的 code
    const 撞前缀 = { error: '权限拒绝：这其实是某个正常工具的输出正文', code: 'tool-outcome-unknown' }
    expect(isDeniedToolResult(撞前缀), '结构说不是 ⇒ 不算（旧实现会在这儿误判）').toBe(false)
    expect(countDenials(事件(撞前缀)).total).toBe(0)
  })

  it('★ 带 code 的策略拒绝：即使文案完全不同也算拒绝，且 reason 从结构拿', () => {
    const 结构拒 = { error: '（文案随便怎么写）', code: POLICY_DENY_CODE, reason: '越界写文件' }
    expect(isDeniedToolResult(结构拒)).toBe(true)
    expect(countDenials(事件(结构拒)).lastReason, '原因从结构化字段读，不从文案切').toBe('越界写文件')
  })

  it('★ 零迁移：老日志（只有前缀、没有 code）仍算策略拒绝，原因仍能从文案切出来', () => {
    const 老结果 = { error: '权限拒绝：老会话里的拒绝' }
    expect(isDeniedToolResult(老结果)).toBe(true)
    expect(countDenials(事件(老结果))).toMatchObject({ total: 1, lastReason: '老会话里的拒绝' })
    // 老日志里的字符串形态（更早的写法）也照旧认
    expect(isDeniedToolResult('权限拒绝：字符串形态')).toBe(true)
  })

  it('★ 真闭环：真 runner 里被拒的工具调用，落盘结果带结构化 code（不是只有文案）', async () => {
    const cwd = await tempDir()
    const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
      ({ id, type: 'function', name, arguments: JSON.stringify(args) })
    let 轮 = 0
    const fetchMock = vi.fn(async () => {
      轮 += 1
      const message = 轮 === 1
        ? {
            role: 'assistant', content: null, reasoning_content: '清一下临时目录',
            // **被禁的命令** ⇒ 真 policy 那条 hook 会 deny（前缀 + 结构 code 都从这条路出）
            tool_calls: [call('b1', 'bash', { command: 'rm -rf /tmp/a' })].map((tc) => ({
              id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments },
            })),
          }
        : { role: 'assistant', content: '好吧，不读了' }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 轮 === 1 ? 'tool_calls' : 'stop', message }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    // **真 policy**（与 `denial-loop-e2e.test.ts` 同一夹具口径）：禁 'rm -rf' ⇒ 走 `pre.kind === 'deny'` 那条路
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd, forbiddenCommands: ['rm -rf'] }))
    const logFile = join(cwd, 's.jsonl')
    await new AgentRunner().run({
      prompt: '清理 /tmp/a', sessionId: 's1', logFile, llm,
      decision, tools: [bashTool], env: { cwd },
    })

    const log = await EventLog.restore(logFile)
    const 结果 = log.snapshot().find((e) => e.type === 'tool/result')
    const output = 结果?.type === 'tool/result' ? (结果.output as { code?: unknown; reason?: unknown; error?: unknown }) : {}
    expect(output.code, '真闭环：拒绝结果带结构化 code').toBe(POLICY_DENY_CODE)
    expect(typeof output.reason, '结构里带原因').toBe('string')
    expect(String(output.error), '人读文案照旧（前缀仍在）').toContain('权限拒绝：')
    // ★ 端到端：计数直接吃真日志也认得出来
    expect(countDenials(log.snapshot() as never).total).toBe(1)
  })
})
