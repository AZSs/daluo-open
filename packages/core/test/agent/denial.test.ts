import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MAX_CONSECUTIVE_DENIALS,
  DEFAULT_MAX_TOTAL_DENIALS,
  POLICY_DENY_PREFIX,
  countDenials,
  denialLoopActive,
  isDeniedToolResult,
} from '../../src/agent/denial.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 拒绝熔断的**计数层**（spec/policy.md「拒绝熔断」，对齐 claudecode `denialTracking: maxConsecutive=3/maxTotal=20`）。
 *
 * 要锁死的性质：
 * ① 连续计数是**尾部**语义——中途成功过一次就不算「还在撞墙」（否则早先的拒绝会永久毒化判定）；
 * ② 识别靠**结构**（前缀常量，与 dispatch 渲染同源），不是靠文案里出现「拒绝」二字；
 * ③ 阈值与参照一致（连续 3 / 累计 20），且两处越限都算回环。
 */

const toolResult = (output: unknown): SessionEvent => ({
  sessionId: 's', seq: 1, ts: '2026-09-13T00:00:00.000Z', type: 'tool/result',
  toolCallId: 'c1', output: output as never,
})

const denied = (reason = '路径在允许的工作目录之外'): SessionEvent => toolResult({ error: `${POLICY_DENY_PREFIX}${reason}` })
const ok = (): SessionEvent => toolResult({ content: 'done' })
const failedButNotDenied = (): SessionEvent => toolResult({ error: 'bash 执行失败：exit 1' })

describe('isDeniedToolResult（结构判据）', () => {
  it('对象形态的 deny 结果 → true；普通失败/成功 → false', () => {
    expect(isDeniedToolResult({ error: `${POLICY_DENY_PREFIX}x` })).toBe(true)
    expect(isDeniedToolResult({ error: 'bash 执行失败：exit 1' })).toBe(false)
    expect(isDeniedToolResult({ content: 'ok' })).toBe(false)
    expect(isDeniedToolResult('权限拒绝：x')).toBe(true)
    expect(isDeniedToolResult(undefined)).toBe(false)
  })

  it('★ 不靠「含拒绝二字」猜：文案里提「拒绝」但不是策略拒绝 → false', () => {
    expect(isDeniedToolResult({ error: '测试断言失败：期望 200，实际拒绝访问' })).toBe(false)
  })
})

describe('countDenials（尾部连续 + 累计）', () => {
  it('全是被拒 → 连续与累计相等', () => {
    const c = countDenials([denied('a'), denied('b'), denied('c')])
    expect(c.consecutive).toBe(3)
    expect(c.total).toBe(3)
    expect(c.lastReason).toBe('c')
  })

  it('★ 中间成功过一次 → 连续归零，但累计保留（尾部语义）', () => {
    const c = countDenials([denied('a'), denied('b'), ok(), denied('c')])
    expect(c.consecutive).toBe(1)
    expect(c.total).toBe(3)
  })

  it('非拒绝的失败也算「不再是连续被拒」（它是另一种结果）', () => {
    const c = countDenials([denied('a'), failedButNotDenied()])
    expect(c.consecutive).toBe(0)
    expect(c.total).toBe(1)
  })

  it('无拒绝 → 全零且无 lastReason', () => {
    const c = countDenials([ok(), ok()])
    expect(c).toEqual({ consecutive: 0, total: 0 })
  })
})

describe('denialLoopActive（阈值）', () => {
  it('阈值与参照一致：连续 3 / 累计 20', () => {
    expect(DEFAULT_MAX_CONSECUTIVE_DENIALS).toBe(3)
    expect(DEFAULT_MAX_TOTAL_DENIALS).toBe(20)
  })

  it('连续越限 → 回环；累计越限（尽管连续不高）→ 也回环', () => {
    expect(denialLoopActive({ consecutive: 2, total: 2 })).toBe(false)
    expect(denialLoopActive({ consecutive: 3, total: 3 })).toBe(true)
    // 每次都被别的结果打断 → 连续始终 1，但累计到 20 也该止损
    expect(denialLoopActive({ consecutive: 1, total: 20 })).toBe(true)
  })

  it('阈值可收紧（测试/装配方）', () => {
    expect(denialLoopActive({ consecutive: 1, total: 1 }, { maxConsecutive: 1 })).toBe(true)
  })
})

/**
 * **前缀耦合**（防「一处改字、另一处失联」）：dispatch 渲染 deny 结果时用的必须是
 * 本模块的 `POLICY_DENY_PREFIX`——这是**行为级**断言（真跑 executeCall + 真 deny 策略），
 * 不是读源码猜。
 */
describe('前缀耦合：dispatch 渲染 ↔ 计数识别同源', () => {
  it('★ 策略 deny 经 executeCall 落到结果时，用的是 POLICY_DENY_PREFIX', async () => {
    const { Context } = await import('@daluo/cordis')
    const { createPolicy } = await import('../../src/agent/policy.ts')
    const { ToolRegistry } = await import('../../src/agent/tool-registry.ts')
    const { bashTool } = await import('../../src/agent/tools/bash.ts')
    const { executeCall } = await import('../../src/agent/tool-dispatch.ts')

    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: process.cwd(), forbiddenCommands: ['rm -rf'] }))
    const registry = new ToolRegistry()
    registry.register(bashTool)

    const { output } = await executeCall(
      decision, registry,
      { toolCallId: 'c1', toolName: 'bash', input: { command: 'rm -rf /' } },
      new Set(), new Map(),
    )
    expect(isDeniedToolResult(output), `实际结果：${JSON.stringify(output)}`).toBe(true)
  })

  it('★ 另两条拒绝路径也必须被识别：无交互通道（fail-safe）与用户拒绝', async () => {
    const { Context } = await import('@daluo/cordis')
    const { createPolicy } = await import('../../src/agent/policy.ts')
    const { ToolRegistry } = await import('../../src/agent/tool-registry.ts')
    const { bashTool } = await import('../../src/agent/tools/bash.ts')
    const { executeCall } = await import('../../src/agent/tool-dispatch.ts')

    // 用 ask 规则造「需要确认」：命中 ask → 无通道 → fail-safe 拒；或 askUser 拒绝
    const mkPolicy = (): InstanceType<typeof Context> => {
      const decision = new Context()
      decision.on('tools/pre-execute', createPolicy({ cwd: process.cwd(), ask: { commands: ['git push'] } }))
      return decision
    }
    const registry = new ToolRegistry()
    registry.register(bashTool)
    const call = { toolCallId: 'c1', toolName: 'bash', input: { command: 'git push origin master' } }

    const noChannel = await executeCall(mkPolicy(), registry, call, new Set(), new Map())
    expect(isDeniedToolResult(noChannel.output), `无通道实际：${JSON.stringify(noChannel.output)}`).toBe(true)

    const deniedByUser = await executeCall(mkPolicy(), registry, call, new Set(), new Map(), async () => false)
    expect(isDeniedToolResult(deniedByUser.output), `用户拒绝实际：${JSON.stringify(deniedByUser.output)}`).toBe(true)
  })
})

describe('[L-01] 无通道拒绝的产出与识别', () => {
  it('[L-01] 标记串经预览后仍被认出（产出方写的就是识别方认的）', async () => {
    const { 无通道拒绝标记, 是无通道拒绝 } = await import('../../src/agent/denial.ts')
    const { 结果展示预览 } = await import('../../src/agent/tool-result-budget.ts')
    const 产出 = `权限拒绝：${无通道拒绝标记}（npm install？）`
    expect(是无通道拒绝(产出)).toBe(true)
    expect(是无通道拒绝({ output: 产出 })).toBe(true)
    // 关键一跳：服务端数的是 tool 事件的 `preview`，不是原始 output
    expect(是无通道拒绝(结果展示预览({ ok: false, output: 产出 }, 'bash'))).toBe(true)
    expect(是无通道拒绝('普通失败：ECONNREFUSED')).toBe(false)
  })
})
