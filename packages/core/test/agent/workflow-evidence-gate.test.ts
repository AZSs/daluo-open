import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { inspectNodeEvidence, nodeDeliveryVerdict } from '../../src/agent/workflow/evidence-gate.ts'

/**
 * workflow node 交付证据门（G5-47，spec/workflow.md 演进节）。
 *
 * 缺口：node 的 `completed` 此前只代表「子代理那次 run 没抛错」——worker 改了什么、改完有没有
 * 验过，主控侧零核验（`agent/tools/workflow.ts` 的 `try { runSubagent } catch { failed }` 就是全部判定）。
 * 本门的做法：主控**手里就有子日志路径**，读 `EventLog.restore(logFile).snapshot()`，
 * 用完成门**同一张表**（completion-guard 的 `inspectVerification`/`lastMutatedFiles`）机械提取证据。
 *
 * 判据钉在**真被消费的那两份数据**上（本仓口径：解析结果不算证据）：
 * **workflow 工具返回给模型的汇总**（主日志里的 `tool/result`）与 **`subagent/report` 事件**。
 * 手法：真 `AgentRunner` + 脚本化 `LlmClient`（**不手写事件、不绕过 dispatch**）；工具用 stub
 * （核验只看日志里的工具名 + 结果，不需要真执行——bash 绝不能真跑）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-evidence-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应（超出后重复最后一条）的 mock LLM。 */
function llmWith(responses: Step[]): { llm: LlmClient; fetchMock: ReturnType<typeof vi.fn> } {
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

interface Step {
  toolCalls?: LlmToolCall[]
  content?: string
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

/** 改动工具 stub（`edit`：证据门认的工具名之一）。不改真文件——同时记下被改的路径。 */
function editStub(mutated: string[]): Tool {
  return {
    name: 'edit',
    description: 'test stub（核验只看工具名 + 结果，不落真文件）',
    parameters: { type: 'object', properties: {} },
    readOnly: false,
    run: async (input) => {
      mutated.push(typeof input.path === 'string' ? input.path : '')
      return { kind: 'success' as const, output: '已写入' }
    },
  }
}

/** bash stub（**绝不真执行命令**）：返回一条「看着像通过」的输出，记下命令原文。 */
function bashStub(commands: string[]): Tool {
  return {
    name: 'bash',
    description: 'test stub（绝不真执行命令）',
    parameters: { type: 'object', properties: {} },
    readOnly: false,
    run: async (input) => {
      commands.push(typeof input.command === 'string' ? input.command : '')
      return { kind: 'success' as const, output: '3 passed 0 failed' }
    },
  }
}

interface CaseResult {
  log: EventLog
  /** workflow 工具返回给模型的汇总（主日志里的 `tool/result`）。 */
  summary: string
  /** 子代理真的跑过的改动工具调用路径（证「node 确实动过手」）。 */
  mutated: string[]
  /** 子代理真的跑过的 bash 命令。 */
  commands: string[]
  /** 真实 LLM 往返次数。 */
  llmCalls: number
}

/**
 * 跑一次「主代理调 workflow → node 跑子代理」的真实链路。
 * `subagentScript` 是**子代理那一层**的剧本（主代理的第一响固定为调 workflow，最后一响固定为收尾文本）。
 */
async function runCase(input: {
  nodes: { id: string; task: string }[]
  dependsOn?: Record<string, string[]>
  subagentScript: Step[]
}): Promise<CaseResult> {
  const dir = await tempDir()
  const logFile = join(dir, 's.jsonl')
  const decision = new Context()
  const mutated: string[] = []
  const commands: string[] = []
  const { llm, fetchMock } = llmWith([
    {
      toolCalls: [call('w1', 'workflow', {
        nodes: input.nodes,
        ...(input.dependsOn ? { dependsOn: input.dependsOn } : {}),
      })],
    },
    ...input.subagentScript,
    { content: '收工' },
  ])

  await new AgentRunner().run({
    prompt: '编排', sessionId: 's1', logFile, llm, decision,
    tools: [editStub(mutated), bashStub(commands)],
    enableWorkflow: true,
  })

  const log = await EventLog.restore(logFile)
  const summaryEvent = log.snapshot().find((e) => e.type === 'tool/result') as unknown as { output: unknown } | undefined
  const raw = summaryEvent?.output
  await decision.fiber.dispose()
  return {
    log,
    summary: typeof raw === 'string' ? raw : JSON.stringify(raw),
    mutated,
    commands,
    llmCalls: fetchMock.mock.calls.length,
  }
}

type ReportEvent = {
  subagentId: string
  result: string
  status?: string
  failureKind?: string
  attempt?: number
}
const reports = (log: EventLog): ReportEvent[] =>
  log.snapshot().filter((e) => e.type === 'subagent/report') as unknown as ReportEvent[]
const reportOf = (log: EventLog, nodeId: string): ReportEvent | undefined =>
  reports(log).find((r) => r.subagentId.endsWith(`/${nodeId}`))
const statusOf = (log: EventLog, nodeId: string): string | undefined => {
  const end = log.snapshot().find((e) => e.type === 'workflow/end') as unknown as
    { results: { nodeId: string; status: string }[] } | undefined
  return end?.results.find((r) => r.nodeId === nodeId)?.status
}

describe('workflow node 交付证据门（G5-47）', () => {
  it('★① node 改过文件却无成功验证 ⇒ failed 且下游级联 skip（不静默放行）', async () => {
    const r = await runCase({
      nodes: [{ id: 'n1', task: '改 a.ts' }, { id: 'n2', task: '汇总 n1 的结果' }],
      dependsOn: { n2: ['n1'] },
      subagentScript: [
        { toolCalls: [call('s1', 'edit', { path: 'src/a.ts', old_string: 'a', new_string: 'b' })] },
        { content: 'a.ts 改完了' },
        { content: '确实改完了' },
        { content: '就这样' },
      ],
    })

    // 前置：node 真的动过手（否则本用例就退化成「什么都不做所以过」）
    expect(r.mutated).toContain('src/a.ts')
    // 断言的实质：改过 + 没验过 ⇒ 不认 completed（此前只凭「子 run 没抛错」就认）
    expect(statusOf(r.log, 'n1')).toBe('failed')
    expect(statusOf(r.log, 'n2')).toBe('skipped')
    // 汇总（真被模型消费的那份）如实标注，主控看得见
    expect(r.summary).toContain('n1 [failed]')
    expect(r.summary).toContain('n2 [skipped]')
  })

  it('★② node 改过文件且跑过成功验证 ⇒ completed（正例对照）', async () => {
    const r = await runCase({
      nodes: [{ id: 'n1', task: '改 a.ts 并验证' }],
      subagentScript: [
        { toolCalls: [call('s1', 'edit', { path: 'src/a.ts', old_string: 'a', new_string: 'b' })] },
        { toolCalls: [call('s2', 'bash', { command: 'npx vitest run' })] },
        { content: 'a.ts 已改，npx vitest run 全绿' },
      ],
    })

    // 真的有改动、真的有验证——「过」是因为验过了，不是因为什么都没干
    expect(r.mutated).toContain('src/a.ts')
    expect(r.commands).toContain('npx vitest run')
    expect(statusOf(r.log, 'n1')).toBe('completed')
    expect(reportOf(r.log, 'n1')?.result).toBe('a.ts 已改，npx vitest run 全绿')
  })

  it('★③ node 没改过文件 ⇒ completed（不误伤探索型 node）', async () => {
    const r = await runCase({
      nodes: [{ id: 'n1', task: '只读探查仓库结构' }],
      subagentScript: [{ content: '只读探查完成，仓库结构已看清' }],
    })

    expect(r.mutated).toEqual([]) // 确认真的没动手
    expect(statusOf(r.log, 'n1')).toBe('completed')
    expect(reportOf(r.log, 'n1')?.result).toBe('只读探查完成，仓库结构已看清')
    expect(reportOf(r.log, 'n1')?.status).toBe('completed')
  })

  it('★④ 判 failed 时 subagent/report 落证据缺失标记（__evidence_missing__:）', async () => {
    const r = await runCase({
      nodes: [{ id: 'n1', task: '改 a.ts' }],
      subagentScript: [
        { toolCalls: [call('s1', 'edit', { path: 'src/a.ts', old_string: 'a', new_string: 'b' })] },
        { content: 'a.ts 改完了' },
        { content: '确实改完了' },
        { content: '就这样' },
      ],
    })

    const report = reportOf(r.log, 'n1')
    expect(report).toBeDefined()
    // 与旁边既有的 `__subagent_error__:` 同形：标记可机械识别，回放看得出「为什么这是 failed」
    expect(report!.result.startsWith('__evidence_missing__:')).toBe(true)
    // 理由要可行动（写明缺什么），不是空壳标记
    expect(report!.result).toContain('验证')
    expect(report!.result).toContain('src/a.ts')
    // S10/D2：结构化裁决（result 前缀保留给老读者）
    expect(report!.status).toBe('failed')
    expect(report!.failureKind).toBe('evidence-missing')
    expect(report!.attempt).toBe(1)
  })

  it('★ 模型正常回复以 __evidence_missing__ 开头 ⇒ status 仍是 completed（魔法前缀不再作判据）', async () => {
    const r = await runCase({
      nodes: [{ id: 'n1', task: '只读探查' }],
      subagentScript: [{ content: '__evidence_missing__: 这是我正常回复的开头，不是失败标记' }],
    })
    const report = reportOf(r.log, 'n1')
    expect(report?.status, 'status 以结构化字段为准').toBe('completed')
    expect(report?.result.startsWith('__evidence_missing__:')).toBe(true)
    expect(statusOf(r.log, 'n1')).toBe('completed')
  })

  it('★ 改过文件且验证通过 + 回复带魔法前缀 ⇒ 仍 completed（不是只测只读早返回分支）', async () => {
    const r = await runCase({
      nodes: [{ id: 'n1', task: '改 a.ts 并跑测试' }],
      subagentScript: [
        { toolCalls: [call('s1', 'edit', { path: 'src/a.ts', old_string: 'a', new_string: 'b' })] },
        { toolCalls: [call('b1', 'bash', { command: 'npx vitest run' })] },
        { content: '__evidence_missing__: 这是正常回复的开头' },
      ],
    })
    expect(r.commands).toContain('npx vitest run')
    expect(reportOf(r.log, 'n1')?.status).toBe('completed')
    expect(statusOf(r.log, 'n1')).toBe('completed')
  })
})

describe('inspectNodeEvidence / nodeDeliveryVerdict（⑥：空日志不是「只读交付」）', () => {
  it('零事件 ⇒ 判 unverified（D3；不是 completed，也不是 failed）且理由点名「没有任何事件」', async () => {
    const 证据 = inspectNodeEvidence([], '/tmp/does-not-exist.jsonl')
    expect(证据).toMatchObject({ mutated: false, eventCount: 0 })
    const 裁决 = nodeDeliveryVerdict(证据)
    expect(裁决.status).toBe('unverified')
    expect(裁决.status === 'unverified' ? 裁决.reason : '').toContain('没有任何事件')
    expect(裁决.status === 'unverified' ? 裁决.reason : '').toContain('does-not-exist.jsonl')
  })
})

describe('边界①：会话骨架与 stopReason 不能判 completed', () => {
  const 骨架 = [{ sessionId: 'wf/a', seq: 1, ts: new Date().toISOString(), type: 'session/created' as const }]
  const 有活动 = [
    ...骨架,
    { sessionId: 'wf/a', seq: 2, ts: new Date().toISOString(), type: 'message/user' as const, content: '看看' },
  ]

  it('只有 session/created（没有 message/tool）⇒ unverified', () => {
    const 证据 = inspectNodeEvidence(骨架, '/x.jsonl', 'wf/a')
    expect(证据.hasActivity).toBe(false)
    const 裁决 = nodeDeliveryVerdict(证据)
    expect(裁决.status).toBe('unverified')
    expect(裁决.status === 'unverified' ? 裁决.reason : '').toContain('会话骨架')
  })

  it('有活动但 stopReason 非空（预算/熔断/让出）⇒ unverified，即使只读', () => {
    const 证据 = inspectNodeEvidence(有活动, '/x.jsonl', 'wf/a', 'budget-turns')
    expect(证据.stopReason).toBe('budget-turns')
    const 裁决 = nodeDeliveryVerdict(证据)
    expect(裁决.status).toBe('unverified')
    expect(裁决.status === 'unverified' ? 裁决.reason : '').toContain('budget-turns')
  })

  it('verification-missing 例外：mutation 证据在 ⇒ failed（交给证据门），无 mutation ⇒ completed（已知洞）', () => {
    const 改过 = { eventCount: 5, hasActivity: true, mutated: true, files: ['a.ts'], stopReason: 'verification-missing' }
    expect(nodeDeliveryVerdict(改过).status).toBe('failed')
    const 没改 = { eventCount: 5, hasActivity: true, mutated: false, files: [], stopReason: 'verification-missing' }
    expect(nodeDeliveryVerdict(没改).status).toBe('completed')
  })

  it('有活动且无 stopReason ⇒ 只读 node 仍 completed（不误伤）', () => {
    const 证据 = inspectNodeEvidence(有活动, '/x.jsonl', 'wf/a')
    expect(nodeDeliveryVerdict(证据).status).toBe('completed')
  })
})

describe('证据归属（2026-11-29 对抗补漏：读到别人的日志不许算证据）', () => {
  it('首事件 sessionId 与期望 node 不符 ⇒ failed，理由点名两个会话', async () => {
    const events = [{
      sessionId: 'wf-1/other-node',
      seq: 1,
      ts: new Date().toISOString(),
      type: 'message/user' as const,
      content: '别人的会话',
    }]
    const 证据 = inspectNodeEvidence(events, '/tmp/x.jsonl', 'wf-1/a')
    expect(证据.sessionMismatch).toEqual({ expected: 'wf-1/a', actual: 'wf-1/other-node' })
    const 裁决 = nodeDeliveryVerdict(证据)
    expect(裁决.status).toBe('failed')
    expect(裁决.status === 'failed' ? 裁决.reason : '').toContain('别的会话')
  })

  it('全篇事件都查：首条对、后续是别的会话 ⇒ 仍判归属不符（截头/手改日志）', async () => {
    const 事件 = [
      { sessionId: 'wf-1/a', seq: 1, ts: new Date().toISOString(), type: 'session/created' as const },
      { sessionId: 'wf-1/other', seq: 2, ts: new Date().toISOString(), type: 'message/user' as const, content: '混进来的' },
    ]
    const 证据 = inspectNodeEvidence(事件, '/tmp/x.jsonl', 'wf-1/a')
    expect(证据.sessionMismatch).toEqual({ expected: 'wf-1/a', actual: 'wf-1/other' })
    expect(nodeDeliveryVerdict(证据).status).toBe('failed')
  })
})
