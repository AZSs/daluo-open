import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * `--plan` 显式入口（spec/plan-mode.md 演进节）：把「进入计划模式」从**模型的自觉**变成
 * **用户的显式选择**。动机（实测）：自主进入率不稳（四轮 3/3、1/3、4/4、1/3）——不进则整条链
 * （只读护栏/提醒/kick/收尾）都不生效；上游六家也都是「用户显式切换模式」。
 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-startplan-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const stubWrite: Tool = {
  name: 'stub_write',
  readOnly: false,
  description: 'write stub',
  parameters: { type: 'object', properties: {}, required: [] },
  async run() { return { kind: 'success', output: 'ok' } },
}

describe('startInPlanMode（--plan 的 runner 接缝）', () => {
  it('★ 首事件含 plan/mode{active:true}，且首个 request 就带计划模式上下文块', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let firstBody = ''
    const fetchMock = vi.fn(async (_u: string, init: { body?: string }) => {
      if (!firstBody) firstBody = String(init?.body ?? '')
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    await new AgentRunner().run({
      prompt: '给我一份计划',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [stubWrite],
      startInPlanMode: true,
      env: { cwd: '/tmp' },
    })
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().slice(0, 3).map((e) => e.type)
    expect(types).toContain('plan/mode')
    expect(log.state.planMode).toBe(true)
    // 首个请求就带计划块（不靠模型自觉进）
    expect(firstBody).toContain('计划模式')
    await decision.fiber.dispose()
  }, 30_000)

  it('★ 护栏生效：plan 模式下写类工具被拒（除了计划文件）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { createPolicy } = await import('../../src/agent/policy.ts')
    decision.on('tools/pre-execute', createPolicy({ cwd: '/tmp', forbiddenCommands: [] }))
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      return new Response(JSON.stringify({
        choices: [{
          index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant', content: n === 1 ? null : '好',
            ...(n === 1 ? { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'stub_write', arguments: '{}' } }] } : {}),
          },
        }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    await new AgentRunner().run({
      prompt: '给我一份计划', sessionId: 's1', logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision, tools: [stubWrite], startInPlanMode: true,
    })
    const log = await EventLog.restore(logFile)
    const r = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c1')
    expect(JSON.stringify(r?.type === 'tool/result' ? r.output : '')).toContain('只读')
    await decision.fiber.dispose()
  }, 30_000)

  it('零回归：不传 startInPlanMode → 日志无 plan/mode、模型可写', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200 })) as unknown as typeof fetch
    await new AgentRunner().run({
      prompt: '问答', sessionId: 's1', logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision, tools: [stubWrite],
    })
    const log = await EventLog.restore(logFile)
    expect(log.state.planMode).toBe(false)
    expect(log.snapshot().some((e) => e.type === 'plan/mode')).toBe(false)
    await decision.fiber.dispose()
  }, 30_000)
})
