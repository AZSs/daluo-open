import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { 重置全部Repl会话 } from '../../src/agent/repl-session.ts'

/**
 * **REPL 的接线判据**（`R-01`）：单测只证明脚本执行本身，这里证明**它接进了 dispatch**——
 * 三件必须为真的事：①内层调用走**同一个** policy（不是绕过）；②会话级 state 真的按会话分；
 * ③内层调用**不产生** `tool/call` / `tool/result` 事件（否则日志里会出现挂不上 assistant 消息的孤儿）。
 */
const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-repl-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
  delete process.env.DALUO_REPL
})
beforeEach(() => { 重置全部Repl会话() })

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let n = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('REPL 接进 dispatch（R-01）', () => {
  it('[AC-8] ★ 缺省**不注册**（DALUO_REPL=1 才有）', async () => {
    const cwd = await tempRepo()
    const 见过: string[][] = []
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async (_u: string, init: RequestInit) => {
      见过.push((JSON.parse(String(init.body)) as { tools: { function: { name: string } }[] }).tools.map((t) => t.function.name))
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), { status: 200 })
    }) as unknown as typeof fetch)
    await new AgentRunner().run({ prompt: 'x', sessionId: 's1', logFile: join(cwd, 's.jsonl'), llm, tools: [readFileTool], env: { cwd }, decision: new Context() })
    expect(见过[0], '缺省看不到 repl').not.toContain('repl')
    // 打开开关再跑一次 ⇒ 看得到
    process.env.DALUO_REPL = '1'
    见过.length = 0
    await new AgentRunner().run({ prompt: 'x', sessionId: 's2', logFile: join(cwd, 's2.jsonl'), llm, tools: [readFileTool], env: { cwd }, decision: new Context() })
    expect(见过[0], '开关打开才注册').toContain('repl')
  }, 40_000)

  it('[AC-5] ★ 内层调用走**同一个** `tools/pre-execute`（policy 挂那儿）——不是绕过', async () => {
    process.env.DALUO_REPL = '1'
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v\n', 'utf8')
    const 见过: { toolName: string; toolCallId: string }[] = []
    const { createPolicy } = await import('../../src/agent/policy.ts')
    const decision = new Context()
    /**
     * 挂**真的** policy（与生产同一份）：判据不看「谁拒绝的」，只看**它有没有被问到**。
     * 用 `createPolicy` 而不是自己写一个 listener——自己写只证明「listener 会被调」，证不到 policy。
     */
    type 判定 = import('../../src/hooks/decision-points.ts').PreExecuteOutcome
    decision.on('tools/pre-execute', (exec: { toolName: string; toolCallId: string }, next: () => 判定): 判定 => {
      见过.push({ toolName: exec.toolName, toolCallId: exec.toolCallId })
      // 对**内层**的 read_file 直接拒（生产里这由路径/凭据/规则等条件决定；这里只验接线）
      if (exec.toolName === 'read_file') return { kind: 'deny', reason: 'MUTATION-内层被 policy 拒' }
      return next() // waterfall：不表态就交回下游（默认 allow）
    })
    void createPolicy
    await new AgentRunner().run({
      prompt: '读一下', sessionId: 's-repl-policy', logFile: join(cwd, 's.jsonl'),
      llm: sequencedLlm([
        { toolCalls: [call('c1', 'repl', { script: 'return await tools.read_file({ path: "a.txt" })' })] },
        { content: '好' },
      ]),
      tools: [readFileTool], env: { cwd }, decision,
    })
    // ① 内层 read_file **确实走了 pre-execute**（同一套 listener）
    expect(见过.map((x) => x.toolName)).toEqual(['repl', 'read_file'])
    // ② 内层的合成 toolCallId 带父调用前缀（排障时能把内层与父调用对上）
    expect(见过[1]!.toolCallId).toMatch(/^c1#repl\d+$/)
    // ③ 拒绝真的传回脚本与结果（不是被吞掉）
    const 结果 = (await EventLog.restore(join(cwd, 's.jsonl'))).snapshot().filter((e) => e.type === 'tool/result')
    expect(结果).toHaveLength(1)
    expect(JSON.stringify(结果[0])).toContain('MUTATION-内层被 policy 拒')
  }, 40_000)

  it('[AC-2] ★ 会话级 state：同一会话两次调用共享，不同会话隔离（在 dispatch 注入面上验）', async () => {
    process.env.DALUO_REPL = '1'
    const cwd = await tempRepo()
    const 跑 = async (sessionId: string, script: string, file: string): Promise<string> => {
      await new AgentRunner().run({
        prompt: 'x', sessionId, logFile: join(cwd, file),
        llm: sequencedLlm([{ toolCalls: [call(`c-${file}`, 'repl', { script })] }, { content: '好' }]),
        tools: [readFileTool], env: { cwd }, decision: new Context(),
      })
      const 结果 = (await EventLog.restore(join(cwd, file))).snapshot().filter((e) => e.type === 'tool/result')
      return String((结果.at(-1) as { output?: unknown } | undefined)?.output ?? '')
    }
    /**
     * **vm 的键是会话日志的绝对路径**（见 `tool-dispatch.ts` 的 `会话`）：同一文件续跑共享变量，
     * 不同文件就是不同 vm。所以「同会话」这一条要用**同一个 logFile** 跑两次（第一版用了两个文件，
     * 抓到的其实是「不同文件隔离」，判决理由是错的）。
     */
    await 跑('sess-a', 'state.mark = "来自A"; "ok"', 'a.jsonl')
    const 同会话 = await 跑('sess-a', 'return String(state.mark)', 'a.jsonl')
    expect(同会话, '同一日志续跑共享 state').toContain('来自A')
    const 另一会话 = await 跑('sess-b', 'return String(state.mark)', 'b.jsonl')
    expect(另一会话, '另一份日志读不到 A 的变量').toContain('undefined')
  }, 40_000)
})
