import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { computePolicyFacts, POLICY_FACTS_SERVICE, policyContextText, type PolicyFacts } from '../../src/agent/policy-facts.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **权限档 / 沙箱事实进上下文**（2026-11-25，对齐 codex 的 `sandbox_mode/*.md` + `approval_policy/*.md`）。
 *
 * 为什么：模型此前只能靠「被拒了」倒推自己跑在哪个档、bash 有没有被沙箱包住——于是要么写出越界命令
 * 再撞墙重试，要么把本来会放行的动作拆成一堆小步绕路。上游把这件事写进每轮可见的说明。
 *
 * 本仓的取舍：**走动态 `[context:policy]` 块，不进静态 system**——档位会会话内变（`/danger`、Web 的
 * 权限档芯片落 `policy/profile` 事件），写进静态前缀等于每次切档炸一次缓存。
 */
const 事实 = (o: Partial<PolicyFacts> = {}): PolicyFacts => ({
  profile: 'danger-full', sandboxRequested: true, sandboxBackend: 'seatbelt', sandboxEnforcement: 'partial', ...o,
})

describe('policyContextText（纯函数）', () => {
  it('★ danger-full + 有沙箱：说清「规则放行即自动」与「沙箱在包着 bash」', () => {
    const t = policyContextText(事实(), true)
    expect(t).toContain('权限档：danger-full')
    expect(t).toContain('seatbelt')
    expect(t).toContain('bash 在沙箱内跑')
    expect(t).toContain('规则放行即自动执行')
  })

  it('★ 无后端 / 关了沙箱：如实说「无 OS 隔离」（不假装有保护）', () => {
    expect(policyContextText(事实({ sandboxBackend: 'none', sandboxEnforcement: 'none' }), true)).toContain('**无 OS 隔离**')
    expect(policyContextText(事实({ sandboxRequested: false }), true)).toContain('**无 OS 隔离**')
  })

  it('★ 三档的「会不会问你」各写各的', () => {
    expect(policyContextText(事实({ profile: 'workspace' }), true)).toContain('只在 OS 沙箱可用时自动')
    expect(policyContextText(事实({ profile: 'read-only' }), true)).toContain('其余副作用动作都会问你')
  })

  it('★ bypassPermissions / acceptEdits 的放宽如实写（并说明硬墙仍在）', () => {
    const bypass = policyContextText(事实({ autoApproveAsks: true }), true)
    expect(bypass).toContain('不会弹确认')
    expect(bypass).toContain('硬墙仍在')
    expect(policyContextText(事实({ autoApproveEdits: true }), true)).toContain('不再逐次确认')
  })

  it('★ 有没有确认通道要分开说（没有 ⇒ fail-safe 直接拒，别指望放行）', () => {
    expect(policyContextText(事实(), true)).toContain('确认通道：有')
    expect(policyContextText(事实(), false)).toContain('确认通道：**没有**')
  })

  it('★ bypass 下不说「没有通道会拒」——那两件在同一轮里互相矛盾', () => {
    const t = policyContextText(事实({ autoApproveAsks: true }), false)
    expect(t).toContain('确认通道：不适用')
    expect(t).not.toContain('会按 fail-safe 直接拒')
  })
})

describe('computePolicyFacts（从装配配置算，用 getProfile 闭包而非快照）', () => {
  it('★ 会话内切档：读的是闭包当下值', () => {
    let p: 'workspace' | 'danger-full' = 'workspace'
    const f = computePolicyFacts({ getProfile: () => p, autoApproveAsks: true })
    expect(f.profile).toBe('workspace')
    p = 'danger-full'
    expect(f.profile, '同一个 facts 对象不需要重建：每次调 compute 都现读').toBe('workspace')
    expect(computePolicyFacts({ getProfile: () => p }).profile).toBe('danger-full')
    expect(f.autoApproveAsks).toBe(true)
  })
})

describe('接线：真 runner 的 `[context:policy]` 块', () => {
  const dirs: string[] = []
  async function tempDir(): Promise<string> {
    const d = await mkdtemp(join(tmpdir(), 'daluo-policy-facts-'))
    dirs.push(d)
    return d
  }
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  it('★ 装配层 provide 了事实 ⇒ 会话日志里有 [context:policy]，且**静态 system 里没有**', async () => {
    const dir = await tempDir()
    const decision = new Context()
    decision.provide(POLICY_FACTS_SERVICE, () => 事实({ profile: 'workspace' }))
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({ prompt: '看看', sessionId: 'p1', logFile, llm, decision, env: { cwd: dir } })
    const log = await EventLog.restore(logFile)
    const 注入 = log.snapshot().filter((e) => e.type === 'context/injected').map((e) => (e.type === 'context/injected' ? e.content : '')).join('\n')
    expect(注入, '动态块里说清了档位').toContain('[context:policy]')
    expect(注入).toContain('权限档：workspace')
    const 系统 = log.snapshot().filter((e) => e.type === 'prompt/system').map((e) => (e.type === 'prompt/system' ? e.content : '')).join('\n')
    expect(系统, '静态 system 不许带档位（切档会炸前缀缓存）').not.toContain('权限档：')
    await decision.fiber.dispose()
  })

  it('★ 没有 provide ⇒ 一个字节都不加（零回归）', async () => {
    const dir = await tempDir()
    const decision = new Context()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({ prompt: '看看', sessionId: 'p2', logFile, llm, decision, env: { cwd: dir } })
    const log = await EventLog.restore(logFile)
    const 注入 = log.snapshot().filter((e) => e.type === 'context/injected').map((e) => (e.type === 'context/injected' ? e.content : '')).join('\n')
    expect(注入).not.toContain('[context:policy]')
    await decision.fiber.dispose()
  })
})

/**
 * **`dontAsk` 必须被单独说清**（2026-11-25，第三轮独立审查抓到；定案见 `spec/policy.md` 演进节）：
 * 这一档**不改档位**，所以 `profile` 可能是 `workspace` / `read-only` / `danger-full` 中的任何一个。
 * 如果文案只按档位走，模型会读到「副作用命令会问你」——而真相是**不会有人来问，直接拒**。
 * 那会让它反复撞同一堵墙（正是本块存在的理由）。
 */
describe('[context:policy] 的 dontAsk 档', () => {
  it.each(['workspace', 'read-only', 'danger-full'] as const)('★ 档位=%s 时都说「不弹、直接拒」', (档) => {
    const t = policyContextText(事实({ profile: 档, autoDenyAsks: true }), true)
    expect(t, '要明说不弹').toContain('不会弹、直接拒')
    expect(t, '要说明没人会来批').toContain('不会有人来批')
    expect(t, '不许再说「会问你」').not.toContain('否则会问你')
    expect(t, '确认通道是不适用（不是「没有」）').toContain('确认通道：**不适用**')
  })

  it('★ computePolicyFacts 透传：装配层给了 autoDenyAsks 就得带出来', () => {
    expect(computePolicyFacts({ profile: 'workspace', autoDenyAsks: true }).autoDenyAsks).toBe(true)
    expect(computePolicyFacts({ profile: 'workspace' }).autoDenyAsks).toBeUndefined()
  })

  it('★ 两开关同给：文案取**保守**那侧（与 policy 的 deny 优先一致，别给相反指引）', () => {
    const t = policyContextText(事实({ profile: 'workspace', autoDenyAsks: true, autoApproveAsks: true }), true)
    expect(t, 'policy 取拒 ⇒ 文案必须说「直接拒」').toContain('不会弹、直接拒')
    expect(t, '不许同时说「直接放行」').not.toContain('直接放行')
  })

  it('★ 阴性对照：同一档不给 autoDenyAsks ⇒ 仍按 workspace 的「会问你」说', () => {
    expect(policyContextText(事实({ profile: 'workspace' }), true)).toContain('否则会问你')
  })
})
