import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner, type ToolEventAgent } from '../../src/agent/runner.ts'
import { resetAsyncAgentRegistry, SUBAGENTS_DIR } from '../../src/agent/async-agent.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 子执行体的工具事件**归属**（刀73）。
 *
 * 现场（实测，不是推测）：主代理派了子代理之后，父通道收到的 `onToolCall` 里混着子代理自己的
 * `read_file` —— 屏上于是出现「主代理莫名其妙调了一堆工具」。更糟的是**后台**子代理：父 run 已经
 * 返回（回合结束、状态栏回到空闲）之后，它的事件还在往父通道推，而那些 `toolCallId` 在父会话日志里
 * 根本不存在（它们在子会话的 jsonl 里）⇒ 屏上有行、日志里没有，重开会话就消失。
 *
 * 要钉住的三件事：
 * ① 主代理自己的事件**不带** `agent`（缺省即「是我」）；
 * ② 子代理的事件**带** `agent`（kind/id/label 三个都在，UI 才能标出「谁在跑」）；
 * ③ **后台**子代理的事件**一条都不进**父通道（只喂它自己的看门狗）——这是「回合结束后不再冒行」的判据。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-agent-tag-'))
  dirs.push(dir)
  return dir
}
beforeEach(() => resetAsyncAgentRegistry())
afterEach(async () => {
  resetAsyncAgentRegistry()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

const 假工具 = (name: string): Tool => ({
  name,
  description: `${name} 工具`,
  parameters: { type: 'object', properties: {} },
  readOnly: true,
  run: async () => ({ kind: 'success', output: `${name}-ok` }),
})

/** 预置响应序列（同 `subagent-roles-wiring.test.ts` 的桩）；`延迟` 用来把后台子代理拉长到主 run 之后。 */
function 捕获Llm(responses: { content?: string | null; toolCalls?: LlmToolCall[]; usage?: { prompt_tokens: number; completion_tokens: number; cached_tokens?: number } }[], 延迟毫秒 = 0) {
  let n = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    if (延迟毫秒 > 0 && n > 2) await new Promise((res) => setTimeout(res, 延迟毫秒))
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
      ...(r.usage !== undefined ? { usage: r.usage } : {}),
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'main-model' }, fetchMock as unknown as typeof fetch)
  return { llm }
}

const 角色 = [{ name: 'log-forensics', persona: '你是日志取证者', tools: ['read_file'] }]

describe('刀73：子执行体的工具事件带归属，后台的不混进父通道', () => {
  it('★ 前台子代理：父通道**收得到**它的工具事件，且带 `agent`（kind/id/label）；主代理自己的不带', async () => {
    const dir = await tempDir()
    const { llm } = 捕获Llm([
      { toolCalls: [{ id: 'c1', type: 'function', name: 'subagent', arguments: JSON.stringify({ task: '看日志', role: 'log-forensics' }) }] },
      { toolCalls: [{ id: 'c2', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: '/tmp/x.txt' }) }] },
      { content: '读完了' },
      { content: '汇总完成' },
    ])
    const logFile = join(dir, 'main.jsonl')
    const 事件: { toolName: string; agent?: ToolEventAgent }[] = []
    const result = await new AgentRunner().run({
      prompt: '派子代理', sessionId: 'main_tag_1', logFile, llm, decision: new Context(),
      tools: [假工具('read_file')], enableSubagent: true, subagentRoles: 角色,
      onToolCall: (e) => 事件.push({ toolName: e.toolName, ...(e.agent !== undefined ? { agent: e.agent } : {}) }),
      onToolResult: (e) => 事件.push({ toolName: e.toolName, ...(e.agent !== undefined ? { agent: e.agent } : {}) }),
    })
    expect(result.reply).toBe('汇总完成')

    const 派活 = 事件.find((e) => e.toolName === 'subagent')
    expect(派活, '主代理派活那次调用照旧在通道里').toBeDefined()
    expect(派活?.agent, '主代理自己的事件**不带** agent（缺省 = 是我）').toBeUndefined()

    const 子的 = 事件.filter((e) => e.toolName === 'read_file')
    expect(子的.length, '子代理的 read_file call + result 都到通道里').toBeGreaterThanOrEqual(2)
    // 归属三件套：`id` 是子会话 id（父日志的 subagent/start 有它），`label` 是角色名
    const log = await EventLog.restore(logFile)
    const start = log.snapshot().find((e) => e.type === 'subagent/start')
    const 子会话 = (start as { subagentId: string }).subagentId
    for (const e of 子的) {
      expect(e.agent?.kind, 'kind 是 subagent（验证者/成员另有 kind）').toBe('subagent')
      expect(e.agent?.id, 'id = 子会话 id（能与 subagent/start 对上）').toBe(子会话)
      expect(e.agent?.label, 'label = 角色名（UI 只印它，不印 sub-<uuid>）').toBe('log-forensics')
    }
  })

  it('★ 后台子代理：父通道**一条都不收**（回合结束后屏上不再冒工具行，那些 id 在父日志里不存在）', async () => {
    const dir = await tempDir()
    const { llm } = 捕获Llm([
      {
        toolCalls: [{
          id: 'c1', type: 'function', name: 'subagent',
          arguments: JSON.stringify({ task: '后台活', role: 'log-forensics', run_in_background: true }),
        }],
      },
      { content: '已启动后台子代理' },
      { toolCalls: [{ id: 'bg1', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: '/tmp/bg.txt' }) }] },
      { content: '后台读完了' },
    ], 120)
    const 事件: string[] = []
    const result = await new AgentRunner().run({
      prompt: '起后台子代理', sessionId: 'main_tag_2', logFile: join(dir, 'main.jsonl'), llm,
      decision: new Context(), tools: [假工具('read_file')], enableSubagent: true, subagentRoles: 角色,
      onToolCall: (e) => 事件.push(e.toolName),
      onToolResult: (e) => 事件.push(e.toolName),
    })
    expect(result.reply).toContain('已启动')
    // 主 run 已返回 = 回合结束。给后台子代理足够时间把它的 read_file 跑完（mock 延迟 120ms）。
    await new Promise((r) => setTimeout(r, 900))
    expect(事件.filter((n) => n === 'read_file'), '后台子代理的事件一条都不该进父通道').toEqual([])
    expect(事件, '主代理自己那次 subagent 调用照旧在').toContain('subagent')

    /**
     * **后台子代理没有人工确认通道**（2026-11-25，对齐 claudecode `canShowPermissionPrompts=!isAsync`
     * 与 codex 的 `AskForApproval::Never`）：ask 通道不继承 ⇒ 需要批准的操作走 policy 的 fail-safe 拒；
     * 同时子会话提示里要写明这件事，否则模型会拿一条注定被拒的命令反复重试。
     */
    const 父日志 = await EventLog.restore(join(dir, 'main.jsonl'))
    const start = 父日志.snapshot().find((e) => e.type === 'subagent/start')
    const 子会话 = (start as { subagentId: string }).subagentId
    const 子日志 = await readFile(join(SUBAGENTS_DIR, `${子会话}.jsonl`), 'utf8')
    expect(子日志, '子会话里写明了后台纪律').toContain('后台运行纪律')
    expect(子日志).toContain('没有人能当场回答你的确认请求')
  })

  it('★ 后台不继承 ask 通道（接线：三个通道都受静默闸控制）', async () => {
    const src = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'agent', 'runner.ts'), 'utf8')
    expect(src).toContain('静默 !== true && input.askUser')
    expect(src).toContain('静默 !== true && input.askPermission')
    expect(src).toContain('静默 !== true && input.sessionGrants')
  })
})

/**
 * 活动面板要的两格数据（2026-11-25）：**父调用 id**（把子执行体挂回父卡 / 父卡收尾时撤行）与
 * **子运行的实测 usage**（`↓ N tokens`，对齐 claudecode）。两者都必须**带归属**回传——
 * 只有 id 与 token 数、没有归属，壳就没法知道「这些数属于哪一行」。
 */
describe('活动面板：子执行体带回 parentCallId 与 usage', () => {
  it('★ 子代理事件的 agent 带 parentCallId；usage 经 onAgentUsage 带上归属回传', async () => {
    const dir = await tempDir()
    const { llm } = 捕获Llm([
      { toolCalls: [{ id: 'c-parent', type: 'function', name: 'subagent', arguments: JSON.stringify({ task: '看日志', role: 'log-forensics' }) }] },
      { toolCalls: [{ id: 'c2', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: '/tmp/x.txt' }) }], usage: { prompt_tokens: 20_000, completion_tokens: 300, cached_tokens: 12_000 } },
      { content: '读完了', usage: { prompt_tokens: 21_000, completion_tokens: 150 } },
      { content: '汇总完成', usage: { prompt_tokens: 40_000, completion_tokens: 200 } },
    ])
    const logFile = join(dir, 'main.jsonl')
    const 子事件: { toolName: string; agent?: ToolEventAgent }[] = []
    const 子用量: { agent: ToolEventAgent; promptTokens: number; completionTokens: number }[] = []
    const result = await new AgentRunner().run({
      prompt: '派子代理', sessionId: 'main_usage_1', logFile, llm, decision: new Context(),
      tools: [假工具('read_file')], enableSubagent: true, subagentRoles: 角色,
      onToolCall: (e) => { if (e.agent !== undefined) 子事件.push({ toolName: e.toolName, agent: e.agent }) },
      onAgentUsage: (e) => 子用量.push({ agent: e.agent, promptTokens: e.promptTokens, completionTokens: e.completionTokens }),
    })
    expect(result.reply).toBe('汇总完成')

    const log = await EventLog.restore(logFile)
    const start = log.snapshot().find((e) => e.type === 'subagent/start')
    const 子会话 = (start as { subagentId: string }).subagentId

    expect(子事件.length).toBeGreaterThan(0)
    for (const e of 子事件) {
      expect(e.agent?.parentCallId, '哪一次调用派的（父调用 id）').toBe('c-parent')
      expect(e.agent?.id).toBe(子会话)
    }
    // usage：子运行每轮一条，全部带归属；**主代理自己的两轮不进这里**
    expect(子用量.length, '子的两轮请求各一条').toBe(2)
    for (const u of 子用量) {
      expect(u.agent.id).toBe(子会话)
      expect(u.agent.parentCallId).toBe('c-parent')
      expect(u.promptTokens).toBeGreaterThan(0)
    }
    expect(子用量.reduce((n, u) => n + u.promptTokens, 0), '两轮合计 = 41k').toBe(41_000)
  })
})
