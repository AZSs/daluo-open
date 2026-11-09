import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '@daluo/core/internal'
import { createTeamAssembly } from '../src/index.ts'
import { LlmClient, type LlmToolCall } from '@daluo/core/internal'
import { existsSync } from 'node:fs'

import { EventLog } from '@daluo/core/internal'
import { seatLogFileIn } from '@daluo/core/internal'
import { setPeersDir } from '@daluo/core/internal'

/**
 * 议会 E2E（spec/council.md Testing 判据末条）：**真 AgentRunner + 真 team**，仅 LLM mock。
 *
 * 验的是「编排真的接通了」：Lead 调 convene_council → 席位作为**真成员**被 spawn
 * （落 Root 日志的 team/member）→ 产出被聚合 → 裁决回 Lead。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-council-e2e-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  setPeersDir(undefined)
})

/** 按调用次数返回预置响应（Lead 与席位共享，fetch 天然按序）。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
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
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

const contrib = (authority: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({ authority, summary: `${authority} 的意见`, additions: [], risks: [], challenges: [], alternatives: [], ...over })

describe('议会 E2E（真 AgentRunner + 真 team，LLM mock）', () => {
  it('Lead 召集议会 → 席位作为真成员被 spawn → 裁决回 Lead', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')

    const llm = sequencedLlm([
      // ① Lead：召集议会（两席，避免 5 席的 mock 序列过长）
      { toolCalls: [call('c1', 'convene_council', {
        objective: '给 agent 加缓存层',
        seats: [
          { authority: 'exp', charter: '扩张', pillar: 'expansion' },
          { authority: 'con', charter: '约束', pillar: 'constraint' },
          { authority: 'syn', charter: '合成', pillar: 'balance' },
        ],
      })] },
      // ② 席位产出（并行，但 mock 按序返回——顺序不保证，故三个都预置）
      { content: contrib('exp', { additions: [{ id: 'it-2', title: '加 LRU 缓存', detail: '缓存 LLM 调用' }] }) },
      { content: contrib('con', { risks: [{ claim: '内存可能涨', severity: 'medium', mitigation: '限上界' }] }) },
      { content: contrib('syn') },
      // ③ Lead 把裁决**显式编译**为任务（决策 12）
      { toolCalls: [call('c2', 'council_compile_plan', {})] },
      // ④ Lead 汇总
      { content: '议会裁决已收到：加 LRU 缓存' },
    ])

    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '这个方案要不要做？召集议会审一下',
      sessionId: 'lead_council',
      logFile,
      llm,
      decision,
      teamAssembly: createTeamAssembly(),
      env: { cwd: dir }, // 席位于项目 .daluo/seats（决策 28）——隔离到临时目录，别写进仓库
    })

    // Lead 拿到了裁决（含席位提的条目）
    expect(result.reply).toContain('LRU')

    // ★ 席位是**真成员**：Root 日志里落了 team/member（证明复用 team 而非新建原语）
    // 成员名带会场序号（`<authority>#<seq>`）——允许同会话重复召集
    const log = await EventLog.restore(logFile)
    const members = log.state.team.members.map((m) => m.name.replace(/#\d+$/, '')).sort()
    expect(members).toEqual(['con', 'exp', 'syn'])

    // ★ C6 执行闭环：编译工具把裁决**真落进任务板**（team/task 事件 + pending 无主）
    const tasks = log.state.team.tasks
    expect(tasks.length).toBeGreaterThan(0)
    expect(tasks.every((t) => t.status === 'pending')).toBe(true)
    expect(tasks.some((t) => t.subject.includes('LRU'))).toBe(true)
    expect(tasks[0]!.description).toContain('[council:')

    // ★ 席位跨进程持久（决策 28）：席位会话落在**项目** `.daluo/seats/`，不是 tmpdir——
    // 「常驻编制」不该每重启一次忘光。用**全新 EventLog 实例读磁盘**验证（不是复用内存态）。
    const seatFile = seatLogFileIn(dir, 'exp')
    expect(existsSync(seatFile)).toBe(true)
    const seatLog = await EventLog.restore(seatFile)
    expect(seatLog.snapshot().length).toBeGreaterThan(0)
    expect(seatLog.snapshot().some((e) => e.type === 'message/user')).toBe(true) // 席位 prompt 真落盘

    // 裁决经由 tool/result 回到 Lead（含风险留痕）
    // 首个 tool/result = convene_council 的裁决（tool/result 只有 toolCallId，无工具名；顺序即调用序）
    const toolResult = log.snapshot().find((e) => e.type === 'tool/result')
    // 输出是 { rendered, verdict }（决策 10 结构化出口）——取渲染文本断言
    const raw = toolResult?.type === 'tool/result' ? toolResult.output : undefined
    const text = typeof raw === 'string' ? raw : String((raw as { rendered?: string } | undefined)?.rendered ?? '')
    expect(text).toContain('加 LRU 缓存')
    expect(text).toContain('内存可能涨')

    await decision.fiber.dispose()
  })

  it('议会裁决含否决警告时 Lead 能看到（blocking 不被吞）', async () => {
    const dir = await tempDir()
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')

    const llm = sequencedLlm([
      { toolCalls: [call('c1', 'convene_council', {
        objective: '删掉所有测试',
        seats: [
          { authority: 'exp', charter: '扩张', pillar: 'expansion' },
          { authority: 'guard', charter: '约束', pillar: 'constraint' },
        ],
      })] },
      { content: contrib('exp') },
      { content: contrib('guard', { challenges: [{ text: '会失去回归保护', severity: 'blocking' }] }) },
      { content: '议会否决了这个方案' },
    ])

    const decision = new Context()
    await new AgentRunner().run({
      prompt: '审一下', sessionId: 'lead_veto', logFile, llm, decision, teamAssembly: createTeamAssembly(),
      env: { cwd: dir }, // 同上：席位隔离到临时项目目录
    })

    const log = await EventLog.restore(logFile)
    const toolResult = log.snapshot().find((e) => e.type === 'tool/result')
    // 输出是 { rendered, verdict }（决策 10 结构化出口）——取渲染文本断言
    const raw = toolResult?.type === 'tool/result' ? toolResult.output : undefined
    const text = typeof raw === 'string' ? raw : String((raw as { rendered?: string } | undefined)?.rendered ?? '')
    expect(text).toMatch(/否决|blocking/i)
    expect(text).toContain('会失去回归保护')

    await decision.fiber.dispose()
  })
})
