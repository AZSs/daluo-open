import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { setPeersDir } from '../../src/session/team-paths.ts'
import { createTeamAssembly } from '@daluo/team'
import { setSandboxProbe } from '../../src/agent/tools/sandbox.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { createAskChannel, type AskChannel } from '../../src/session/ask-channel.ts'
import { createSessionGrants } from '../../src/authorization/session-grants.ts'
import type { AskRequest } from '../../src/session/fold.ts'

/**
 * S-06：权限请求的**来源**（`spec/permission-provenance.md`）。
 *
 * 判据钉在**真被消费的那份数据**上：真 `AgentRunner` + 脚本化 `LlmClient` + 真 policy `ask` 规则 +
 * 真 `EventLog` + 真 `createAskChannel`。不手写事件进运行路径、不绕过 dispatch。
 *
 * 本片同时修掉一条**实测缺口**（探针见 `.scratch/s-06-2026-09-24/`）：子代理此前**没有权限通道** ——
 * 命中 `ask` 的调用静默 fail-safe 拒，两个日志里都没有 `ask/requested`。所以第一组判据里的
 * 「父通道真收到请求」本身就是回归钉。
 *
 * ⚠️ 等待写法刻意**不用超时**表达「本该出现的确认没出现」（那在记录里与「等崩了」分不开）：
 * `等到确认或结束()` 在 run 收尾的那一刻就返回 `undefined`，由**断言**去红。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-prov-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  setPeersDir(undefined)
  setSandboxProbe(undefined)
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应的 mock LLM（主/子共享——嵌套运行阻塞父，fetch 天然按序）。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]) {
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
          ...(r.toolCalls ? { reasoning_content: '测试工具调用思考' } : {}),
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

const tc = (id: string, name: string, args: unknown): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

/** 命中 `ask` 规则的命令（policy 的 `ask.commands` 子串）。 */
const 要确认 = { command: 'echo alpha' }

/** 一次完整场景的公共装配：临时目录 + 真 policy（`ask` 规则）+ 脚本化 LLM。 */
async function 装场景(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]) {
  const dir = await tempDir()
  const logFile = join(dir, 'main.jsonl')
  const { llm } = sequencedLlm(responses)
  const decision = new Context()
  decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [], ask: { commands: ['echo alpha'] } }))
  return { dir, logFile, llm, decision }
}

interface 场景句柄 {
  runP: Promise<unknown>
  asks: unknown[]
  通道: () => AskChannel | undefined
  日志: () => EventLog | undefined
  已结束: () => boolean
}

/**
 * 起一个真 run，并把**真通道**挂在 run 自己的日志上（照 `server.ts:1325-1333` 的 `onSessionLog` 做法——
 * 通道必须挂在 run 内建的 EventLog 上：单写者）。返回句柄以便「等它停在确认上 → 应答」。
 */
function 启动(opts: {
  logFile: string
  llm: LlmClient
  decision: Context
  prompt: string
  sessionId: string
  enableSubagent?: boolean
  enableWorkflow?: boolean
  teamAssembly?: boolean
  env?: { cwd: string }
}): 场景句柄 {
  let channel: AskChannel | undefined
  let log: EventLog | undefined
  let settled = false
  const asks: unknown[] = []
  /**
   * 会话授予账本：与生产（`server.ts:1296-1330`）**同一形状**——一个实例两个口，
   * **写**在通道（`createAskChannel` 的 `grants`）、**读**经 `RunInput.sessionGrants` 喂给 dispatch。
   * 两处各造一份 ⇒「批了就不再问」当场失效（这正是本组最后一条要钉的继承面）。
   */
  const grants = createSessionGrants()
  const runP = new AgentRunner().run({
    prompt: opts.prompt,
    sessionId: opts.sessionId,
    logFile: opts.logFile,
    llm: opts.llm,
    decision: opts.decision,
    tools: [bashTool, readFileTool],
    requireGoalCompletion: false,
    sessionGrants: grants,
    ...(opts.enableSubagent !== undefined ? { enableSubagent: opts.enableSubagent } : {}),
    ...(opts.enableWorkflow !== undefined ? { enableWorkflow: opts.enableWorkflow } : {}),
    // 第 7 刀后团队面经注入面装配（enableTeam 走了 @daluo/team 的 createTeamAssembly）。
    ...(opts.teamAssembly !== undefined ? { teamAssembly: createTeamAssembly() } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    // 请求**经真通道**发出（落事件 + 挂等待者）——父与子共用同一个闭包，这正是本片要验的继承
    askPermission: (req) => {
      asks.push(req)
      return channel!.askPermission(req)
    },
    onSessionLog: (l) => {
      log = l
      channel = createAskChannel(l, { timeoutMs: 60_000, grants })
    },
  })
  // 由 run 自己收敛来置位：**不是超时**——「结束却没有确认」是断言的事，不是等待的事
  void runP.then(() => { settled = true }, () => { settled = true })
  return { runP, asks, 通道: () => channel, 日志: () => log, 已结束: () => settled }
}

/**
 * 等到「有确认」或「run 收尾」——后者返回 `undefined`，让断言去红（干净 `AssertionError`，
 * 而不是 `Test timed out`；见 skill「超时不算判据抓住人」）。有界轮询，与
 * `permission-risk-level.test.ts` 同款确定性写法。
 */
async function 等到确认或结束(h: 场景句柄, runP: Promise<unknown>): Promise<AskRequest | undefined> {
  for (let i = 0; i < 400; i += 1) {
    const pending = h.通道()?.pending() ?? []
    if (pending.length >= 1) return pending[0]!
    if (h.已结束()) return undefined
    await new Promise((r) => setTimeout(r, 5))
  }
  void runP
  return h.通道()?.pending()[0]
}

describe('★ 子代理的权限请求：真通道收到 + 来源指向那次调用（spec 决策 1/2/3）', () => {
  const TASK = '跑一条要确认的命令'

  it('★ 子代理命中 ask ⇒ 父通道收到请求，origin 指向它自己那次调用', async () => {
    const { dir, logFile, llm, decision } = await 装场景([
      { toolCalls: [tc('call_main', 'subagent', { task: TASK })] },
      { toolCalls: [tc('call_sub', 'bash', 要确认)] },
      { content: '子代理收尾' },
      { content: '主汇总' },
    ])
    const h = 启动({ logFile, llm, decision, prompt: '派子代理', sessionId: 'main_1', enableSubagent: true })

    const 待 = await 等到确认或结束(h, h.runP)
    // ★ 回归钉：此前这里是 0（子代理没有通道 ⇒ 命中 ask 的调用静默 fail-safe 拒）
    expect(h.asks).toHaveLength(1)
    const origin = 待?.origin
    expect(origin?.kind).toBe('subagent')
    expect(origin?.parentSessionId).toBe('main_1')
    expect(origin?.description).toBe(TASK)
    // ★ parentToolCallId = **本次调用**（模型那次 subagent tool-call 的 id），不是 run 级常量
    expect(origin?.parentToolCallId).toBe('call_main')
    // 子运行自己的 sessionId（显式携带，消费方不必反推）
    const start = h.日志()!.snapshot().find((e) => e.type === 'subagent/start')
    expect(origin?.childSessionId).toBe((start as { subagentId: string }).subagentId)
    expect(origin?.agentId).toBe(origin?.childSessionId)

    await h.通道()!.answer(待!.id, { allow: false })
    await h.runP.catch(() => {})
  })

  it('★ 落盘重读（不是内存 fold）：ask/requested 带同一个 origin，且落在**父**日志', async () => {
    const { dir, logFile, llm, decision } = await 装场景([
      { toolCalls: [tc('call_main', 'subagent', { task: 'x' })] },
      { toolCalls: [tc('call_sub', 'bash', 要确认)] },
      { content: '子代理收尾' },
      { content: '主汇总' },
    ])
    const h = 启动({ logFile, llm, decision, prompt: '派子代理', sessionId: 'main_1', enableSubagent: true })

    const 待 = await 等到确认或结束(h, h.runP)
    expect(待?.origin).toBeDefined()
    const origin = 待!.origin
    await h.通道()!.answer(待!.id, { allow: false })
    await h.runP.catch(() => {})

    // 磁盘上那份真相
    const again = await EventLog.restore(logFile)
    const 事件 = again.snapshot().find((e) => e.type === 'ask/requested')
    expect(事件?.type === 'ask/requested' ? 事件.origin : 'none').toEqual(origin)

    // 子日志里**没有** ask/requested：请求是父通道落的（所以来源必须显式写，不能让读者按日志反推）
    const subId = (again.snapshot().find((e) => e.type === 'subagent/start') as { subagentId: string }).subagentId
    const { SUBAGENTS_DIR } = await import('../../src/agent/async-agent.ts')
    const subLog = await EventLog.restore(join(SUBAGENTS_DIR, `${subId}.jsonl`))
    expect(subLog.snapshot().some((e) => e.type === 'ask/requested')).toBe(false)
  })

  it('对照：主代理**自己**的 ask 不带 origin（不许给所有请求一律贴来源）', async () => {
    const { dir, logFile, llm, decision } = await 装场景([
      { toolCalls: [tc('c1', 'bash', 要确认)] },
      { content: '跑完了' },
    ])
    const h = 启动({ logFile, llm, decision, prompt: '自己跑', sessionId: 'main_1' })

    const 待 = await 等到确认或结束(h, h.runP)
    expect(待?.origin).toBeUndefined()

    await h.通道()!.answer(待!.id, { allow: false })
    await h.runP.catch(() => {})
  })

  it('被继承的不只是通道：`allow-session` 授予也过子代理（同一份 sessionGrants）', async () => {
    // 先由主代理批一次「本会话总是允许」，子代理再跑同一条 ⇒ 直接放行、不再问
    const { dir, logFile, llm, decision } = await 装场景([
      { toolCalls: [tc('c1', 'bash', 要确认)] },
      { toolCalls: [tc('call_main', 'subagent', { task: '再跑一次' })] },
      { toolCalls: [tc('call_sub', 'bash', 要确认)] },
      { content: '子代理收尾' },
      { content: '主汇总' },
    ])
    const h = 启动({ logFile, llm, decision, prompt: '先自己跑再派子代理', sessionId: 'main_1', enableSubagent: true })

    const 待 = await 等到确认或结束(h, h.runP)
    expect(待).toBeDefined()
    await h.通道()!.answer(待!.id, { allow: true, optionId: 'allow-session' })
    await h.runP.catch(() => {})

    // 只问了那一次（子代理那次被会话授予放行）
    expect(h.asks).toHaveLength(1)
    const again = await EventLog.restore(logFile)
    expect(again.snapshot().filter((e) => e.type === 'ask/requested')).toHaveLength(1)
  })
})

describe('★ 三类子运行的 kind 各不相同（spec 决策 2 的闭集）', () => {
  it('workflow node ⇒ workflow-node', async () => {
    const { dir, logFile, llm, decision } = await 装场景([
      { toolCalls: [tc('call_wf', 'workflow', { nodes: [{ id: 'n1', task: '跑一条要确认的命令' }] })] },
      { toolCalls: [tc('call_node', 'bash', 要确认)] },
      { content: 'node 收尾' },
      { content: '主汇总' },
    ])
    const h = 启动({ logFile, llm, decision, prompt: '编排', sessionId: 'main_1', enableWorkflow: true })

    const 待 = await 等到确认或结束(h, h.runP)
    const wf = h.日志()!.snapshot().find((e) => e.type === 'workflow/start') as { workflowId: string } | undefined
    expect(待?.origin?.kind).toBe('workflow-node')
    expect(待?.origin?.agentId).toBe(`${wf!.workflowId}/n1`)
    expect(待?.origin?.parentToolCallId).toBe('call_wf') // ★ 这次调用是 workflow 工具那一次
    expect(待?.origin?.parentSessionId).toBe('main_1')
    expect(待?.origin?.description).toBe('跑一条要确认的命令')

    await h.通道()!.answer(待!.id, { allow: false })
    await h.runP.catch(() => {})
  })

  it('团队成员 ⇒ teammate（对等协作者，不是子代理）', async () => {
    const { dir, logFile, llm, decision } = await 装场景([
      { toolCalls: [tc('call_spawn', 'spawn_teammate', { name: 'reviewer', description: '审代码', prompt: '跑一条要确认的命令' })] },
      { toolCalls: [tc('call_peer', 'bash', 要确认)] },
      { content: '成员收尾' },
      { content: 'Lead 汇总' },
    ])
    setPeersDir(join(dir, 'peers'))
    const h = 启动({ logFile, llm, decision, prompt: '组队', sessionId: 'lead_1', teamAssembly: true, env: { cwd: dir } })

    const 待 = await 等到确认或结束(h, h.runP)
    expect(待?.origin?.kind).toBe('teammate')
    expect(待?.origin?.agentId).toBe('reviewer')
    expect(待?.origin?.parentSessionId).toBe('lead_1')
    expect(待?.origin?.parentToolCallId).toBe('call_spawn')

    await h.通道()!.answer(待!.id, { allow: false })
    await h.runP.catch(() => {})
  })

  it('续跑（wake_member）同款：成员被唤醒后发的确认指向**那次唤醒**（不是最初那次 spawn）', async () => {
    const { dir, logFile, llm, decision } = await 装场景([
      { toolCalls: [tc('call_spawn', 'spawn_teammate', { name: 'reviewer', description: '审代码', prompt: '先说一句话' })] },
      { content: '收到' }, // 成员首轮不带工具 ⇒ 跑完即 idle（可被唤醒）
      { toolCalls: [tc('call_wake', 'wake_member', { name: 'reviewer', prompt: '再跑一条要确认的命令' })] },
      { toolCalls: [tc('call_peer', 'bash', 要确认)] }, // 被唤醒的成员命中 ask
      { content: '成员收尾' },
      { content: 'Lead 汇总' },
    ])
    setPeersDir(join(dir, 'peers'))
    const h = 启动({ logFile, llm, decision, prompt: '组队再唤醒', sessionId: 'lead_1', teamAssembly: true, env: { cwd: dir } })

    const 待 = await 等到确认或结束(h, h.runP)
    expect(待?.origin?.kind).toBe('teammate')
    expect(待?.origin?.agentId).toBe('reviewer')
    // ★ 「哪一次调用派的」要跟着**这一次**走：唤醒复用同一会话与同一身份，只有 toolCallId 能区分两次
    expect(待?.origin?.parentToolCallId).toBe('call_wake')

    await h.通道()!.answer(待!.id, { allow: false })
    await h.runP.catch(() => {})
  })
})

describe('兼容与边界（spec 的 Testing Decisions 末三条）', () => {
  it('旧 ask/requested（无 origin）经真 EventLog 重放照旧读出', async () => {
    const dir = await tempDir()
    const file = join(dir, 'old.jsonl')
    await writeFile(file, [
      JSON.stringify({ sessionId: 's', seq: 1, ts: '2026-09-20T00:00:00.000Z', type: 'session/created' }),
      JSON.stringify({ sessionId: 's', seq: 2, ts: '2026-09-20T00:00:01.000Z', type: 'ask/requested', id: 'a1', kind: 'permission', question: '放行吗', expiresAt: '2026-09-20T00:05:00.000Z' }),
      '',
    ].join('\n'))
    const log = await EventLog.restore(file)
    const 事件 = log.snapshot().find((e) => e.type === 'ask/requested')
    expect(事件?.type === 'ask/requested' ? 事件.origin : 'should-not-happen').toBeUndefined()
    expect(log.state.asks.pending).toHaveLength(1)
  })

  it('闭集外的 kind 在落盘前就被拒（写侧校验）', async () => {
    const dir = await tempDir()
    const log = await EventLog.restore(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's', seq: 1, ts: new Date().toISOString(), type: 'session/created' })
    await expect(
      log.append({
        sessionId: 's', seq: 2, ts: new Date().toISOString(), type: 'ask/requested', id: 'a', kind: 'permission',
        question: 'q', expiresAt: new Date().toISOString(),
        origin: { kind: 'ghost', agentId: 'x', childSessionId: 'x', parentSessionId: 'p' } as unknown as never,
      }),
    ).rejects.toThrow()
  })

  it('只读档自动放行不产生请求 ⇒ 没有 origin 可言（与「不知道谁问的」必须分得开）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 'main.jsonl')
    const { llm } = sequencedLlm([
      { toolCalls: [tc('c1', 'bash', { command: 'ls' })] },
      { content: '看完了' },
    ])
    const decision = new Context()
    // read-only 档：`ls` 在只读白名单里 ⇒ 自动放行，不问
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [], profile: 'read-only' }))
    const h = 启动({ logFile, llm, decision, prompt: '列目录', sessionId: 'main_1' })
    await h.runP.catch(() => {})

    expect(h.asks).toHaveLength(0)
    const again = await EventLog.restore(logFile)
    expect(again.snapshot().some((e) => e.type === 'ask/requested')).toBe(false)
  })
})
