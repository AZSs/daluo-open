import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { SUBAGENTS_DIR } from '../../src/agent/async-agent.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { SubagentRole } from '../../src/agent/tools/subagent.ts'

/**
 * 具名角色子代理（R9；spec/subagent-roles.md）——**装配层（runner）E2E**。
 *
 * 钉的是**真正被消费的那份数据**：①子代理发给模型的 `tools` 清单（= 角色的白名单）；
 * ②子代理的系统提示里有 persona；③角色声明的 model 真的换了；④白名单外的工具在子代理里**真的调不动**。
 * 「解析函数返回了什么」不算证据（本仓栽过：`escalate` 只进了 assembly.tools 而没进交出去的 tools）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-roles-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 假工具 = (name: string): Tool => ({
  name,
  description: `${name} 工具`,
  parameters: { type: 'object', properties: {} },
  readOnly: true,
  run: async () => ({ kind: 'success', output: `${name}-ok` }),
})

/** 预置响应序列 + **捕获每次请求体**（请求体里才有被消费的 tools / model / messages）。 */
function 捕获Llm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]) {
  let n = 0
  const 请求: { model?: string; tools?: { function?: { name?: string } }[]; messages?: { role?: string; content?: unknown }[] }[] = []
  const fetchMock = vi.fn(async (_url: string, init?: { body?: unknown }) => {
    if (typeof init?.body === 'string') 请求.push(JSON.parse(init.body))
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

const 角色: readonly SubagentRole[] = [
  { name: 'log-forensics', persona: '你是日志取证者，只读日志，不写任何文件', tools: ['read'], model: 'forensics-model' },
]

/** 主代理派一个具名角色子代理；子代理先试图调白名单外的 write（应失败），再回报。 */
async function 跑一轮(
  dir: string,
  roles: readonly SubagentRole[],
  opts: { 提问工具?: boolean; compactForModel?: (m: string) => { contextWindowTokens: number; keepMessages: number } } = {},
) {
  const { llm, 请求 } = 捕获Llm([
    { toolCalls: [{ id: 'c1', type: 'function' as const, name: 'subagent', arguments: JSON.stringify({ task: '看日志', role: 'log-forensics' }) }] },
    { toolCalls: [{ id: 'c2', type: 'function' as const, name: 'write', arguments: JSON.stringify({ path: 'x.txt', content: 'y' }) }] },
    { content: '我只读，不改文件' },
    { content: '汇总完成' },
  ])
  const logFile = join(dir, 'main.jsonl')
  const runner = new AgentRunner()
  const result = await runner.run({
    prompt: '派日志取证角色',
    sessionId: 'main_1',
    logFile,
    llm,
    decision: new Context(),
    tools: [假工具('read'), 假工具('write'), 假工具('grep')], // 装配目录（三个都在）
    enableSubagent: true,
    subagentRoles: roles,
    // 提问工具（`ask_user_question`）只在装配方给了通道时才注册 —— G5-09 的判据要它**在场**才好对照
    ...(opts.提问工具 === true ? { askQuestion: async () => ({ answer: '（判据用，不真问）' }) } : {}),
    ...(opts.compactForModel !== undefined ? { compactForModel: opts.compactForModel } : {}),
    requireGoalCompletion: false,
  })
  return { result, 请求, logFile }
}

describe('R9 装配层：角色真的约束了子代理', () => {
  it('★ 子代理发给模型的工具清单 = **角色白名单**（write/grep 都不在），persona 进系统提示，model 换成角色的', async () => {
    const dir = await tempDir()
    const { result, 请求, logFile } = await 跑一轮(dir, 角色)
    expect(result.reply).toBe('汇总完成')

    // 子代理那次请求：**第 2 次**（主 1 → 子 1 → 子 2 → 主 2）
    const 子请求 = 请求[1]!
    const 子工具名 = 子请求.tools?.map((t) => t.function?.name) ?? []
    expect(子工具名, '角色白名单里的那个在').toContain('read')
    expect(子工具名, '白名单外的**目录**工具一个都不给（write 是最要紧的那个）').not.toContain('write')
    // 旧名也不能漏（数组 toContain 是严格相等，`write_file` 不会被 `write` 抓到）
    expect(子工具名, '白名单外的**目录**工具一个都不给（write 是最要紧的那个）').not.toContain('write')
    expect(子工具名, '旧名泄漏').not.toContain('write_file')
    expect(子工具名, 'grep 不在白名单 ⇒ 也不给').not.toContain('grep')
    // 基座脚手架（todo/plan/task_list/declare_unverifiable）**不受角色控制**——它们是"跑一个 agent"的
    // 最小面，不是产品的可下发能力（spec/subagent-roles.md 决策 8）。这里**显式断言它们在**：
    // 是文档化的行为，不是碰巧（写下来才叫边界，没写下来就是漏洞）。
    expect(子工具名, '脚手架仍在（角色管的是装配目录）').toContain('task_list')
    expect(子请求.model, '角色声明的 model 真的换了').toBe('forensics-model')
    const 系统 = JSON.stringify(子请求.messages ?? [])
    expect(系统, 'persona 进了子代理这次请求（extraSystem 走 contextNote，进的是随请求带的上下文）').toContain('你是日志取证者')
    expect(JSON.stringify(请求[0]!.messages ?? []), '主代理那次**没有**角色 persona').not.toContain('你是日志取证者')
    // 主代理那一次**不受影响**（还是主模型 + 装配目录里的三个都在）
    expect(请求[0]!.model).toBe('main-model')
    const 主工具名 = 请求[0]!.tools?.map((t) => t.function?.name) ?? []
    for (const n of ['grep', 'read', 'write']) expect(主工具名, `主代理该有 ${n}`).toContain(n)

    // ★ 白名单外的工具在子代理里**真的调不动**（不是"清单里没有"而已）
    const 主log = await EventLog.restore(logFile)
    const start = 主log.snapshot().find((e) => e.type === 'subagent/start')
    const subId = (start as { subagentId: string }).subagentId
    const 子log = await EventLog.restore(join(SUBAGENTS_DIR, `${subId}.jsonl`))
    const 工具结果 = 子log.snapshot().filter((e) => e.type === 'tool/result').map((e) => JSON.stringify(e)).join('\n')
    expect(工具结果, 'write 在子代理里是未注册工具').toContain('未注册工具')
    expect(工具结果).toContain('write')
  })

  /**
   * `G5-09`：子代理**没有提问工具**，所以「遇阻塞怎么办」必须**写进它的系统提示** —— 否则「没有工具」
   * 本身不说话，模型可能去猜一个答案或停在半路。判据打在**被消费的那份请求体**上（同本文件既有口径）。
   */
  it('★ 子代理拿到「回报纪律」、主代理没有；提问工具只在主代理的面上（G5-09）', async () => {
    const dir = await tempDir()
    const { 请求 } = await 跑一轮(dir, 角色, { 提问工具: true })

    const 子系统 = JSON.stringify(请求[1]!.messages ?? [])
    expect(子系统, '回报纪律进了子代理的系统提示').toContain('子代理回报纪律')
    expect(子系统, '要点名「不向人提问」').toContain('不向人提问')
    expect(子系统, '并给出该写什么（阻塞 / 已确证的事实 / 可选下一步）').toContain('你已经确证了哪些事实')
    expect(子系统, '角色 persona 仍在（纪律不挤掉它）').toContain('你是日志取证者')

    const 主系统 = JSON.stringify(请求[0]!.messages ?? [])
    expect(主系统, '主代理那边没有这条纪律（它与人的通道不受影响）').not.toContain('子代理回报纪律')

    const 子工具名 = 请求[1]!.tools?.map((t) => t.function?.name) ?? []
    const 主工具名 = 请求[0]!.tools?.map((t) => t.function?.name) ?? []
    expect(主工具名, '主代理有提问工具（对照，证明它真的注册了）').toContain('ask_user_question')
    expect(子工具名, '子代理**没有**提问工具 ⇒ 只能回报').not.toContain('ask_user_question')
  })

  /**
   * `G5-57`：角色声明了 model ⇒ 子代理跑在**异构模型**上，而「上下文窗口」是**模型属性** ——
   * 沿用父的窗口会让子模型窗口更小时压缩触发过晚（撞提供方 400）、更大时每轮白压。
   *
   * 判据打在**子会话日志的真事件**上：给一个 1,000 token 的小窗口 ⇒ 子的阈值变 0 ⇒ 第一轮就过压缩路径，
   * 日志里必然留下 `compaction/reclaim` 裁决（拒了也留痕）；不带解析器时子继承父的窗口 ⇒ 那条事件**不出现**。
   */
  it('★ 子代理换模型 ⇒ 压缩预算按**子模型的窗口**算（子日志里出现压缩裁决）', async () => {
    const dir = await tempDir()
    const 收到: string[] = []
    const { result, logFile } = await 跑一轮(dir, 角色, {
      compactForModel: (m) => {
        收到.push(m)
        return { contextWindowTokens: 1_000, keepMessages: 1 }
      },
    })
    expect(result.reply).toBe('汇总完成')
    expect(收到, '解析器拿到的就是角色声明的那个模型').toEqual(['forensics-model'])

    const 主log = await EventLog.restore(logFile)
    const start = 主log.snapshot().find((e) => e.type === 'subagent/start') as { subagentId: string }
    const 子log = await EventLog.restore(join(SUBAGENTS_DIR, `${start.subagentId}.jsonl`))
    const 裁决 = 子log.snapshot().filter((e) => e.type === 'compaction/reclaim')
    expect(裁决.length, '子按 1000 token 窗口算 ⇒ 第一轮就过压缩路径（拒也留裁决）').toBeGreaterThan(0)

    // 对照：**不给**解析器 ⇒ 子继承父的窗口 ⇒ 压缩路径一次都不走（父那次请求没有 compact 预算）
    const dir2 = await tempDir()
    const 对照 = await 跑一轮(dir2, 角色)
    const 主log2 = await EventLog.restore(对照.logFile)
    const start2 = 主log2.snapshot().find((e) => e.type === 'subagent/start') as { subagentId: string }
    const 子log2 = await EventLog.restore(join(SUBAGENTS_DIR, `${start2.subagentId}.jsonl`))
    expect(子log2.snapshot().filter((e) => e.type === 'compaction/reclaim').length, '没有预算 ⇒ 不压').toBe(0)
  })

  it('★ 角色没声明 model ⇒ 继承主代理的模型（决策：model 是可选的差异化，不是必填）', async () => {
    const dir = await tempDir()
    const { 请求 } = await 跑一轮(dir, [{ name: 'log-forensics', persona: '只读', tools: ['read'] }])
    expect(请求[1]!.model, '没声明就继承').toBe('main-model')
    const 名 = 请求[1]!.tools?.map((t) => t.function?.name) ?? []
    expect(名).toContain('read')
    expect(名, '白名单外的目录工具仍被挡（与 model 缺省无关）').not.toContain('write')
    // 旧名也不能漏（数组 toContain 是严格相等，`write_file` 不会被 `write` 抓到）
    expect(名, '白名单外的目录工具仍被挡（与 model 缺省无关）').not.toContain('write')
    expect(名, '旧名泄漏').not.toContain('write_file')
  })

  it('★ 装配期 fail loud：角色白名单里有目录里没有的工具 ⇒ 整轮起不来（不是悄悄少给）', async () => {
    const dir = await tempDir()
    await expect(跑一轮(dir, [{ name: 'x', persona: 'p', tools: ['不存在的工具'] }])).rejects.toThrow(/不存在的工具/)
  })
})
