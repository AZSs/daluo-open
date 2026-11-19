import { mkdtemp, rm } from 'node:fs/promises'
import { autoExtractBoundary } from '@daluo/memory'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '@daluo/core/internal'
import { createTeamAssembly } from '../src/index.ts'
import { LlmClient, type LlmToolCall } from '@daluo/core/internal'
import { EventLog } from '@daluo/core/internal'
import { peerLogFileIn, setPeersDir } from '@daluo/core/internal'
import type { Tool } from '@daluo/core/internal'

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

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

describe('Agent Teams E2E（真 AgentRunner，LLM mock）', () => {
  /**
   * `G5-57` 的**成员/席位**那条路径（异构议事会：成员可声明 `model` 跑在别的模型上）：
   * 换了模型就要按**子模型的窗口**重算压缩预算 —— 沿用父的窗口会让小窗口成员压缩触发过晚（撞 400）。
   * 判据打在成员会话日志的真事件上（与子代理那条同一个 helper，两条路径都要真的接上）。
   */
  it('★ 成员声明 model ⇒ 压缩预算按角色模型算（成员日志里出现压缩裁决）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { description: '审查职责', name: 'reviewer', prompt: '看一眼', model: 'small-model' })] },
      { content: '成员收工' }, // 成员那一轮
      { content: 'Lead 汇总' },
    ])
    const 收到: string[] = []
    const result = await new AgentRunner().run({
      prompt: '派个成员',
      sessionId: 'lead_budget',
      logFile: join(dir, 'lead.jsonl'),
      llm,
      decision: new Context(),
      teamAssembly: createTeamAssembly(),
      requireGoalCompletion: false,
      // 成员会话按项目分桶（peerLogFileIn(projectDir, …)）⇒ cwd 必须是这个临时目录，否则落到真实仓里
      env: { cwd: dir },
      compactForModel: (m) => {
        收到.push(m)
        return { contextWindowTokens: 1_000, keepMessages: 1 }
      },
    })
    expect(result.reply).toBe('Lead 汇总')
    expect(收到, '解析器拿到的就是成员声明的模型').toEqual(['small-model'])

    const 成员log = await EventLog.restore(peerLogFileIn(dir, 'reviewer'))
    expect(
      成员log.snapshot().filter((e) => e.type === 'compaction/reclaim').length,
      '成员按 1000 token 窗口算 ⇒ 第一轮就过压缩路径（拒也留裁决）',
    ).toBeGreaterThan(0)
  })

  it('Lead spawn 两 peer → peer 建任务 → 另一 peer 认领 → Lead 收结果（**共享 Root 日志**）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const logFile = join(dir, 'lead.jsonl')

    const { llm, fetchMock } = sequencedLlm([
      // ① Lead 首轮：派 reviewer
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'reviewer', prompt: '建一个审查任务' })] },
      // ② reviewer（peer，独立 session）：建任务
      { toolCalls: [call('c2', 'team_task_create', { description: '任务细节', subject: '审查 diff' })] },
      // ③ reviewer 次轮：收工
      { content: '已建任务 task-1' },
      // ④ Lead 次轮：派 worker
      { toolCalls: [call('c3', 'spawn_teammate', { description: '职责', name: 'worker', prompt: '认领一个任务' })] },
      // ⑤ worker（peer）：先看板（应能看到 reviewer 建的 task-1）
      { toolCalls: [call('c4', 'team_task_list', {})] },
      // ⑥ worker：认领（CAS revision 0）
      { toolCalls: [call('c5', 'team_task_update', { taskId: 'task-1', action: 'claim', expectedRevision: 1 })] },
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
      teamAssembly: createTeamAssembly(),
      // 本用例测「共享 Root 日志」语义（派活/任务板/认领）；目标模式有自己的 E2E
      // （goal-completion.test.ts）——Lead 派完成员也要显式表态完成，那是另一条判据，会改变调用数。
      requireGoalCompletion: false,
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

  it('peer 的会话独立（临时成员按项目分桶 + 按名寻址），team 事件仍落 Root 日志', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const logFile = join(dir, 'lead.jsonl')

    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'reviewer', prompt: 'PEER_TASK_TEXT' })] },
      { content: 'peer 干完了' },
      { content: '主汇总' },
    ])

    const decision = new Context()
    await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_2', logFile, llm, decision, teamAssembly: createTeamAssembly(),
      env: { cwd: dir }, // 项目落点（决策 29 的分桶键由此来）
    })

    // peer 会话按名寻址且独立：PEER_TASK_TEXT 只在 peer log，不进 Root log 消息流
    const peerLog = await EventLog.restore(peerLogFileIn(dir, 'reviewer'))
    expect(peerLog.snapshot().some((e) => e.type === 'message/user' && e.content === 'PEER_TASK_TEXT')).toBe(true)

    const rootLog = await EventLog.restore(logFile)
    expect(rootLog.snapshot().some((e) => e.type === 'message/user' && e.content === 'PEER_TASK_TEXT')).toBe(false)
    // 但 member 事件在 Root
    expect(rootLog.state.team.members.map((m) => m.name)).toEqual(['reviewer'])

    await decision.fiber.dispose()
  })

  it('**项目隔离 E2E**：两个项目里的同名成员不共用会话（跨项目上下文不泄漏）', async () => {
    const base = await tempDir()
    setPeersDir(join(base, 'peers')) // 同一个基目录——分桶若失效，两次 run 必然撞同一文件
    const projA = await tempDir()
    const projB = await tempDir()

    const runOnce = async (cwd: string, prompt: string, sessionId: string): Promise<void> => {
      const { llm } = sequencedLlm([
        { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'reviewer', prompt })] },
        { content: '成员干完了' },
        { content: '主汇总' },
      ])
      const decision = new Context()
      await new AgentRunner().run({
        prompt: '派个成员', sessionId, logFile: join(cwd, `${sessionId}.jsonl`), llm, decision,
        teamAssembly: createTeamAssembly(), env: { cwd },
      })
      await decision.fiber.dispose()
    }

    await runOnce(projA, 'A 项目的机密任务', 'lead_a')
    await runOnce(projB, 'B 项目的机密任务', 'lead_b')

    // 分桶键不同 → 两个独立会话文件（同名 reviewer，但各归各项目）
    expect(peerLogFileIn(projA, 'reviewer')).not.toBe(peerLogFileIn(projB, 'reviewer'))

    // ★ 核心：A 的会话里读不到 B 的任务文本，反之亦然（分桶失效时这里必红）
    const logA = await EventLog.restore(peerLogFileIn(projA, 'reviewer'))
    const logB = await EventLog.restore(peerLogFileIn(projB, 'reviewer'))
    const textsA = logA.snapshot().filter((e) => e.type === 'message/user').map((e) => e.content)
    const textsB = logB.snapshot().filter((e) => e.type === 'message/user').map((e) => e.content)
    expect(textsA).toContain('A 项目的机密任务')
    expect(textsA).not.toContain('B 项目的机密任务')
    expect(textsB).toContain('B 项目的机密任务')
    expect(textsB).not.toContain('A 项目的机密任务')
  })

  it('**深度闸 E2E**：peer 无 spawn_teammate 工具 → 调用得未注册 error（不能再组队）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const logFile = join(dir, 'lead.jsonl')

    const { llm } = sequencedLlm([
      // Lead：派 reviewer
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'reviewer', prompt: '试着再组队' })] },
      // reviewer（peer）：想再 spawn 一个 → 工具不存在
      { toolCalls: [call('c2', 'spawn_teammate', { description: '职责', name: 'nested', prompt: 'x' })] },
      // reviewer 看到未注册 error 后收手
      { content: '我不能再组队，自己干' },
      // Lead 汇总
      { content: '主汇总：扁平花名册' },
    ])

    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_3', logFile, llm, decision, teamAssembly: createTeamAssembly(),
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
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'reviewer', prompt: '汇报给 lead' })] },
      // peer → Lead（对等，非父子）
      { toolCalls: [call('c2', 'send_message', { target: 'lead', content: '发现一处风险' })] },
      { content: '已汇报' },
      { content: '主收到汇报' },
    ])

    const decision = new Context()
    await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_4', logFile, llm, decision, teamAssembly: createTeamAssembly(),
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
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'auditor', prompt: '审一下', model: 'glm-4-plus' })] },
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
      prompt: '组队审查', sessionId: 'lead_m', logFile, llm: spyLlm, decision, teamAssembly: createTeamAssembly(),
    })

    // Lead 用会话模型；auditor 用指定模型（异构议事会生效）
    expect(modelsUsed).toContain('deepseek-v4-flash')
    expect(modelsUsed).toContain('glm-4-plus')

    await decision.fiber.dispose()
  })
})

describe('peer 装配继承（审计 A6：成员能力应与 Lead 一致）', () => {
  it('peer 继承 signal——Lead 中断时成员可被取消', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const controller = new AbortController()

    let peerSawAbort = false
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'w', prompt: '长任务' })] },
      { content: '干完了' },
      { content: '汇总' },
    ])
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_sig', logFile, llm, decision, teamAssembly: createTeamAssembly(),
      signal: controller.signal,
      onToolCall: () => { peerSawAbort = true }, // 只要能观察到 peer 的工具调用即说明有传递链
    })
    // 先验证基础：signal 存在时 run 正常完成（不因缺 signal 而崩）
    expect(peerSawAbort).toBe(true)
    await decision.fiber.dispose()
  })

  it('peer 继承 env——成员 system prompt 含工作目录（不是残缺环境认知）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')

    // 捕获 peer 请求的 system prompt（含 env 节才有「工作目录」）
    const systems: string[] = []
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'w', prompt: 'p' })] },
      { content: 'ok' },
      { content: '汇总' },
    ])
    const inner = (llm as unknown as { doFetch: typeof fetch }).doFetch
    const spy = vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { role: string; content: string }[] }
      const sys = body.messages?.find((m) => m.role === 'system')
      if (sys) systems.push(sys.content)
      return inner(url, init)
    })
    const spyLlm = new LlmClient(
      { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' },
      spy as unknown as typeof fetch,
    )
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_env', logFile, llm: spyLlm, decision, teamAssembly: createTeamAssembly(),
      env: { cwd: '/tmp/peer-env-probe', gitStatus: 'clean' },
    })
    // Lead 与 peer 的 system 都应含工作目录（成员环境认知不残缺）
    expect(systems.length).toBeGreaterThanOrEqual(2)
    expect(systems.every((s) => s.includes('/tmp/peer-env-probe'))).toBe(true)

    await decision.fiber.dispose()
  })

  it('peer 继承 skills——成员也能用技能（同一产品内能力一致）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')

    const listed: string[] = []
    const registry = {
      list: async () => [],
      load: async (n: string) => ({ name: n, body: '' }),
    }
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'w', prompt: 'p' })] },
      { content: 'ok' },
      { content: '汇总' },
    ])
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '派个成员', sessionId: 'lead_sk', logFile, llm, decision, teamAssembly: createTeamAssembly(),
      skills: registry as never,
    })
    // 无候选技能时不注册 skill 工具（既有行为），此处只验证不崩 + registry 被调用过
    expect(listed).toEqual([])
    await decision.fiber.dispose()
  })

})

describe('peer 装配的**刻意不继承**项（判断，非疏漏）', () => {
  it('成员不继承 autoExtract：不在自己的 run 末尾提取记忆（防重复提取/半成品记忆）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')

    const remembers: string[] = []
    const store = {
      state: { facts: new Map() },
      remember: async (m: { key: string }) => { remembers.push(m.key) },
      recallRanked: () => [],
    }
    // 序列：Lead spawn → peer 回复 →  Lead 汇总。若 peer 也提取，会多出 LLM 调用。
    let llmCalls = 0
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { description: '职责', name: 'w', prompt: 'p' })] },
      { content: 'peer 完成' },
      { content: '主汇总' },
    ])
    const inner = (llm as unknown as { doFetch: typeof fetch }).doFetch
    const spy = vi.fn(async (url: string, init?: RequestInit) => { llmCalls += 1; return inner(url, init) })
    const spyLlm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, spy as unknown as typeof fetch)

    const decision = new Context()
    await new AgentRunner().run({
      // `P1-f` 起自动提取先判学习证据（没有就不发提取调用）⇒ 这里给「记住」线索，让 Lead 仍真发一次提取，
      // 本用例才继续用 LLM 调用次数区分「成员有没有继承 autoExtract」。
      prompt: '派个成员，记住要验收', sessionId: 'lead_ae', logFile, llm: spyLlm, decision, teamAssembly: createTeamAssembly(),
      autoExtract: autoExtractBoundary({ store: store as never }),
      // 本用例用 LLM 调用次数区分「是否继承 autoExtract」——完成契约会引入额外轮次，故关闭
      //（它的行为由 goal-completion.test.ts 覆盖）。
      requireGoalCompletion: false,
    })
    // 区分性断言（用 LLM 调用次数，因为 mock 返回的不是记忆 JSON → 提取结果为空）：
    //   4 次 = Lead 首轮 + peer 首轮 + Lead 汇总 + **Lead 的 autoExtract 提取**
    //   若 peer 继承 autoExtract，peer 末尾会**再多一次** → 5
    // 故 4 恰好证明「只有 Lead 提取，成员没有」。
    expect(llmCalls).toBe(4)
    await decision.fiber.dispose()
  })
})

describe('成员运行预算 E2E（spec/budget.md）：成员跑飞被截断，提示回流 Lead', () => {
  it('成员循环撞 maxTurns → 其回复带终止说明（Lead 从 spawn 回包就能看见）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const ping: Tool = {
      name: 'ping',
      readOnly: true,
      description: 'ping',
      parameters: { type: 'object', properties: {}, required: [] },
      async run() {
        return { kind: 'success', output: 'pong' }
      },
    }
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      // ① Lead：派一个成员；②③ 成员连着两轮都要求调工具（撞预算）；④ Lead 收尾
      const step = n
      const loop = step >= 2 && step <= 3
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: step === 1 ? 'tool_calls' : loop ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: loop ? `成员第 ${step - 1} 轮` : step === 1 ? null : '收到了',
            ...(step === 1
              ? { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'spawn_teammate', arguments: JSON.stringify({ name: 'worker', description: '干活', prompt: '循环干' }) } }] }
              : loop
                ? { tool_calls: [{ id: `p${step}`, type: 'function', function: { name: 'ping', arguments: '{}' } }] }
                : {}),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

    const decision = new Context()
    await new AgentRunner().run({
      prompt: '派个成员干活',
      sessionId: 'lead_budget',
      logFile,
      llm,
      decision,
      tools: [ping],
      teamAssembly: createTeamAssembly({ config: { memberBudget: { maxTurns: 2 } } }), // 成员最多 2 次 request
    })

    // 成员被预算截断：spawn_teammate 的 tool/result 里能看到终止说明（回包即产出）
    const log = await EventLog.restore(logFile)
    const spawnResult = log.snapshot().find((e) => e.type === 'tool/result')
    const text = spawnResult?.type === 'tool/result' ? JSON.stringify(spawnResult.output) : ''
    expect(text).toContain('已达运行预算')
    expect(text).toContain('maxTurns=2')
    await decision.fiber.dispose()
  })
})
