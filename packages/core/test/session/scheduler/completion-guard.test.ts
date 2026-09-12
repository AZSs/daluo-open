import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import {
  activeGoal,
  createCompletionGuardStep,
  describeUnconfirmed,
  goalUnconfirmed,
  inspectCompletion,
  inspectVerification,
  isVerificationCommand,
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
      .toEqual({ goalActive: false, verificationMissing: false })
  })
})

describe('inspectCompletion（两条契约合成）', () => {
  it('未注入 verification → 只判目标契约（既有行为不变）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    expect(inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false }))
      .toEqual({ goalActive: false, verificationMissing: false })
  })

  it('两条都不满足 → 同时报（改过文件 + 目标活跃）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    expect(inspectCompletion({ events: log.snapshot(), goal: log.state.goal, planMode: false, verification: TOOLS }))
      .toEqual({ goalActive: true, verificationMissing: true })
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

  it('两条都不满足 → 合并提醒（incomplete-unverified）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    const step = createCompletionGuardStep({ verification: TOOLS })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'incomplete-unverified-nudged-1' })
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
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'goal-incomplete-abandoned' })
    expect(corrections(log)).toHaveLength(0)
  })

  it('next 可配（默认 request）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    expect(await createCompletionGuardStep({ next: 'custom' }).run({}, log)).toMatchObject({ next: 'custom' })
  })
})

describe('describeUnconfirmed（写进返回文本的说明）', () => {
  it('完成未被确认时点名原因与补救动作', () => {
    const goal: Goal = { goalId: 'g1', objective: '实现 divide', status: 'active' }
    const text = describeUnconfirmed({ goalActive: true, verificationMissing: true }, goal)
    expect(text).toContain('实现 divide')
    expect(text).toContain('status=completed')
    expect(text).toContain('完成未被确认')
  })

  it('只有验证缺失时也如实说明', () => {
    const text = describeUnconfirmed({ goalActive: false, verificationMissing: true }, undefined)
    expect(text).toContain('未检测到')
    expect(text).toContain('验证')
  })
})
