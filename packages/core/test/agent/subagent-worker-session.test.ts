/**
 * G5-01 收口：子代理「独立 worker 会话」三骨架（spec/a3-subagent.md 演进节）。
 *
 * 骨架（上游三句）：**独立上下文窗口**（`C-competitors.md:48`,:837）、**独立工具集**、
 * **只回最终结果 / 返回汇总结论而非中间输出**（`C-competitors.md:300`,:837）；A§4.1 那句是
 * 「以独立 worker 会话承载（不是同会话内换角色）」（`A-docs.md:257`）。
 *
 * **为什么单开一个文件**：既有判据各钉一角——`subagent.test.ts` 钉「父**日志**的事件序列」与
 * 「子任务文本只进子 log」、`subagent-roles-wiring.test.ts` 钉「子代理发给模型的 tools 清单」、
 * `fold.test.ts` 钉「subagent 事件不改变投影」。而「子代理的中间产物有没有回父」这件事，
 * **只有父真正发出去的那份请求体**才判得准——本仓口径：解析结果不算证据，被消费的那份数据才算
 * （`subagent-roles-wiring.test.ts:17-19` 同款理由）。
 *
 * ★ = 最关键的那几条。
 */
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { SUBAGENTS_DIR } from '../../src/agent/async-agent.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-worker-session-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 子代理**中间产物**的两个哨兵（子会话独有的载荷）。父那一侧的请求体/日志里出现它们 = 泄漏。 */
const 读哨兵 = 'CHILD_READ_PAYLOAD_9f2c'
const 搜哨兵 = 'CHILD_GREP_PAYLOAD_4b1e'
const 父任务 = '父任务：先派子代理去探索'
const 子任务 = '子任务：读 x.txt 再搜一遍'
const 子结论 = '子代理的最终结论（只有这一句该回父）'

const 假工具 = (name: string, 输出: string, readOnly = true): Tool => ({
  name,
  description: `${name} 工具`,
  parameters: { type: 'object', properties: {} },
  readOnly,
  run: async () => ({ kind: 'success', output: 输出 }),
})

type 请求体 = { model?: string; tools?: { function?: { name?: string } }[]; messages?: { role?: string; content?: unknown }[] }
const 名字 = (r: 请求体): string[] => (r.tools ?? []).map((t) => t.function?.name ?? '')
const 是子请求 = (r: 请求体): boolean => (r.messages ?? []).some((m) => m.role === 'user' && m.content === 子任务)
const 是父请求 = (r: 请求体): boolean => (r.messages ?? []).some((m) => m.role === 'user' && m.content === 父任务)

/** 预置响应序列 + 捕获**每一次**请求体（父与子打同一个 fetch，按序交错）。 */
function 捕获Llm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]) {
  let n = 0
  const 请求: 请求体[] = []
  const fetchMock = vi.fn(async (_url: string, init?: { body?: unknown }) => {
    if (typeof init?.body === 'string') 请求.push(JSON.parse(init.body) as 请求体)
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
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
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'main-model' }, fetchMock as unknown as typeof fetch)
  return { llm, 请求 }
}

/**
 * 跑一轮：父派子代理 → 子代理调两次工具（留下**中间产物**）→ 子回报结论 → 父汇总。
 * 返回两侧请求体与两侧日志正文（都从盘上读；子日志按父日志里的 `subagentId` **精确**定位，
 * 不用「目录增量」——并行测试也会往 `SUBAGENTS_DIR` 写，增量法会串台）。
 */
async function 跑一轮(opts: { 子工具子集?: readonly string[] } = {}) {
  const dir = await tempDir()
  const { llm, 请求 } = 捕获Llm([
    // ① 父首轮：派子代理
    { toolCalls: [{ id: 'c1', type: 'function' as const, name: 'subagent', arguments: JSON.stringify({ task: 子任务, ...(opts.子工具子集 !== undefined ? { tools: opts.子工具子集 } : {}) }) }] },
    // ② 子首轮：读（中间产物 1）
    { toolCalls: [{ id: 'c2', type: 'function' as const, name: 'read', arguments: JSON.stringify({ path: 'x.txt' }) }] },
    // ③ 子次轮：搜（中间产物 2）
    { toolCalls: [{ id: 'c3', type: 'function' as const, name: 'grep', arguments: JSON.stringify({ pattern: 'needle' }) }] },
    // ④ 子末轮：回报结论
    { content: 子结论 },
    // ⑤ 父末轮：汇总
    { content: '父汇总完成' },
  ])
  const logFile = join(dir, 'main.jsonl')
  const decision = new Context()
  const result = await new AgentRunner().run({
    prompt: 父任务,
    sessionId: 'main_worker_1',
    logFile,
    llm,
    decision,
    tools: [假工具('read', 读哨兵), 假工具('grep', 搜哨兵), 假工具('write', 'write-ok', false)],
    enableSubagent: true,
    requireGoalCompletion: false,
  })
  await decision.fiber.dispose()

  const 父日志 = await readFile(logFile, 'utf8')
  const 事件 = 父日志.trim().split('\n').map((l) => JSON.parse(l) as { type: string; subagentId?: string })
  const start = 事件.find((e) => e.type === 'subagent/start')
  expect(start?.subagentId).toBeTruthy()
  const 子日志 = await readFile(join(SUBAGENTS_DIR, `${start!.subagentId}.jsonl`), 'utf8')

  const 子请求 = 请求.filter(是子请求)
  const 父请求 = 请求.filter(是父请求)
  const 父末请求 = 父请求[父请求.length - 1]!
  return { result, 请求, 子请求, 父请求, 父末请求, 父日志, 子日志, 父事件: 事件 }
}

describe('★ G5-01 子代理独立 worker 会话：三骨架', () => {
  it('★ 只回最终结果：父的下一轮请求体里只有子的最终 reply，**没有**子的中间产物', async () => {
    const { 父请求, 子请求, 父末请求 } = await 跑一轮()
    // 前提：两侧都真跑到了（否则下面的「没有」是空口白话）
    expect(子请求.length).toBeGreaterThanOrEqual(3) // 子：首轮 + 带 tool/result 的两轮
    expect(父请求.length).toBe(2) // 父：派子代理那轮 + 汇总那轮

    const 父末 = JSON.stringify(父末请求)
    expect(父末).not.toContain(读哨兵)
    expect(父末).not.toContain(搜哨兵)
    // 正例：父确实拿到了子的结论（不是「因为什么都没回所以没泄漏」）。
    // 父这一侧只应有**一条** tool 消息 = 子代理这次调用的结果（工具结果在请求体里是带引号的 JSON 串）。
    const tool消息 = (父末请求.messages ?? []).filter((m) => m.role === 'tool')
    expect(tool消息).toHaveLength(1)
    expect(JSON.stringify(tool消息[0]?.content)).toContain(子结论)
  })

  it('★ 独立上下文窗口：子的首次请求不含父的对话（父任务原话不在子里）', async () => {
    const { 子请求, 父请求 } = await 跑一轮()
    // 守卫：变异把子请求「认不出来」时，要红成**断言失败**而不是 `undefined.messages` 的 TypeError
    expect(子请求.length).toBeGreaterThanOrEqual(1)
    const 子首次 = 子请求[0]!
    expect(子首次.messages?.[0]?.role).toBe('system')
    // 子的会话从**空上下文**开始：第一条 user 就是委派任务，父的提示词与父的轮次都不在
    const 子的user = (子首次.messages ?? []).filter((m) => m.role === 'user')
    expect(子的user[0]?.content).toBe(子任务)
    expect(JSON.stringify(子首次)).not.toContain(父任务)
    expect(JSON.stringify(子首次)).not.toContain('父汇总')
    // 对照：父那侧确实有父任务（证明上面的「不含」不是因为两边都空）
    expect(JSON.stringify(父请求[0])).toContain(父任务)
  })

  it('★ 独立工具集：子的请求 tools 里没有工厂工具（单层防递归在**请求体**上可见）', async () => {
    const { 子请求, 父请求 } = await 跑一轮()
    expect(子请求.length).toBeGreaterThanOrEqual(1)
    const 父工具名 = 名字(父请求[0]!)
    const 子工具名 = 名字(子请求[0]!)

    for (const 工厂工具 of ['subagent', 'subagent_stop', 'subagent_send', 'verify_work']) {
      expect(父工具名).toContain(工厂工具)
      expect(子工具名).not.toContain(工厂工具)
    }
    // 子工具面是父的子集（不是另一套平行的注册表）
    for (const n of 子工具名) expect(父工具名).toContain(n)
  })

  it('★ 独立工具集：模型传的 tools 子集在子代理里真的生效（收窄到那一件）', async () => {
    const { 子请求, 父请求 } = await 跑一轮({ 子工具子集: ['read'] })
    expect(子请求.length).toBeGreaterThanOrEqual(1)
    const 子工具名 = 名字(子请求[0]!)
    expect(子工具名).toContain('read')
    expect(子工具名).not.toContain('grep')
    expect(子工具名).not.toContain('write')
    // 旧名也不能漏（数组 toContain 是严格相等，`write_file` 不会被 `write` 抓到）
    expect(子工具名).not.toContain('write')
    expect(子工具名, '旧名泄漏').not.toContain('write_file')
    expect(名字(父请求[0]!)).toContain('grep') // 对照：父那边 still 有
  })

  it('★ 中间产物只进子会话日志：父日志里没有子的中间 tool/result', async () => {
    const { 子日志, 父日志, 父事件 } = await 跑一轮()
    expect(子日志).toContain(读哨兵)
    expect(子日志).toContain(搜哨兵)
    expect(父日志).not.toContain(读哨兵)
    expect(父日志).not.toContain(搜哨兵)
    // 父日志里留的只有「发起 + 回报」成对的两条（审计面），且 report 的 result 就是子的结论
    const 类型 = 父事件.map((e) => e.type)
    expect(类型).toContain('subagent/start')
    expect(类型).toContain('subagent/report')
    expect(父日志).toContain(子结论)
    // 子在父日志里留下的 tool/result 只有**子代理这一次调用**本身，不含子的内部工具
    const 父侧tool结果 = 父事件.filter((e) => e.type === 'tool/result')
    expect(父侧tool结果).toHaveLength(1)
  })
})
