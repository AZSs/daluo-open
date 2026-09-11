import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { peerLogFile, setPeersDir } from '../../src/agent/team/peer.ts'

/**
 * Agent Teams E2E（spec/agent-team.md「Testing 判据」末条）：
 * Lead spawn 两 peer → 互相发消息 → 共同认领任务 → Lead 收结果。
 *
 * **最关键的判据是「共享」**：团队三件套落在 **Root Session 日志**（对齐 dsh）——
 * 所有成员的 TeamService 必须绑同一份 Root log，否则 A 建的任务 B 看不到，
 * 「共享任务板」名存实亡。本文件用「reviewer 建任务 → worker 认领成功」锁死这点：
 * 若各 peer 自建 service（绑各自 log），worker 必然 claim 失败。
 *
 * peer 用**真 AgentRunner + 真 EventLog**（仅 LLM mock）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-team-e2e-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  // 只清自己的临时目录：**不删全局 PEERS_DIR**（那会删掉别处正在运行的 peer 会话——
  // 真实事故：审查运行中跑 npm test，删掉成员正在写的会话 → 门禁误判 failed）。
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  setPeersDir(undefined)
})

/** 按调用次数返回预置响应序列的 mock LLM（主/peer 共享，fetch 天然按序——peer 阻塞 Lead）。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): {
  llm: LlmClient
  fetchMock: ReturnType<typeof vi.fn>
} {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(callCount, responses.length - 1)]!
    callCount += 1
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
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

describe('Agent Teams E2E（真 AgentRunner，LLM mock）', () => {
  it('Lead spawn 两 peer → peer 建任务 → 另一 peer 认领 → Lead 收结果（**共享 Root 日志**）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const logFile = join(dir, 'lead.jsonl')

    const { llm, fetchMock } = sequencedLlm([
      // ① Lead 首轮：派 reviewer
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'reviewer', prompt: '建一个审查任务' })] },
      // ② reviewer（peer，独立 session）：建任务
      { toolCalls: [call('c2', 'team_task_create', { subject: '审查 diff' })] },
      // ③ reviewer 次轮：收工
      { content: '已建任务 task-1' },
      // ④ Lead 次轮：派 worker
      { toolCalls: [call('c3', 'spawn_teammate', { name: 'worker', prompt: '认领一个任务' })] },
      // ⑤ worker（peer）：先看板（应能看到 reviewer 建的 task-1）
      { toolCalls: [call('c4', 'team_task_list', {})] },
      // ⑥ worker：认领（CAS revision 0）
      { toolCalls: [call('c5', 'team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 0 })] },
      // ⑦ worker 收工
      { content: '已认领 task-1' },
      // ⑧ Lead：看板确认（peer 的改动对 Lead 可见）
      { toolCalls: [call('c6', 'team_task_list', {})] },
      // ⑨ Lead 汇总
      { content: '汇总：task-1 已由 worker 认领' },
    ])

    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '组队把审查任务做完',
      sessionId: 'lead_1',
      logFile,
      llm,
      decision,
      enableTeam: true,
    })

    expect(result.reply).toBe('汇总：task-1 已由 worker 认领')
    // 9 次 LLM 调用：Lead 4 + reviewer 2 + worker 3
    expect(fetchMock).toHaveBeenCalledTimes(9)

    // 团队三件套**全落 Root Session 日志**（对齐 dsh，非各自会话）
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    // 每成员落 2 条（provisioning 占名 + active），2 成员 = 4 条
    expect(types.filter((t) => t === 'team/member')).toHaveLength(4)

    const members = log.state.team.members.map((m) => m.name)
    expect(members).toEqual(['reviewer', 'worker'])

    // ★ 核心：peer 建的任务进了 Root 日志，且被**另一个** peer 认领成功
    //（若各 peer 自建 service 绑各自 log，worker 看不到 task-1 → claim 必失败 → 这里红）
    const board = log.state.team.tasks.filter((t) => t.status !== 'deleted')
    expect(board).toHaveLength(1)
    expect(board[0]).toMatchObject({ id: 'task-1', subject: '审查 diff', status: 'in_progress', ownerName: 'worker' })

    await decision.fiber.dispose()
  })

  it('peer 的会话独立（PEERS_DIR 按名寻址），team 事件仍落 Root 日志', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const logFile = join(dir, 'lead.jsonl')

    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'reviewer', prompt: 'PEER_TASK_TEXT' })] },
      { content: 'peer 干完了' },
      { content: '主汇总' },
    ])

    const decision = new Context()
    await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_2', logFile, llm, decision, enableTeam: true,
    })

    // peer 会话按名寻址且独立：PEER_TASK_TEXT 只在 peer log，不进 Root log 消息流
    const peerLog = await EventLog.restore(peerLogFile('reviewer'))
    expect(peerLog.snapshot().some((e) => e.type === 'message/user' && e.content === 'PEER_TASK_TEXT')).toBe(true)

    const rootLog = await EventLog.restore(logFile)
    expect(rootLog.snapshot().some((e) => e.type === 'message/user' && e.content === 'PEER_TASK_TEXT')).toBe(false)
    // 但 member 事件在 Root
    expect(rootLog.state.team.members.map((m) => m.name)).toEqual(['reviewer'])

    await decision.fiber.dispose()
  })

  it('**深度闸 E2E**：peer 无 spawn_teammate 工具 → 调用得未注册 error（不能再组队）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const logFile = join(dir, 'lead.jsonl')

    const { llm } = sequencedLlm([
      // Lead：派 reviewer
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'reviewer', prompt: '试着再组队' })] },
      // reviewer（peer）：想再 spawn 一个 → 工具不存在
      { toolCalls: [call('c2', 'spawn_teammate', { name: 'nested', prompt: 'x' })] },
      // reviewer 看到未注册 error 后收手
      { content: '我不能再组队，自己干' },
      // Lead 汇总
      { content: '主汇总：扁平花名册' },
    ])

    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_3', logFile, llm, decision, enableTeam: true,
    })

    expect(result.reply).toContain('扁平花名册')
    // 花名册只有 reviewer——nested 没被建出来（工具不可见）
    const log = await EventLog.restore(logFile)
    expect(log.state.team.members.map((m) => m.name)).toEqual(['reviewer'])

    await decision.fiber.dispose()
  })

  it('peer 可给 Lead 发消息（对等数据面——成员 → Lead 也是合法投递）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const logFile = join(dir, 'lead.jsonl')

    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'reviewer', prompt: '汇报给 lead' })] },
      // peer → Lead（对等，非父子）
      { toolCalls: [call('c2', 'send_message', { target: 'lead', content: '发现一处风险' })] },
      { content: '已汇报' },
      { content: '主收到汇报' },
    ])

    const decision = new Context()
    await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_4', logFile, llm, decision, enableTeam: true,
    })

    const log = await EventLog.restore(logFile)
    expect(log.state.team.messages).toHaveLength(1)
    expect(log.state.team.messages[0]).toMatchObject({ senderName: 'reviewer', targetName: 'lead', content: '发现一处风险' })

    await decision.fiber.dispose()
  })
})

describe('成员独立模型 E2E（spec 决策 9：异构议事会）', () => {
  it('Lead 给成员指定 model → 该成员的请求真打到那个模型', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')

    // 记录每次请求用的模型
    const modelsUsed: string[] = []
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'auditor', prompt: '审一下', model: 'glm-4-plus' })] },
      { content: '审完了' },
      { content: '主汇总' },
    ])
    // 包一层 fetch，捕获 body 里的 model 字段
    const inner = (llm as unknown as { doFetch: typeof fetch }).doFetch
    const spy = vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string }
      if (body.model) modelsUsed.push(body.model)
      return inner(url, init)
    })
    const spyLlm = new LlmClient(
      { baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' },
      spy as unknown as typeof fetch,
    )

    const decision = new Context()
    await new AgentRunner().run({
      prompt: '组队审查', sessionId: 'lead_m', logFile, llm: spyLlm, decision, enableTeam: true,
    })

    // Lead 用会话模型；auditor 用指定模型（异构议事会生效）
    expect(modelsUsed).toContain('deepseek-v4-flash')
    expect(modelsUsed).toContain('glm-4-plus')

    await decision.fiber.dispose()
  })
})
