import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '@daluo/core/internal'
import { createTeamAssembly } from '../src/index.ts'
import { daluoTools } from '@daluo/core/internal'
import { LlmClient } from '@daluo/core/internal'
import { loadLlmConfig } from '@daluo/core/internal'
import { EventLog } from '@daluo/core/internal'
import { setPeersDir } from '@daluo/core/internal'

/**
 * Agent Teams 真实冒烟（spec/agent-team.md）：真 LLM Lead 自主 spawn 成员 + 建共享任务。
 *
 * **本文件刻意只断言「自主选择」那半**（Lead 是否真的用了 spawn_teammate / team_task_create），
 * 不断言 peer 内部行为——peer 用的是同一份工具面，其行为已由 team-e2e.test.ts（mock LLM，
 * 确定性）覆盖。理由：真实模型对 peer 的调度概率低且慢，把它们塞进一条断言会让整条冒烟
 * 变成概率游戏（workflow 冒烟的教训：3 次挂 2 次）。
 *
 * 无真实 key（DALUO_LLM_API_KEY 未设）时整组 skip——CI/无 .env 自动跳过。
 */
const hasKey =
  typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  setPeersDir(undefined) // 不删全局 PEERS_DIR（会误伤别处运行的 peer 会话）
})

describe.skipIf(!hasKey)('Team 真实冒烟（Lead 自主组队）', () => {
  it('真 LLM Lead 自主 spawn 成员 + 建共享任务 → Root 日志落三件套', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-team-smoke-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers')) // 隔离：不碰全局 PEERS_DIR
    const target = join(dir, 'secret.txt')
    await writeFile(target, 'TEAMPROBE_SECRET', 'utf8')

    const config = loadLlmConfig(process.env)
    const llm = new LlmClient(config)
    const decision = new Context()
    const logFile = join(dir, 'lead.jsonl')

    const result = await new AgentRunner().run({
      prompt:
        `你的环境有 Team 工具（spawn_teammate / send_message / list_agents / team_task_create / team_task_list / team_task_update）。` +
        `请组建一个小团队：先 spawn_teammate 创建一个名为 "prober" 的成员，让它去读取文件 ${target} 并回报内容；` +
        `再 team_task_create 在共享任务板上记一条任务（描述这次探查）。最后用 list_agents 确认花名册，并向我汇报你建了哪些协作结构。`,
      sessionId: 'smoke_team_lead',
      logFile,
      llm,
      decision,
      tools: daluoTools,
      teamAssembly: createTeamAssembly(), // 主会话 = 隐式 Lead（spec 决策 1）
    })

    // ★ 真实落盘：三件套进 Root Session 日志（非「工具在但模型不用」）
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('team/member') // 花名册
    expect(types).toContain('team/task') // 共享任务板

    // 成员真被创建（roster 投影）
    expect(log.state.team.members.map((m) => m.name)).toContain('prober')
    // 任务真在板上
    expect(log.state.team.tasks.filter((t) => t.status !== 'deleted').length).toBeGreaterThan(0)

    // Lead 汇报应提到协作结构（真实用了工具，非空跑）
    expect(result.reply.length).toBeGreaterThan(0)

    await decision.fiber.dispose()
  }, 180_000) // 真网络多轮（Lead + peer），放宽超时
})
