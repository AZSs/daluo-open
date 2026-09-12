import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import {
  actionsPerformed,
  activeGoal,
  createCompletionGuardStep,
  declaredThisRun,
  describeUnconfirmed,
  goalUnconfirmed,
  inspectCompletion,
  inspectVerification,
  isVerificationCommand,
  runObjective,
  DEFAULT_COMPLETION_NUDGES,
  DEFAULT_VERIFY_PATTERNS,
  type VerificationTools,
} from '../../../src/session/scheduler/steps/completion-guard.ts'
import type { Goal, SessionEvent } from '../../../src/session/event/schema.ts'

/**
 * 完成契约（spec/a2-plan-goal.md A2b）：①有活跃目标 → 必须显式表态；②改过代码 → 必须有
 * **成功通过**的可执行验证。两条都在文本出口前判定，提醒有界，超限**如实结束**（不谎报完成）。
 */

const TS = '2026-09-13T00:00:00.000Z'
const TOOLS: VerificationTools = { mutationTools: ['write_file', 'edit', 'multiedit'], bashTool: 'bash' }

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-completion-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 顺序 append 的事件助手（seq 自动续）。 */
function appenderFor(log: EventLog) {
  let seq = 0
  const push = async (event: Record<string, unknown>): Promise<void> => {
    seq += 1
    await log.append({ sessionId: 's1', seq, ts: TS, ...event } as SessionEvent)
  }
  return {
    sessionCreated: () => push({ type: 'session/created' }),
    user: (content: string) => push({ type: 'message/user', content }),
    goal: (status: Goal['status'], objective = '修 bug') => push({ type: 'goal/set', goalId: 'g1', objective, status }),
    planMode: (active: boolean) => push({ type: 'plan/mode', active }),
    toolCall: (toolCallId: string, toolName: string, input: unknown) =>
      push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId, toolName, input }] }),
    toolResult: (toolCallId: string, output: unknown) => push({ type: 'tool/result', toolCallId, output }),
    /** 一次成功/失败的文件改动 + 其结果。 */
    mutation: async (id: string, toolName: string, input: unknown, failed = false) => {
      await push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, input }] })
      await push({ type: 'tool/result', toolCallId: id, output: failed ? { error: 'boom' } : '已写入' })
    },
    /** 一次 bash 执行 + 其结果（failed=true 模拟非零退出 → dispatch 转 error）。 */
    bash: async (id: string, command: string, failed = false, background = false) => {
      await push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'bash', input: { command, ...(background ? { run_in_background: true } : {}) } }] })
      await push({ type: 'tool/result', toolCallId: id, output: failed ? { error: 'exit code: 1' } : '3 passed 0 failed' })
    },
  }
}

async function makeLog(): Promise<{ log: EventLog; a: ReturnType<typeof appenderFor> }> {
  const log = await EventLog.create(await tempFile())
  const a = appenderFor(log)
  await a.sessionCreated()
  return { log, a }
}

/** 纠正消息（[system 纠正] 前缀）条数与文本。 */
function corrections(log: EventLog): string[] {
  return log.snapshot().flatMap((e) => (e.type === 'message/user' && e.content.startsWith('[system 纠正]') ? [e.content] : []))
}

describe('goalUnconfirmed / activeGoal（目标契约判据）', () => {
  it('无目标 → 不构成未确认（问答/闲聊不设契约）', () => {
    expect(goalUnconfirmed(undefined, false)).toBe(false)
    expect(activeGoal(undefined)).toBeUndefined()
  })

  it('active → 未确认；completed/blocked 视为已显式表态', () => {
    const active: Goal = { goalId: 'g1', objective: '修 bug', status: 'active' }
    expect(goalUnconfirmed(active, false)).toBe(true)
    expect(activeGoal(active)).toBe(active)
    expect(goalUnconfirmed({ ...active, status: 'completed' }, false)).toBe(false)
    expect(goalUnconfirmed({ ...active, status: 'blocked' }, false)).toBe(false)
  })

  it('计划模式中不算未确认（计划中本就还没进入执行）', () => {
    expect(goalUnconfirmed({ goalId: 'g1', objective: '修 bug', status: 'active' }, true)).toBe(false)
  })
})

describe('isVerificationCommand（验证命令识别：词边界，不解析语义）', () => {
  it('常见验证命令命中', () => {
    for (const cmd of ['npm test', 'npx vitest run', 'node test.mjs', 'npm run check', 'tsc --noEmit', 'npm run build', 'pytest -q', 'cargo test', 'make verify']) {
      expect(isVerificationCommand(cmd), cmd).toBe(true)
    }
  })

  it('非验证命令不命中（含易混的 checkout / 字符串里的词）', () => {
    for (const cmd of ['git checkout main', 'git status', 'ls -la', 'echo "hello tests"', 'cat src/a.ts']) {
      expect(isVerificationCommand(cmd), cmd).toBe(false)
    }
  })

  it('模式可覆盖（项目自有验证命令）', () => {
    expect(isVerificationCommand('cargo xtask verify-all')).toBe(false)
    expect(isVerificationCommand('cargo xtask verify-all', [/xtask/])).toBe(true)
  })

  it('默认模式表非空（导出即可审计）', () => {
    expect(DEFAULT_VERIFY_PATTERNS.length).toBeGreaterThan(0)
  })
})

describe('inspectVerification（本轮证据核验）', () => {
  it('无改动 → 不要求验证', async () => {
    const { log, a } = await makeLog()
    await a.bash('c1', 'npm test')
    expect(inspectVerification(log.snapshot(), TOOLS)).toEqual({ mutated: false, blocked: false })
  })

  it('★ 改动后成功跑验证 → verifiedBy 记命令', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts', old_string: 'x', new_string: 'y' })
    await a.bash('c2', 'npx vitest run')
    expect(inspectVerification(log.snapshot(), TOOLS)).toMatchObject({ mutated: true, verifiedBy: 'npx vitest run' })
  })

  it('★ 失败的验证不算数（非零退出 → error result）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test', true)
    expect(inspectVerification(log.snapshot(), TOOLS)).toMatchObject({ mutated: true })
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('★ 改动发生在验证之后 → 旧验证失效（必须覆盖最新状态）', async () => {
    const { log, a } = await makeLog()
    await a.bash('c1', 'npm test')
    await a.mutation('c2', 'write_file', { path: '/p/src/a.ts', content: 'x' })
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('非验证命令（git status）不满足核验', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'git status')
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('后台 bash 不算验证（立即返回，没有结果）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test', false, true)
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('失败的改动不算数（error result）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' }, true)
    expect(inspectVerification(log.snapshot(), TOOLS).mutated).toBe(false)
  })

  it('纯文档改动 → 不要求可执行验证（缺口的对象是代码改动）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'write_file', { path: '/p/README.md', content: '# hi' })
    await a.mutation('c2', 'edit', { path: '/p/spec/a2.md' })
    expect(inspectVerification(log.snapshot(), TOOLS).mutated).toBe(false)
  })

  it('multiedit 按 edits[].path 逐条判定（任一非文档即需验证）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'multiedit', { edits: [{ path: '/p/README.md' }, { path: '/p/src/b.ts' }] })
    expect(inspectVerification(log.snapshot(), TOOLS).mutated).toBe(true)
  })

  it('本轮显式 blocked → 显式承认没干完（不再要求验证）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.goal('blocked')
    const v = inspectVerification(log.snapshot(), TOOLS)
    expect(v).toMatchObject({ mutated: true, blocked: true })
    expect(inspectCompletion({ events: log.snapshot(), goal: log.state.goal, planMode: false, verification: TOOLS }))
      .toEqual({ goalActive: false, verificationMissing: false, declarationMissing: false })
  })
})

describe('inspectCompletion（两条契约合成）', () => {
  it('未注入 verification → 只判目标契约（既有行为不变）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    expect(inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false }))
      .toEqual({ goalActive: false, verificationMissing: false, declarationMissing: false })
  })

  it('两条都不满足 → 同时报（改过文件 + 目标活跃）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    expect(inspectCompletion({ events: log.snapshot(), goal: log.state.goal, planMode: false, verification: TOOLS }))
      .toEqual({ goalActive: true, verificationMissing: true, declarationMissing: false })
  })
})

describe('completion-guard step', () => {
  it('无目标无改动 → end（no-goal），不产生纠正消息', async () => {
    const { log } = await makeLog()
    expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
    expect(corrections(log)).toHaveLength(0)
  })

  it('目标 completed/blocked → end（confirmed-*），不提醒', async () => {
    for (const status of ['completed', 'blocked'] as const) {
      const { log, a } = await makeLog()
      await a.goal(status)
      expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: `confirmed-${status}` })
      expect(corrections(log)).toHaveLength(0)
    }
  })

  it('计划模式 + 活跃目标（无改动）→ end，不提醒', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    await a.planMode(true)
    expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: 'confirmed-planning' })
    expect(corrections(log)).toHaveLength(0)
  })

  it('★ 活跃目标 → 回归 request + 纠正消息（点名目标与两种显式表态）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active', '实现 divide')
    const step = createCompletionGuardStep()
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'goal-incomplete-nudged-1' })
    const msg = corrections(log)[0]!
    expect(msg).toContain('实现 divide')
    expect(msg).toContain('status=completed')
    expect(msg).toContain('status=blocked')
  })

  it('★ 改过代码未验证（无目标）→ 回归 request + 纠正消息要求跑验证', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    const step = createCompletionGuardStep({ verification: TOOLS })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'verification-missing-nudged-1' })
    expect(corrections(log)[0]).toContain('验证')
  })

  it('★ 改过代码且验证通过 → 放行（无目标 → no-goal）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test')
    expect(await createCompletionGuardStep({ verification: TOOLS }).run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
  })

  it('两条都不满足 → 合并提醒（目标 + 验证）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    const step = createCompletionGuardStep({ verification: TOOLS })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'verification-missing-nudged-1' })
    const msg = corrections(log)[0]!
    expect(msg).toContain('status=completed')
    expect(msg).toContain('验证')
  })

  it('★ 提醒有上限：超限如实 end（不无限回环），且不再追加提醒', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    const step = createCompletionGuardStep({ verification: TOOLS })
    for (let i = 1; i <= DEFAULT_COMPLETION_NUDGES; i++) {
      expect(await step.run({}, log)).toMatchObject({ next: 'request', reason: `verification-missing-nudged-${i}` })
    }
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'verification-abandoned' })
    expect(corrections(log)).toHaveLength(DEFAULT_COMPLETION_NUDGES)
  })

  it('★ fromSeq：run 边界之前的改动不算到本轮（历史账不重算）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' }) // 上一轮
    const fromSeq = log.snapshot().length // 本轮开始
    await a.toolCall('c2', 'read_file', { path: '/p/src/a.ts' })
    expect(await createCompletionGuardStep({ verification: TOOLS, fromSeq }).run({}, log))
      .toEqual({ next: 'end', reason: 'no-goal' })
  })

  it('maxNudges=0 → 一次都不提醒（直接如实收尾）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    const step = createCompletionGuardStep({ maxNudges: 0 })
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'incomplete-abandoned' })
    expect(corrections(log)).toHaveLength(0)
  })

  it('next 可配（默认 request）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    expect(await createCompletionGuardStep({ next: 'custom' }).run({}, log)).toMatchObject({ next: 'custom' })
  })
})

describe('动作 → 必须显式声明完成（A2b-3：契约不可被「不创建目标」绕过）', () => {
  const ACTIONS = ['edit', 'write_file', 'multiedit', 'bash', 'spawn_teammate']

  it('actionsPerformed / declaredThisRun：按动作与终态事件判定，与模型是否 create goal 无关', async () => {
    const { log, a } = await makeLog()
    await a.toolCall('c1', 'edit', { path: '/p/src/a.ts' })
    expect(actionsPerformed(log.snapshot(), ACTIONS)).toBe(true)
    expect(declaredThisRun(log.snapshot())).toBe(false)
    await a.goal('completed')
    expect(declaredThisRun(log.snapshot())).toBe(true)
  })

  it('只读动作不算（read_file/grep 不触发声明要求）', async () => {
    const { log, a } = await makeLog()
    await a.toolCall('c1', 'read_file', { path: '/p/src/a.ts' })
    expect(actionsPerformed(log.snapshot(), ACTIONS)).toBe(false)
  })

  it('runObjective：取本轮第一条非纠正 user 消息（截断 200）', async () => {
    const { log, a } = await makeLog()
    await a.user('把 divide 实现好')
    await a.user('[system 纠正] 忽略我')
    expect(runObjective(log.snapshot())).toBe('把 divide 实现好')
    const { log: long, a: a2 } = await makeLog()
    await a2.user('x'.repeat(300))
    expect(runObjective(long.snapshot())).toHaveLength(201) // 200 + 省略号
  })

  it('★ 动过手但没声明完成（且无目标）→ harness 代建目标 + 提醒，而不是放行', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    const step = createCompletionGuardStep({ actionTools: ACTIONS })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'completion-undeclared-nudged-1' })
    // 目标由 harness 建立（客观来源是本轮 prompt，不是模型自觉）
    expect(log.state.goal?.status).toBe('active')
    expect(log.state.goal?.objective).toBe('跑一下构建')
    expect(log.state.goal?.goalId).toMatch(/^g-auto-/)
    expect(corrections(log)[0]).toContain('没有显式声明完成')
  })

  it('★ 本轮显式声明完成 → 放行（不再要求）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    await a.goal('completed')
    expect(await createCompletionGuardStep({ actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'confirmed-completed' })
  })

  it('★ 本轮声明受阻（blocked）也算表态 → 放行（显式承认没干完，不谎报）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    await a.goal('blocked')
    expect(await createCompletionGuardStep({ actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'confirmed-blocked' })
  })

  it('只读轮次不要求声明（问答/查看文件是正常回复）', async () => {
    const { log, a } = await makeLog()
    await a.user('看下 a.ts')
    await a.toolCall('c1', 'read_file', { path: '/p/src/a.ts' })
    expect(await createCompletionGuardStep({ actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'no-goal' })
  })

  it('计划模式中不要求（计划动作不是「完成任务」）', async () => {
    const { log, a } = await makeLog()
    await a.user('规划一下')
    await a.planMode(true)
    await a.toolCall('c1', 'bash', { command: 'git log' })
    expect(await createCompletionGuardStep({ actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'no-goal' })
  })

  it('已有活跃目标时不重复代建（沿用模型自己的目标与措辞）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.goal('active', '模型自设的目标')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    const step = createCompletionGuardStep({ actionTools: ACTIONS })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'goal-incomplete-nudged-1' })
    expect(log.state.goal?.objective).toBe('模型自设的目标')
    expect(log.snapshot().filter((e) => e.type === 'goal/set')).toHaveLength(1)
  })

  it('未注入 actionTools → 不判动作（既有装配行为不变）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
  })
})

describe('describeUnconfirmed（写进返回文本的说明）', () => {
  it('完成未被确认时点名原因与补救动作', () => {
    const goal: Goal = { goalId: 'g1', objective: '实现 divide', status: 'active' }
    const text = describeUnconfirmed({ goalActive: true, verificationMissing: true, declarationMissing: false }, goal)
    expect(text).toContain('实现 divide')
    expect(text).toContain('status=completed')
    expect(text).toContain('完成未被确认')
  })

  it('只有验证缺失时也如实说明', () => {
    const text = describeUnconfirmed({ goalActive: false, verificationMissing: true, declarationMissing: false }, undefined)
    expect(text).toContain('未检测到')
    expect(text).toContain('验证')
  })

  it('动过手却未声明（目标由 harness 代建）也如实说明', () => {
    const text = describeUnconfirmed({ goalActive: false, verificationMissing: false, declarationMissing: true }, undefined)
    expect(text).toContain('没有显式声明完成')
    expect(text).toContain('harness 已代为建立目标')
  })
})
