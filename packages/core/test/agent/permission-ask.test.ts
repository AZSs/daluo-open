import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { writeFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/** C1 权限 ask（spec/c1-permission-ask.md）：ask 命中 → askUser 确认 allow 执行 / deny 拒；无通道 fail-safe deny。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ask-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** mock LLM：首响应让 agent 调 write_file 写 <path>，次响应文本收尾。 */
function toolCallLlm(path: string): { llm: LlmClient; fetchMock: ReturnType<typeof vi.fn> } {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: 'tool_calls',
        message: {
          role: 'assistant', content: null,
          tool_calls: [{ id: 'call_env', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path, content: 'ASK=1' }) } }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '已处理' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

async function runWithAsk(opts: { dir: string; askUser?: (q: string) => Promise<boolean> }): Promise<{
  log: EventLog
  questions: string[]
  envWritten: boolean
}> {
  const envPath = join(opts.dir, '.env')
  const { llm } = toolCallLlm(envPath)
  const decision = new Context()
  // ask 规则：write_file 到 .env → 问用户（非直接放行）
  decision.on('tools/pre-execute', createPolicy({ cwd: opts.dir, forbiddenCommands: [], enableBashSandbox: false, ask: { paths: ['.env'] } }))
  const questions: string[] = []
  const askUser = opts.askUser
    ? async (q: string): Promise<boolean> => { questions.push(q); return opts.askUser!(q) }
    : undefined
  const logFile = join(opts.dir, 's.jsonl')
  const reply = await new AgentRunner().run({
    prompt: '写 .env', sessionId: 's', logFile,
    llm, decision, tools: [writeFileTool], askUser,
    // 本用例只测权限 ask 通道；完成契约有自己的 E2E（goal-completion.test.ts）——否则提醒
    // 轮次会把这里的两次响应序列耗光。**两块标志都要给**（2026-09-16 拆开）：
    // `requireVerifiedCompletion: false` 关验证核验（写 .env 属「改过非文档文件」，缺省会纠正），
    // `requireGoalCompletion: false` 关目标模式（它本就缺省关，这里写明是刻意的）。
    requireGoalCompletion: false,
    requireVerifiedCompletion: false,
  })
  await decision.fiber.dispose()
  let envWritten = false
  try {
    envWritten = (await readFile(envPath, 'utf8')) === 'ASK=1'
  } catch {
    envWritten = false // 工具未执行（deny）→ 文件不存在
  }
  return { log: await EventLog.restore(logFile), questions, envWritten }
}

/** 从 log 取 write_file 的 tool/result output。 */
function writeResult(log: EventLog): unknown {
  const e = log.snapshot().find((ev) => ev.type === 'tool/result')
  return e?.type === 'tool/result' ? e.output : undefined
}

describe('C1 权限 ask 集成（executeCall + askUser）', () => {
  it('askUser allow → 工具真执行（.env 被写，tool/result 非 error）', async () => {
    const dir = await tempDir()
    const { log, questions, envWritten } = await runWithAsk({ dir, askUser: async () => true })
    expect(envWritten).toBe(true) // 文件真被写 = 工具真执行
    expect(writeResult(log)).not.toMatchObject({ error: expect.anything() })
    expect(questions.length).toBe(1)
    expect(questions[0]).toContain('.env') // askUser 收到提问文本
  })

  it('askUser deny → tool/result error「用户拒绝」，.env 未被写', async () => {
    const dir = await tempDir()
    const { log, envWritten } = await runWithAsk({ dir, askUser: async () => false })
    expect(envWritten).toBe(false)
    expect(writeResult(log)).toMatchObject({ error: expect.stringContaining('用户拒绝') })
  })

  it('无 askUser（run/server 缺省）→ ask 命中 fail-safe deny（不悄悄放行）', async () => {
    const dir = await tempDir()
    const { log, envWritten } = await runWithAsk({ dir }) // 不传 askUser
    expect(envWritten).toBe(false)
    expect(writeResult(log)).toMatchObject({ error: expect.stringContaining('无交互通道') })
  })

  it('ask 哨兵不进事件日志（tool/result 无 __policyAsk 残留）', async () => {
    const dir = await tempDir()
    const { log } = await runWithAsk({ dir, askUser: async () => true })
    expect(JSON.stringify(log.snapshot())).not.toContain('__policyAsk')
  })
})
