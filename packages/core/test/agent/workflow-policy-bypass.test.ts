/**
 * workflow 门命令与 policy 的集成判据（**缺陷登记测试**）。
 *
 * 断言的是 **当前实现的有缺陷行为**：波间门/复现门执行命令时走的是装配方直接传进来的
 * bash 工具 `run`（`agent/runner.ts:729-732`），**不经 tool-dispatch** ⇒ 不过 policy。
 * 本文件用真 `AgentRunner` + 真 policy + 真 bash 工具把这件事钉住：
 *
 * - 对照组：主代理直接调 bash 跑 `make -f <Makefile> verify-fixture` ⇒ policy deny（marker 不存在）；
 * - 实验组：同一条命令作为 `node.verify` 由波间门执行 ⇒ **真跑了**（marker 存在）。
 *
 * ⚠️ **修复「门命令过 policy」后，实验组的断言要反转**（marker 不存在 + 汇总带 deny 原因）。
 * 不要把它当成期望行为——它记录的是一条已知缺口（`spec/workflow.md` 演进节的「边界」）。
 */
import { describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { daluoTools } from '../../src/agent/tools/index.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { 能跑真verify命令 } from '../helpers/real-verify-env.ts'

interface NodeSpec {
  id: string
  task: string
  verify?: string
}

interface NodeResult {
  nodeId: string
  status: string
  result?: string
}

interface Round {
  content?: string
  toolCalls?: { id: string; name: string; arguments: string }[]
}

type 请求体 = { messages?: { role?: string; content?: unknown }[] }

/** 造一条真跑得起来的验证命令：recipe 写 marker 后退 0。 */
async function writeVerifyFixture(dir: string, name: string): Promise<{ cmd: string; marker: string }> {
  const marker = join(dir, `${name}.marker`)
  const script = join(dir, `${name}.check.mjs`)
  await writeFile(script, `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, '1')\n`)
  const makefile = join(dir, 'Makefile')
  // recipe 行必须是 TAB 缩进；.PHONY 保证 recipe 一定跑（不被同名文件短路）。
  await writeFile(makefile, `.PHONY: verify-fixture\nverify-fixture:\n\t${JSON.stringify(process.execPath)} ${JSON.stringify(script)}\n`)
  return { cmd: `make -f ${makefile} verify-fixture`, marker }
}

/** 对照组：主代理直接调 bash。 */
async function runBashOnce(dir: string, command: string): Promise<string> {
  const logFile = join(dir, 'bash.jsonl')
  const decision = new Context()
  decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: ['make'] }))
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r: Round =
      i === 0
        ? { toolCalls: [{ id: 'b1', name: 'bash', arguments: JSON.stringify({ command }) }] }
        : { content: '收到' }
    i += 1
    return new Response(
      JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

  await new AgentRunner().run({ prompt: '跑一下', sessionId: 's1', logFile, llm, decision, tools: daluoTools })
  const events = (await EventLog.restore(logFile)).snapshot()
  await decision.fiber.dispose()
  return events
    .filter((e) => e.type === 'tool/result')
    .map((e) => JSON.stringify((e as unknown as { output?: unknown }).output ?? ''))
    .join('\n')
}

/** 实验组：主代理调 workflow，node 声明 verify。 */
async function runWorkflowOnce(
  dir: string,
  nodes: NodeSpec[],
  dependsOn: Record<string, string[]>,
): Promise<{ end: { results: NodeResult[] }; summary: string }> {
  const 任务到节点 = new Map(nodes.map((n) => [n.task, n.id]))
  /** 按会话分派：子代理的 user 消息以 node.task 开头（下游 prompt 还会拼上游产出）。 */
  const 认会话 = (body: 请求体): string => {
    for (const m of body.messages ?? []) {
      if (m.role !== 'user' || typeof m.content !== 'string') continue
      for (const [task, id] of 任务到节点) {
        if (m.content === task || m.content.startsWith(`${task}\n`)) return id
      }
    }
    return '父'
  }
  const 脚本: Record<string, Round[]> = {
    父: [
      { toolCalls: [{ id: 'wf', name: 'workflow', arguments: JSON.stringify({ nodes, dependsOn }) }] },
      { content: '收到汇总' },
    ],
  }
  for (const n of nodes) 脚本[n.id] = [{ content: '完成' }]
  const 轮次 = new Map<string, number>()

  const fetchMock = vi.fn(async (_url: string, init?: { body?: unknown }) => {
    const body = (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as 请求体
    const 会话 = 认会话(body)
    const arr = 脚本[会话] ?? [{ content: '完成' }]
    const n = 轮次.get(会话) ?? 0
    轮次.set(会话, n + 1)
    const r = arr[Math.min(n, arr.length - 1)]!
    return new Response(
      JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  })
  const logFile = join(dir, 'wf.jsonl')
  const decision = new Context()
  decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: ['make'] }))
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

  await new AgentRunner().run({
    prompt: '编排这次工作流',
    sessionId: 's1',
    logFile,
    llm,
    decision,
    tools: daluoTools, // 含真 bash：门的 runCommand 就是它
    enableWorkflow: true,
  })
  const events = (await EventLog.restore(logFile)).snapshot()
  await decision.fiber.dispose()

  const rawEnd = events.find((e) => e.type === 'workflow/end') as unknown as { results: NodeResult[] } | undefined
  const summary = events
    .filter((e) => e.type === 'tool/result')
    .map((e) => JSON.stringify((e as unknown as { output?: unknown }).output ?? ''))
    .join('\n')
  return { end: { results: rawEnd?.results ?? [] }, summary }
}

describe('workflow 门命令绕过 policy（缺陷登记）', () => {
  it('对照组：同一条命令直接走 bash ⇒ policy deny，marker 不产生', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-policy-ctl-'))
    try {
      const { cmd, marker } = await writeVerifyFixture(dir, 'denied')
      const output = await runBashOnce(dir, cmd)

      expect(existsSync(marker)).toBe(false)
      expect(output).toContain('权限拒绝')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(!能跑真verify命令())('实验组：同一条命令作为 node.verify 由波间门执行 ⇒ 绕过 policy，marker 真的产生', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-policy-gate-'))
    try {
      const { cmd, marker } = await writeVerifyFixture(dir, 'executed')
      const { end, summary } = await runWorkflowOnce(
        dir,
        [
          { id: 'w1', task: '改代码', verify: cmd },
          { id: 'w2', task: '后续活' },
        ],
        { w2: ['w1'] },
      )

      // 缺陷登记：policy 明明会 deny（见对照组），但门把它真跑了。
      expect(existsSync(marker)).toBe(true)
      expect(summary).toContain('波间门')
      expect(summary).not.toContain('权限拒绝')
      expect(end.results.find((r) => r.nodeId === 'w1')?.status).toBe('completed')
      expect(end.results.find((r) => r.nodeId === 'w2')?.status).toBe('completed')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
