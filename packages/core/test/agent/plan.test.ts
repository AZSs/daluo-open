import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { readFileTool, writeFileTool, editTool, multieditTool, bashTool } from '../../src/agent/tools/index.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { createEnterPlanModeTool, createExitPlanModeTool } from '../../src/agent/tools/plan.ts'
import { createGoalTool } from '../../src/agent/tools/goal.ts'
import { PLAN_PROMPT } from '../../src/agent/request-step.ts'
import type { Goal } from '../../src/session/event/schema.ts'

/** plan 模式 + goal（spec/plan-mode.md + spec/goal.md）：工具 append 事件 + 只读约束 + 跨轮持久化。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-plan-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

describe('plan 工具对（append plan/mode 事件）', () => {
  it('enter → exit 投影 state.planMode 翻转', async () => {
    let events: { type: string; active?: boolean }[] = []
    const enter = createEnterPlanModeTool(async (e) => { events.push(e) })
    const exit = createExitPlanModeTool(async (e) => { events.push(e) })
    expect(await enter.run({})).toMatchObject({ kind: 'success' })
    expect(await exit.run({ plan: '先读再改' })).toEqual({ kind: 'success', output: '先读再改' })
    expect(events).toEqual([{ type: 'plan/mode', active: true }, { type: 'plan/mode', active: false }])
  })

  it('exit 无 plan → 返回默认文本', async () => {
    const exit = createExitPlanModeTool(async () => {})
    expect(await exit.run({})).toEqual({ kind: 'success', output: '已退出计划模式' })
  })
})

describe('goal 工具（operation 判别）', () => {
  it('create → get → update 状态流转', async () => {
    let stored: Goal | undefined
    const annotate = async (e: { type: 'goal/set'; goalId: string; objective: string; status: Goal['status']; criteria?: string }) => {
      stored = { goalId: e.goalId, objective: e.objective, status: e.status, ...(e.criteria ? { criteria: e.criteria } : {}) }
    }
    const tool = createGoalTool(annotate, () => stored)
    expect(await tool.run({ operation: 'get' })).toEqual({ kind: 'success', output: '(未设定目标)' })
    const created = await tool.run({ operation: 'create', objective: '修复登录', criteria: '全绿' })
    expect(created.kind).toBe('success')
    expect(stored?.objective).toBe('修复登录')
    const got = await tool.run({ operation: 'get' })
    expect(got.kind === 'success' ? got.output : '').toContain('修复登录')
    await tool.run({ operation: 'update', status: 'completed' })
    expect(stored?.status).toBe('completed')
  })

  it('update 未设目标 → error；create 缺 objective → error', async () => {
    const tool = createGoalTool(async () => {}, () => undefined)
    expect(await tool.run({ operation: 'update', status: 'completed' })).toMatchObject({ kind: 'error' })
    expect(await tool.run({ operation: 'create' })).toMatchObject({ kind: 'error' })
  })

  it('非法 operation / 非法 status → error（不 append）', async () => {
    const tool = createGoalTool(async () => {}, () => ({ goalId: 'g1', objective: 'x', status: 'active' }))
    expect(await tool.run({ operation: 'delete' })).toMatchObject({ kind: 'error' })
    expect(await tool.run({ operation: 'update', status: 'done' })).toMatchObject({ kind: 'error' })
  })

  it('get 回显含 status/objective/criteria', async () => {
    const tool = createGoalTool(async () => {}, () => ({ goalId: 'g1', objective: '修复登录', status: 'active', criteria: '全绿' }))
    expect(await tool.run({ operation: 'get' })).toEqual({ kind: 'success', output: '[active] 修复登录（判据：全绿）' })
  })
})

describe('plan 模式只读约束（policy）', () => {
  it('plan 活跃时 write/edit 被 deny；enter/exit/read 放行', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.ts')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [] })) // 挂 policy（plan 只读约束在 policy 里）
    const llm = llmWith([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      { toolCalls: [call('c2', 'write_file', { path: join(dir, 'b.ts'), content: 'x' })] },
      { content: '收到' },
    ])
    await new AgentRunner().run({ prompt: '计划', sessionId: 's1', logFile, llm, decision, tools: [writeFileTool] })
    const log = await EventLog.restore(logFile)
    const w = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    expect(w?.type === 'tool/result' ? w.output : null).toMatchObject({ error: expect.stringContaining('只读') })
    await decision.fiber.dispose()
  })

  it('plan 活跃时 goal/todo（会话元数据写，非外部副作用）放行；write 仍 deny', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.ts')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [] }))
    const llm = llmWith([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      {
        toolCalls: [
          call('c2', 'goal', { operation: 'create', objective: '修 bug' }),
          call('c3', 'todo_write', { todos: [{ id: 't1', content: '读代码', status: 'pending' }] }),
        ],
      },
      { toolCalls: [call('c4', 'write_file', { path: join(dir, 'b.ts'), content: 'x' })] },
      { content: '收到' },
    ])
    // `goal` 工具随**目标模式**注册（2026-09-16 起缺省关）——本条判的是 plan 模式对它的放行，
    // 所以要把模式开上；否则工具压根不在工具面里，报的是「未知工具」而不是「只读护栏放行」。
    await new AgentRunner().run({
      prompt: '计划', sessionId: 's1', logFile, llm, decision, tools: [writeFileTool], requireGoalCompletion: true,
    })
    const log = await EventLog.restore(logFile)
    const g = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    const t = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c3')
    const w = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c4')
    expect(g?.type === 'tool/result' ? g.output : null).toBe('已设定目标：修 bug')
    expect(t?.type === 'tool/result' ? t.output : null).toBe('[ ] 读代码')
    expect(w?.type === 'tool/result' ? w.output : null).toMatchObject({ error: expect.stringContaining('只读') })
    await decision.fiber.dispose()
  })
})

describe('plan/goal 跨轮持久化（真 AgentRunner）', () => {
  it('回合1 enter_plan_mode + goal create → 回合2 restore 后 planMode/goal 仍在', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const runner = new AgentRunner()

    const t1 = llmWith([
      {
        toolCalls: [
          call('c1', 'enter_plan_mode', {}),
          call('c2', 'goal', { operation: 'create', objective: '修 bug' }),
        ],
      },
      { content: '计划中' },
    ])
    // 两回合都开目标模式：`goal` 工具随模式注册（缺省关），且跨轮持久化要同一模式的会话才可比
    await runner.run({ prompt: '规划', sessionId: 's1', logFile, llm: t1, decision, requireGoalCompletion: true })

    const t2 = llmWith([{ content: '继续' }])
    await runner.run({ prompt: '继续', sessionId: 's1', logFile, llm: t2, decision, requireGoalCompletion: true })

    const log = await EventLog.restore(logFile)
    expect(log.state.planMode).toBe(true)
    expect(log.state.goal?.objective).toBe('修 bug')
    await decision.fiber.dispose()
  })
})

/**
 * 收敛指引（spec/plan-mode.md 演进节「指引层」）：探针 3 证据——plan-guard 的两条
 * `[system 纠正]`（含「再有 N 轮会被停」）被忽略两次，模型 20 轮被止损且无计划。
 * 闸只能兜底；指引要让模型**不需要被止损**：静态指引补「计划要素 + 收敛纪律」，
 * 动态块补**每轮可见的实时预算**。
 */
describe('plan 收敛指引（三处：静态 / 动态块 / 工具描述）', () => {
  it('★ 静态 PLAN_PROMPT：含计划要素与收敛纪律（不只是「怎么进怎么提交」）', () => {
    expect(PLAN_PROMPT).toContain('改哪些文件')
    expect(PLAN_PROMPT).toContain('分几步')
    expect(PLAN_PROMPT).toMatch(/验证/)
    expect(PLAN_PROMPT).toMatch(/够|不要再为完备|立刻提交/) // 收敛纪律
    expect(PLAN_PROMPT).toMatch(/上限|会被停|拿不到计划/) // 让「拖太久 = 拿不到计划」可见
    // 质量门槛（spec/plan-mode.md 演进节「必查清单」）：锚点 + 未核实 + 自检
    expect(PLAN_PROMPT).toMatch(/行号/)
    expect(PLAN_PROMPT).toMatch(/未核实/)
    expect(PLAN_PROMPT).toMatch(/注册/)
  })

  it('★ 动态块带**实时预算**（已探索 N 轮 / 上限 M）——每轮可见，比一次性纠正显眼', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const seen: string[] = []
    let n = 0
    const fetchMock = vi.fn(async (_url: string, init: { body?: string }) => {
      seen.push(String(init?.body ?? ''))
      n += 1
      // 前 2 轮：进计划模式 + 两次只读探索；第 3 轮：提交计划
      const body = n === 1
        ? { name: 'enter_plan_mode', arguments: '{}' }
        : n <= 3
          ? { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'calc.mjs') }) }
          : { name: 'exit_plan_mode', arguments: JSON.stringify({ plan: '改 calc.mjs 的 add；跑 node test.mjs 验证' }) }
      const isTool = n <= 4
      return new Response(JSON.stringify({
        choices: [{
          index: 0, finish_reason: isTool ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant', content: isTool ? null : '计划已提交',
            ...(isTool ? { tool_calls: [{ id: `c${n}`, type: 'function', function: body }] } : {}),
          },
        }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dir, 'calc.mjs'), 'export const add = (a,b) => a-b\n', 'utf8')
    await new AgentRunner().run({
      prompt: '先探索再给计划', sessionId: 's1', logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [readFileTool],
      env: { cwd: dir }, // 计划文件路径由 cwd 推导（spec/plan-mode.md 演进节）
      budget: { maxTurns: 10 },
    })
    // 第 3 轮（已探索 2 轮）的请求里应带实时预算
    const inPlan = seen.filter((b) => b.includes('计划模式'))
    expect(inPlan.length).toBeGreaterThan(0)
    expect(inPlan.some((b) => /已探索\s*\d+\s*轮/.test(b) && /上限\s*\d+/.test(b))).toBe(true)
    // 计划文件路径必须给到模型（plan 模式唯一可写对象——上游的收敛机制）
    expect(inPlan.some((b) => /计划文件/.test(b) && /\.daluo\/plans\//.test(b))).toBe(true)
    await decision.fiber.dispose()
  }, 30_000)

  it('工具描述：exit_plan_mode 的 plan 参数点名要素清单（模型必读处）', () => {
    const exit = createExitPlanModeTool(async () => undefined)
    const desc = String((exit.parameters as { properties?: Record<string, { description?: string }> }).properties?.plan?.description ?? '')
    expect(desc).toContain('改哪些文件')
    expect(desc).toMatch(/分几步|步骤/)
  })
})

/**
 * 计划文件（spec/plan-mode.md 演进节）：plan 模式开**窄例外**——只允许写计划文件
 * （`<cwd>/.daluo/plans/*.md`），其余仍拒。动机：上游的计划文件是**收敛机制**
 * （模型用此刻正在做的「调工具」增量写出交付物），我们此前禁止一切写 → 交付物只能一次性
 * 塞进 exit_plan_mode 参数，纯工具循环的模型 18 次真跑全卡在这里。
 * **本组重点在安全边界**：例外必须窄，越界一律仍拒。
 */
describe('计划文件：plan 模式唯一可写对象（窄例外）', () => {
  async function planWriteCase(dir: string, target: string, toolName = 'write_file'): Promise<unknown> {
    const logFile = join(dir, `s-${Math.random().toString(36).slice(2)}.jsonl`)
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [] }))
    const args = toolName === 'multiedit'
      ? { edits: JSON.parse(target) }
      : { path: target, content: 'x' }
    const llm = llmWith([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      { toolCalls: [call('c2', toolName, args as Record<string, unknown>)] },
      { content: '收到' },
    ])
    await new AgentRunner().run({
      prompt: '计划', sessionId: 's1', logFile, llm, decision,
      tools: [writeFileTool, editTool, multieditTool],
    })
    const log = await EventLog.restore(logFile)
    const r = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    await decision.fiber.dispose()
    return r?.type === 'tool/result' ? r.output : null
  }

  it('★ 写 <cwd>/.daluo/plans/x.md → 放行（唯一的写例外）', async () => {
    const dir = await tempDir()
    const out = await planWriteCase(dir, join(dir, '.daluo', 'plans', 'p1.md'))
    expect(JSON.stringify(out)).not.toContain('只读')
  })

  it('★ 写 <cwd>/src/x.ts → 仍 deny（例外必须窄）', async () => {
    const dir = await tempDir()
    const out = await planWriteCase(dir, join(dir, 'src', 'x.ts'))
    expect(JSON.stringify(out)).toContain('只读')
  })

  it('★ 写 <cwd>/.daluo/other/x.md（同前缀但不在 plans/）→ 仍 deny', async () => {
    const dir = await tempDir()
    const out = await planWriteCase(dir, join(dir, '.daluo', 'other', 'x.md'))
    expect(JSON.stringify(out)).toContain('只读')
  })

  it('★ 逃逸：../plans/x.md → 仍 deny', async () => {
    const dir = await tempDir()
    const out = await planWriteCase(dir, join(dir, '..', 'plans', 'x.md'))
    expect(JSON.stringify(out)).toContain('只读')
  })

  it('★ multiedit 混合路径（一个在 plans 内、一个在外）→ 仍 deny（全路径判据）', async () => {
    const dir = await tempDir()
    const edits = JSON.stringify([
      { path: join(dir, '.daluo', 'plans', 'p.md'), oldText: 'a', newText: 'b' },
      { path: join(dir, 'src', 'x.ts'), oldText: 'a', newText: 'b' },
    ])
    const out = await planWriteCase(dir, edits, 'multiedit')
    expect(JSON.stringify(out)).toMatch(/只读|需先 read_file/) // 至少不能真写出去
  })
})

/**
 * plan 模式的 bash 判据改判（spec/plan-mode.md 演进节）：**OS 只读档 + 逃逸门**，
 * 取代原「只读程序白名单 + 保守分词」（实测误伤 4–6 次/run：`ls A; echo; ls B` 这类纯读命令被拒）。
 * 直驱 policy（不经 runner）：既能断言判定，也能断言**只读档真的注入了 input.sandbox**。
 */
describe('plan 模式 bash：只读档 + 逃逸门', () => {
  const bashExec = (command: string, cwd: string) => ({
    toolCallId: 'c1',
    toolName: 'bash',
    input: { command },
    meta: { readOnly: false, shell: true } as const,
    mode: 'plan' as const,
  })

  async function decide(
    command: string,
    sandboxAvailable: boolean,
    opts: { forbiddenCommands?: string[]; enableBashSandbox?: boolean } = {},
  ): Promise<{ kind: string; sandbox?: { workspace?: string; readOnly?: boolean }; reason?: string }> {
    const { setSandboxProbe, setSandboxChains } = await import('../../src/agent/tools/sandbox.ts')
    // 链也必须注入：win32 是空链，而链为空时探针无关（只注入探针在 Windows 上等于没注入）
    setSandboxChains(sandboxAvailable ? { [process.platform]: ['seatbelt'] } : undefined)
    setSandboxProbe(() => sandboxAvailable)
    try {
      const dir = await tempDir()
      const policy = createPolicy({
        cwd: dir,
        ...(opts.forbiddenCommands ? { forbiddenCommands: opts.forbiddenCommands } : {}),
        enableBashSandbox: opts.enableBashSandbox ?? true,
      })
      const out = policy(bashExec(command.replaceAll('{CWD}', dir), dir)) as { kind: string; input?: unknown; reason?: string }
      const input = (out.input ?? {}) as { sandbox?: { workspace?: string; readOnly?: boolean } }
      return { kind: out.kind, ...(out.reason ? { reason: out.reason } : {}), ...(input.sandbox ? { sandbox: input.sandbox } : {}) }
    } finally {
      const { setSandboxProbe, setSandboxChains } = await import('../../src/agent/tools/sandbox.ts')
      setSandboxProbe(undefined)
      setSandboxChains(undefined)
    }
  }

  it('★ 有后端：真实误伤形状（`cd <abs> && grep`）不再被拒，且 input.sandbox 切只读档', async () => {
    // 命令逐字取自真实 trace（.scratch/plan-probe-traces/*.jsonl，全量出现 40+ 次）：
    // 旧判据取首 token = `cd`（不在 SAFE_READONLY_PROGRAMS）→ 一律 ask，纯读命令被误伤。
    const d = await decide('cd {CWD} && grep -rn "sandbox" packages/opencode/src/tool/', true)
    expect(d.kind).toBe('allow')
    expect(d.sandbox?.readOnly).toBe(true) // ← 真断言：只读档注入到工具 input
  }, 30_000)

  it('★ 有后端：多段纯读（`pwd; ls; cat`）也放行', async () => {
    const d = await decide('pwd; ls packages | head -50; cat package.json | head -40', true)
    expect(d.kind).toBe('allow')
    expect(d.sandbox?.readOnly).toBe(true)
  }, 30_000)

  it('★ 有后端：写形状命令不在策略层拦（交给 OS 只读档）——但同样带 readOnly 标记', async () => {
    const d = await decide('echo x > /tmp/daluo-plan-probe.txt', true)
    expect(d.kind).toBe('allow')
    expect(d.sandbox?.readOnly).toBe(true)
  }, 30_000)

  it('★ 调用方漏开 enableBashSandbox：plan 仍强制注入只读档（保证不依赖开关）', async () => {
    const d = await decide('ls', true, { enableBashSandbox: false })
    expect(d.kind).toBe('allow')
    expect(d.sandbox?.readOnly).toBe(true)
  }, 30_000)

  it('★ 逃逸门接回：`cd ..` 出界在 plan 分支也照样拒（此前 plan 分支绕过逃逸检查）', async () => {
    const d = await decide('cd ../../.. && cat /etc/hosts', true)
    expect(d.kind).toBe('deny')
  }, 30_000)

  it('★ 禁命令兜底不因放行而失效：`mkfs` 类在 plan 分支仍 deny', async () => {
    const d = await decide('mkfs.ext4 /dev/sda', true, { forbiddenCommands: ['mkfs'] })
    expect(d.kind).toBe('deny')
  }, 30_000)

  it('无后端（win32 场景，探针 false）：回退严格判据——单一只读程序放行、复合命令 ask', async () => {
    const ok = await decide('ls', false)
    expect(ok.kind).toBe('allow')
    expect(ok.sandbox?.readOnly).toBeUndefined() // 无后端 → 不注入只读档（没有 OS 强制可用）
    // 回退档下，真实误伤形状仍 ask（记档缺口：无 OS 强制可用时只能保守）
    expect((await decide('cd {CWD} && grep -rn x .', false)).kind).toBe('ask')
  }, 30_000)
})
