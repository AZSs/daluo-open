import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { createPolicy } from '../../src/agent/policy.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { executeCall } from '../../src/agent/tool-dispatch.ts'
import { setSandboxChains, setSandboxProbe } from '../../src/agent/tools/sandbox.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { createAskChannel, type AskChannel } from '../../src/session/ask-channel.ts'
import type { ToolPreExecution } from '../../src/hooks/decision-points.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'

/**
 * `riskLevel` 四档上 wire（`spec/permission-response.md` 演进 S-03）：
 * **请求方声明**（policy 的 `问()` 收口）→ wire（`ask/requested` 事件）→ 两个真消费方
 * （投影砍会话档 / UI 分层——UI 那半的判据在 `packages/server/test/ui.test.ts`）。
 *
 * 判据钉在**真被消费的数据**上：`PreExecuteOutcome`（dispatch 的真输入）、真 `EventLog`
 * 里的 `ask/requested`、真通道 `pending()` 的请求——**不手写事件进运行路径、不绕过 dispatch**。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-risk-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  setSandboxProbe(undefined)
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/**
 * 平台链覆盖：真实 `SANDBOX_CHAINS.win32` 是**空链**（Windows 无 OS 沙箱后端），链为空时
 * `selectSandboxBackend` 根本不问探针 ⇒ `setSandboxProbe(() => true)` 在 Windows 上驱不动
 * 「有后端」分支。本文件测的是**策略语义**（同一触发只差「有没有后端」一个布尔），
 * 故给每个平台一条假链；生产链不受影响（此 seam 仅供测试，见 `sandbox.ts` 的 `setSandboxChains`）。
 */
beforeEach(() => {
  setSandboxChains({ win32: ['bwrap'], linux: ['bwrap'], darwin: ['seatbelt'] })
})
afterEach(() => {
  setSandboxChains(undefined)
})

const cwd = resolve('/home/user/work')

/** 与 policy.test.ts 同一张 meta 表（policy 读 meta 判分支，不读 toolName）。 */
function metaOf(toolName: string): ToolMetadata | undefined {
  const map: Record<string, ToolMetadata> = {
    read_file: { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } },
    write_file: { readOnly: false, pathScoped: true, fileAccess: { op: 'write' } },
    bash: { readOnly: false, shell: true },
    terminal: { readOnly: false, interactiveShell: true },
    web_fetch: { readOnly: true, external: true },
  }
  return map[toolName]
}

function call(partial: Partial<ToolPreExecution> & { toolName: string }): ToolPreExecution {
  return { toolCallId: 'c1', input: {}, ...partial, meta: partial.meta ?? metaOf(partial.toolName) }
}

/** 取 ask 的档（不是 ask 就当场红——判据要分清「没问」与「档错」）。 */
function riskOf(outcome: ReturnType<ReturnType<typeof createPolicy>>): string {
  if (outcome.kind !== 'ask') throw new Error(`预期 ask，实际 ${outcome.kind}`)
  return outcome.riskLevel ?? '(缺)'
}

describe('riskLevel 声明表（spec 演进节的表 = 这里的机械对账）', () => {
  it('★ 逃逸歧义（目录目标无法静态判定）→ high', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    const out = policy(call({ toolName: 'bash', input: { command: 'cd $DIR && ls' } }))
    expect(riskOf(out)).toBe('high')
  })

  it.each([
    ['规则 action=ask', { toolName: 'bash', input: { command: 'npm test' } }, { bashRules: [{ program: 'npm', action: 'ask' as const }] }],
    ['ask 子串命中', { toolName: 'bash', input: { command: 'deploy now' } }, { ask: { commands: ['deploy'] } }],
    ['profile 非自动放行', { toolName: 'bash', input: { command: 'npm test' } }, { profile: 'read-only' as const }],
    ['external 工具出网', { toolName: 'web_fetch', input: { url: 'https://x' } }, { profile: 'read-only' as const }],
    ['路径 ask 命中', { toolName: 'write_file', input: { path: resolve(cwd, '.env'), content: 'A=1' } }, { ask: { paths: ['.env'] } }],
    ['文件写 profile 非自动', { toolName: 'write_file', input: { path: resolve(cwd, 'a.txt'), content: 'x' } }, { profile: 'read-only' as const }],
  ])('%s → medium', (_名, exec, 额外配置) => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], ...额外配置 })
    expect(riskOf(policy(call(exec)))).toBe('medium')
  })

  it('★ 交互式终端会话（无法逐条命令判）→ high', () => {
    const policy = createPolicy({ cwd, forbiddenCommands: [], profile: 'read-only' })
    expect(riskOf(policy(call({ toolName: 'terminal', input: {} })))).toBe('high')
  })

  it('plan 支：非只读命令 → medium；逃逸歧义 → high；终端 → high（无后端平台）', () => {
    setSandboxProbe(() => false) // plan 支的 bash 要先走过「有后端放任意命令」那格
    const policy = createPolicy({ cwd, forbiddenCommands: [] })
    expect(riskOf(policy(call({ toolName: 'bash', input: { command: 'npm test' }, mode: 'plan' })))).toBe('medium')
    expect(riskOf(policy(call({ toolName: 'bash', input: { command: 'cd $DIR && ls' }, mode: 'plan' })))).toBe('high')
    expect(riskOf(policy(call({ toolName: 'terminal', input: {}, mode: 'plan' })))).toBe('high')
  })
})

describe('裸跑升一档（受沙箱保护的确认 + 请求了沙箱却无后端 ⇒ 批的是无约束执行）', () => {
  const 配置 = { cwd, forbiddenCommands: [] as string[], enableBashSandbox: true, bashRules: [{ program: 'npm', action: 'ask' as const }] }

  it('★ 规则 ask：有后端 medium / 无后端 high（同一触发只差后端）', () => {
    setSandboxProbe(() => true)
    expect(riskOf(createPolicy(配置)(call({ toolName: 'bash', input: { command: 'npm test' } })))).toBe('medium')
    setSandboxProbe(() => false)
    expect(riskOf(createPolicy(配置)(call({ toolName: 'bash', input: { command: 'npm test' } })))).toBe('high')
  })

  it('★ 逃逸歧义：有后端 high / 无后端 ⇒ critical（critical 目前唯一的生产者）', () => {
    setSandboxProbe(() => true)
    expect(riskOf(createPolicy(配置)(call({ toolName: 'bash', input: { command: 'cd $DIR && ls' } })))).toBe('high')
    setSandboxProbe(() => false)
    expect(riskOf(createPolicy(配置)(call({ toolName: 'bash', input: { command: 'cd $DIR && ls' } })))).toBe('critical')
  })

  it('没请求沙箱（enableBashSandbox 缺省）⇒ 无后端也不升档（没有「裸跑」可谈）', () => {
    setSandboxProbe(() => false)
    const policy = createPolicy({ cwd, forbiddenCommands: [], bashRules: [{ program: 'npm', action: 'ask' }] })
    expect(riskOf(policy(call({ toolName: 'bash', input: { command: 'npm test' } })))).toBe('medium')
  })

  it('不受沙箱保护的确认（文件写）⇒ 即使请求了沙箱且无后端也不升档', () => {
    setSandboxProbe(() => false)
    const policy = createPolicy({ cwd, forbiddenCommands: [], enableBashSandbox: true, profile: 'read-only' })
    const out = policy(call({ toolName: 'write_file', input: { path: resolve(cwd, 'a.txt'), content: 'x' } }))
    expect(riskOf(out)).toBe('medium')
  })
})

describe('上 wire（真 dispatch + 真通道 + 真日志，不手写事件进运行路径）', () => {
  async function 装通道跑bash(opts: {
    dir: string
    input: unknown
    enableBashSandbox?: boolean
  }): Promise<{ log: EventLog; channel: AskChannel; 应答: Promise<unknown> }> {
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({
      cwd: opts.dir,
      forbiddenCommands: [],
      ...(opts.enableBashSandbox === undefined ? {} : { enableBashSandbox: opts.enableBashSandbox }),
      ask: { commands: ['echo alpha'] },
    }))
    const registry = new ToolRegistry()
    registry.register(bashTool)
    const log = await EventLog.restore(join(opts.dir, 's.jsonl'))
    await log.append({ sessionId: 's', seq: 1, ts: new Date().toISOString(), type: 'session/created' })
    const channel = createAskChannel(log, { timeoutMs: 60_000 })
    const 应答 = executeCall(
      decision, registry,
      { toolCallId: 'c-risk', toolName: 'bash', input: opts.input },
      new Set(), new Map(),
      undefined, false, undefined, undefined, undefined, undefined,
      (req) => channel.askPermission(req), undefined,
    )
    return { log, channel, 应答 }
  }

  /** 等它真停在确认上（有界轮询，与 ask-channel.test.ts 同款确定性写法）。 */
  async function 等待中(channel: AskChannel) {
    for (let i = 0; i < 400; i += 1) {
      const pending = channel.pending()
      if (pending.length >= 1) return pending[0]!
      await new Promise((r) => setTimeout(r, 5))
    }
    throw new Error('等待超时：确认没出现')
  }

  it('★ ask 子串命中 ⇒ pending 与 ask/requested 事件都带 riskLevel: medium', async () => {
    const dir = await tempDir()
    const { log, channel, 应答 } = await 装通道跑bash({ dir, input: { command: 'echo alpha' } })
    const 待 = await 等待中(channel)
    expect(待.riskLevel).toBe('medium')
    // 读**磁盘上那份真相**（不是内存 fold）：事件本身就带档
    const again = await EventLog.restore(log.file)
    const 事件 = again.snapshot().find((e) => e.type === 'ask/requested')
    expect(事件?.type === 'ask/requested' ? 事件.riskLevel : undefined).toBe('medium')
    await channel.answer(待.id, { allow: false })
    await 应答.catch(() => {})
  })

  it('★ critical（逃逸歧义 + 请求沙箱却无后端）⇒ 事件带 critical 且选项表里**没有** allow-session（投影砍档落到真事件上）', async () => {
    setSandboxProbe(() => false)
    const dir = await tempDir()
    const { log, channel, 应答 } = await 装通道跑bash({
      dir, input: { command: 'cd $DIR && ls' }, enableBashSandbox: true,
    })
    const 待 = await 等待中(channel)
    expect(待.riskLevel).toBe('critical')
    expect((待.permissionOptions ?? []).some((o) => o.optionId === 'allow-session')).toBe(false)
    const again = await EventLog.restore(log.file)
    const 事件 = again.snapshot().find((e) => e.type === 'ask/requested')
    expect(事件?.type === 'ask/requested' ? 事件.riskLevel : undefined).toBe('critical')
    await channel.answer(待.id, { allow: false })
    await 应答.catch(() => {})
  })

  it('对照：同一条命令有后端时是 high 且会话档**在**（正例——砍档只砍 critical，不一律砍光）', async () => {
    setSandboxProbe(() => true)
    const dir = await tempDir()
    const { log, channel, 应答 } = await 装通道跑bash({
      dir, input: { command: 'cd $DIR && ls' }, enableBashSandbox: true,
    })
    const 待 = await 等待中(channel)
    expect(待.riskLevel).toBe('high')
    expect((待.permissionOptions ?? []).some((o) => o.optionId === 'allow-session')).toBe(true)
    await channel.answer(待.id, { allow: false })
    await 应答.catch(() => {})
  })
})

describe('兼容（纯新增字段，旧形状照旧）', () => {
  it('无 riskLevel 的旧 ask/requested 事件经真 EventLog 重放照旧读出', async () => {
    const dir = await tempDir()
    const file = join(dir, 'old.jsonl')
    // 手写的是**磁盘上的旧档案**（读侧兼容），不是运行路径里的事件
    await writeFile(file, [
      JSON.stringify({ sessionId: 's', seq: 1, ts: '2026-09-20T00:00:00.000Z', type: 'session/created' }),
      JSON.stringify({ sessionId: 's', seq: 2, ts: '2026-09-20T00:00:01.000Z', type: 'ask/requested', id: 'a1', kind: 'permission', question: '放行吗', expiresAt: '2026-09-20T00:05:00.000Z' }),
      '',
    ].join('\n'))
    const log = await EventLog.restore(file)
    const 事件 = log.snapshot().find((e) => e.type === 'ask/requested')
    expect(事件?.type === 'ask/requested' ? 事件.riskLevel : 'should-not-happen').toBeUndefined()
    expect(log.state.asks.pending).toHaveLength(1)
  })

  it('闭集外的档在落盘前就被拒（写侧校验）', async () => {
    const dir = await tempDir()
    const log = await EventLog.restore(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's', seq: 1, ts: new Date().toISOString(), type: 'session/created' })
    await expect(
      log.append({ sessionId: 's', seq: 2, ts: new Date().toISOString(), type: 'ask/requested', id: 'a', kind: 'permission', question: 'q', riskLevel: 'severe' as 'low', expiresAt: new Date().toISOString() }),
    ).rejects.toThrow()
  })
})
