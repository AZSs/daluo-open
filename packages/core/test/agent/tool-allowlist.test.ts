import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **全量工具白名单**（`spec/agent-profiles.md` 的 `toolAllowlist`）。
 *
 * 要钉的是一件装配方收不到的事：`tools`（装配目录）只决定**注册什么**，而 subagent / workflow /
 * goal / skill / team 这些**工厂工具由 runner 按开关内部注册**——只收窄 `tools`，「这个 agent 只能读」
 * 的档仍然拿得到派子代理、改文件的手段。所以判据看三处：
 * ①模型面（请求里的 tools 数组）②**派发面**（模型硬调被挡的名字 ⇒ 不执行）③完成门（被挡掉的 goal
 * 不要求表态——否则档会把 run 拦死在门口）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-allowlist-'))
  dirs.push(dir)
  return dir
}

const 假工具 = (name: string): Tool => ({
  name,
  description: `${name} 工具`,
  parameters: { type: 'object', properties: {} },
  readOnly: true,
  run: async () => ({ kind: 'success', output: `${name}-ok` }),
})

type 请求体 = { tools?: { function?: { name?: string } }[]; messages?: { role?: string; content?: unknown }[] }

/** 假 provider：按预置响应序列回放，并记下每次请求体（工具面与工具结果都在里面）。 */
function 捕获Llm(responses: { text?: string; toolName?: string; args?: Record<string, unknown> }[]) {
  let n = 0
  const 请求: 请求体[] = []
  const impl = (async (_url: string, init?: { body?: unknown }) => {
    请求.push(JSON.parse(String(init?.body ?? '{}')) as 请求体)
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    const message = r.toolName !== undefined
      ? {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: `c${n}`, type: 'function', function: { name: r.toolName, arguments: JSON.stringify(r.args ?? {}) } }],
      }
      : { role: 'assistant', content: r.text ?? '好' }
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: r.toolName !== undefined ? 'tool_calls' : 'stop', message }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl), 请求 }
}

const 工具名 = (r: 请求体): string[] => (r.tools ?? []).map((t) => t.function?.name ?? '').sort()

describe('toolAllowlist（档的白名单）', () => {
  it('★ 名单外的工具：模型面上没有，**派发面也调不动**（工厂工具一并受约束）', async () => {
    const dir = await tempDir()
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    // 第一轮：模型硬调一个被挡掉的工具（todo_write 由 runner 按开关内部注册，不在装配目录里）
    const { llm, 请求 } = 捕获Llm([{ toolName: 'todo_write', args: { todos: [] } }, { text: '好' }])
    const out = await new AgentRunner().run({
      prompt: '干活',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [假工具('read_file'), 假工具('grep')],
      toolAllowlist: ['read_file', 'grep'],
    })
    expect(工具名(请求[0]!), '模型面只剩白名单里的').toEqual(['grep', 'read_file'])
    // 派发面：第二次请求的消息里带着「未注册工具」的工具结果——说明它真的没被执行
    const 全文 = JSON.stringify(请求[1]!.messages ?? [])
    expect(全文, '被挡的工具调用落到"未注册"而不是执行').toContain('未注册工具')
    const log = await EventLog.restore(logFile)
    const 工具结果s = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(JSON.stringify(工具结果s), '日志里也是"未注册工具"——它真的没被执行').toContain('未注册工具')
    expect(out.stopReason).not.toBe('goal-incomplete')
    await decision.fiber.dispose()
  }, 60_000)

  it('阴性：不给白名单 ⇒ 工厂工具照旧在模型面上（缺省行为逐字不变）', async () => {
    const dir = await tempDir()
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const { llm, 请求 } = 捕获Llm([{ text: '好' }])
    await new AgentRunner().run({ prompt: '随便问', sessionId: 's1', logFile, llm, decision, tools: [假工具('read_file')] })
    expect(工具名(请求[0]!)).toContain('todo_write')
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 白名单挡掉 goal ⇒ 会话里已有活跃目标也不判「未表态」（否则档会把 run 拦死在门口）', async () => {
    const dir = await tempDir()
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()
    const 建目标 = 捕获Llm([{ toolName: 'goal', args: { operation: 'create', objective: '把事办成' } }, { text: '好' }])
    await runner.run({ prompt: '开工', sessionId: 's1', logFile, llm: 建目标.llm, decision, requireGoalCompletion: true })
    const goal = (await EventLog.restore(logFile)).state.goal
    expect(goal?.status, '前置：日志里真有一个活跃目标').toBe('active')

    // 对照：同样挡掉工具面以外什么都不改，但**不给白名单** ⇒ 该判未表态（这一条保证下面的绿不是空判据）
    const 对照 = 捕获Llm([{ text: '好' }])
    const 对照结果 = await runner.run({ prompt: '继续', sessionId: 's1', logFile, llm: 对照.llm, decision, requireGoalCompletion: true })
    expect(对照结果.stopReason, '没有白名单时 goal 未表态照旧要判').toBe('goal-incomplete')

    const { llm, 请求 } = 捕获Llm([{ text: '好' }])
    const 结果 = await runner.run({
      prompt: '继续',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      requireGoalCompletion: true,
      toolAllowlist: ['read_file'],
    })
    expect(工具名(请求[0]!), '模型已经拿不到 goal').not.toContain('goal')
    expect(结果.stopReason, '拿不到表态手段就不该要求表态').not.toBe('goal-incomplete')
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 白名单挡掉 verify_work ⇒ 不要求「独立验证」（同一条「不能要求提供不了的手段」）', async () => {
    const dir = await tempDir()
    const decision = new Context()
    const 写文件: Tool = {
      name: 'write_file',
      description: '写文件',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      readOnly: false,
      run: async () => ({ kind: 'success', output: 'ok' }),
    }
    const 跑一轮 = async (extra: { toolAllowlist?: readonly string[] }) => {
      const logFile = join(dir, `s-${extra.toolAllowlist === undefined ? 'all' : 'narrow'}.jsonl`)
      const { llm } = 捕获Llm([{ toolName: 'write_file', args: { path: join(dir, 'a.ts') } }, { text: '改好了' }])
      return new AgentRunner().run({
        prompt: '改一下', sessionId: 's1', logFile, llm, decision, tools: [写文件], enableSubagent: true, ...extra,
      })
    }
    // 对照：工具面完整时，改过文件却没有独立验证 ⇒ 该提「独立验证」
    const 对照 = await 跑一轮({})
    expect(对照.reply, '工具在就该要').toContain('独立验证')
    const 收窄 = await 跑一轮({ toolAllowlist: ['write_file'] })
    expect(收窄.reply, '拿不到 verify_work 就不该要独立验证').not.toContain('独立验证')
    expect(收窄.reply, '命令级的验证门照旧要（不是整道门失效）').toContain('未检测到')
    await decision.fiber.dispose()
  }, 60_000)
})
