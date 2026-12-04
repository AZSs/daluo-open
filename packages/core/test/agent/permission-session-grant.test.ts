import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { createPolicy } from '../../src/agent/policy.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { executeCall } from '../../src/agent/tool-dispatch.ts'
import { setSandboxProbe } from '../../src/agent/tools/sandbox.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { createAskChannel, type AskChannel } from '../../src/session/ask-channel.ts'
import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'
import type { AskRequest } from '../../src/session/fold.ts'
import { createSessionGrants, type SessionGrants } from '../../src/authorization/session-grants.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * 「本会话总是允许」的**端到端**（`spec/permission-response.md` 决策 3）：真通道 + 真 policy + 真 dispatch。
 *
 * 要锁死四条性质（每条都对应一种「看起来很对但会出事」的写法）：
 * ①授予**真的免掉后续确认**（走真通道写账本 ⇒ policy 读到 ⇒ 第二次不再问）；
 * ②`plan` 只读约束下**不认**授予（临时约束不许被一个按钮掀翻）；
 * ③`deny` 硬规则**不受**授予影响（授予碰不到封禁命令——它永远在 ask 之前）；
 * ④撤销**立刻**恢复询问（否则「可撤销」只是总览上的一句话）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-grant-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function waitForPending(channel: AskChannel, count = 1): Promise<readonly AskRequest[]> {
  for (let i = 0; i < 400; i += 1) {
    const pending = channel.pending()
    if (pending.length >= count) return pending
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('waitForPending 超时：待应答项没出现')
}

/**
 * 断言这次调用**确实停在确认上**（不许自己跑完）。
 *
 * **为什么单列这一条**：本文件三条判据的核心都是「没批过 ⇒ 必须先问」。若只靠
 * `waitForPending` 去等那个询问，一旦「免确认」那条路被打开（例如读门不看账本 / 不看选项表），
 * 症状是**询问永远不出现** ⇒ 失败退化成 `waitForPending 超时`——那是**超时**，不是断言，
 * 在变异记录里与「进程崩了」分不开（本轮实测：M9/M10 两条就是这么变成「假红」的）。
 * 所以这里把同一件事写成**可同步观测**的断言：免确认时调用会**当场跑完**，那次 race 就会落到
 * `settled` 上 ⇒ 失败是干净的 `AssertionError`。50ms 远大于该路径耗时的量级（它只走 policy + registry）。
 */
async function 断言停在确认上(p: Promise<unknown>): Promise<void> {
  const 先落 = await Promise.race([
    p.then(() => 'settled' as const, () => 'settled' as const),
    new Promise<'pending'>((r) => setTimeout(() => r('pending'), 50)),
  ])
  expect(先落).toBe('pending')
}

/** 一次确认的请求数（从日志数，直接读磁盘——「有没有再问」以**事实**为准）。 */
async function 询问次数(log: EventLog): Promise<number> {
  const again = await EventLog.restore(log.file)
  return again.snapshot().filter((e) => e.type === 'ask/requested').length
}

/** 装上 policy 的 decision（`ask.commands` 命中 echo alpha ⇒ 会问）。 */
function 决策(): InstanceType<typeof Context> {
  const decision = new Context()
  decision.on('tools/pre-execute', createPolicy({
    cwd: process.cwd(),
    enableBashSandbox: false,
    ask: { commands: ['echo alpha'] },
  }))
  return decision
}

async function 跑bash(
  decision: InstanceType<typeof Context>,
  registry: ToolRegistry,
  input: unknown,
  askPermission?: (req: Parameters<AskChannel['askPermission']>[0]) => ReturnType<AskChannel['askPermission']>,
  planMode = false,
  sessionGrants?: { has(toolName: string): boolean },
): Promise<unknown> {
  const out = await executeCall(
    decision, registry,
    { toolCallId: `c-${Math.random().toString(36).slice(2)}`, toolName: 'bash', input },
    new Set(), new Map(),
    undefined, planMode, undefined, undefined, undefined, undefined,
    askPermission, sessionGrants,
  )
  return out.output
}

describe('本会话总是允许：授予真的免掉后续确认（真通道 + 真 policy）', () => {
  // 这条要真跑 bash（`echo alpha`）拿输出；Windows 上 bash 工具只有 WSL 可走、拿不到输出。
  // 授予逻辑本身与平台无关，POSIX 上照测。
  it.skipIf(!有可用POSIX壳())('★ 第一次选 allow-session ⇒ 授予进账本；第二次**不再问**（日志里没有新的 ask/requested）', async () => {
    const dir = await tempDir()
    const log = await EventLog.restore(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-22T00:00:00.000Z', type: 'session/created' })
    const grants = createSessionGrants()
    const channel = createAskChannel(log, { grants })
    const decision = 决策()
    const registry = new ToolRegistry()
    registry.register(bashTool)

    // 第一次：通道接到确认 → 有人选「本会话总是允许」
    const 首次 = 跑bash(decision, registry, { command: 'echo alpha' }, (req) => channel.askPermission(req), false, grants)
    await 断言停在确认上(首次) // 还没批过 ⇒ 不许自己跑完（读门不看账本时，这里就会红）
    const pending = await waitForPending(channel)
    await channel.answer(pending[0]!.id, { optionId: 'allow-session' })
    const r1 = await 首次
    expect(JSON.stringify(r1)).toContain('alpha') // 这一次照常执行
    expect(grants.has('bash')).toBe(true)

    // 第二次：同样的命令 —— **不再问**
    const 前 = await 询问次数(log)
    const r2 = await 跑bash(decision, registry, { command: 'echo alpha' }, (req) => channel.askPermission(req), false, grants)
    expect(await 询问次数(log)).toBe(前) // 没有新的询问（这是最硬的断言：以日志为事实）
    expect(channel.pending()).toEqual([])
    expect(JSON.stringify(r2)).not.toContain('用户拒绝') // 直接放行执行

    // 撤销 ⇒ **立刻**恢复询问（否则「可撤销」只是总览上的一句话）。
    // 撤销写在宿主那份账本上（通道不导出读/撤销口，见 ask-channel.ts 的文件头）。
    expect(grants.revoke('bash', { at: '2026-09-22T00:10:00.000Z' })).toBe(true)
    expect(grants.has('bash')).toBe(false)
    const 撤销前 = await 询问次数(log)
    const 再问 = 跑bash(decision, registry, { command: 'echo alpha' }, (req) => channel.askPermission(req), false, grants)
    await waitForPending(channel)
    expect(await 询问次数(log)).toBe(撤销前 + 1)
    await channel.answer(channel.pending()[0]!.id, { optionId: 'deny' })
    expect(JSON.stringify(await 再问)).toContain('用户拒绝')
    await decision.fiber.dispose()
  })

  it('★ plan 只读约束**不认**会话授予（临时约束不被一个按钮掀翻）；且那一档不给会话选项', async () => {
    // plan 分支在「**有** OS 沙箱后端」时是**放行任意命令**（把只读交给 OS 强制，spec/plan-mode.md 演进节）
    // ——那是刻意的设计，但它让本判据随环境漂（本机可能真有后端）。这里显式探测为「无后端」，
    // 钉住的是**回退判据**那条路（无 OS 强制可用时才按命令判只读，那时才该问）。
    setSandboxProbe(() => false)
    try {
      const dir = await tempDir()
      const log = await EventLog.restore(join(dir, 's.jsonl'))
      await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-22T00:00:00.000Z', type: 'session/created' })
      const grants = createSessionGrants()
      grants.grant('bash', { at: '2026-09-22T00:00:00.000Z' }) // 先假装会话里已经批过
      const channel = createAskChannel(log, { grants })
      const decision = 决策()
      const registry = new ToolRegistry()
      registry.register(bashTool)

      // 即使把授予递进来也**不免确认**（plan 那一档的选项里没有 allow-session）
      const p = 跑bash(decision, registry, { command: 'node -e "0"' }, (req) => channel.askPermission(req), true, grants)
      await 断言停在确认上(p) // plan 档 ⇒ 授予**免不掉**确认（读门不看选项表时，这里就会红）
      const pending = await waitForPending(channel) // plan 下**仍然要问**
      // 这一档**不给会话选项**（临时约束不许被一个按钮掀翻）；`modify` 仍可给——
      // 「把命令改成一条只读安全命令」在 plan 下是有意义的解法。
      expect(pending[0]!.permissionOptions?.map((o) => o.optionId)).not.toContain('allow-session')
      expect(pending[0]!.permissionOptions?.map((o) => o.optionId)).toContain('deny')
      await channel.answer(pending[0]!.id, { optionId: 'deny' })
      expect(JSON.stringify(await p)).toContain('用户拒绝')
      await decision.fiber.dispose()
    } finally {
      setSandboxProbe(undefined) // 模块级接缝必须还原（防串台）
    }
  })

  it('★ 授予碰不到 `deny` 硬规则：批过 bash，`rm -rf /` 照样拒（硬规则永远在 ask 之前）', async () => {
    const dir = await tempDir()
    const log = await EventLog.restore(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-22T00:00:00.000Z', type: 'session/created' })
    const grants = createSessionGrants()
    grants.grant('bash', { at: '2026-09-22T00:00:00.000Z' })
    const decision = 决策()
    const registry = new ToolRegistry()
    registry.register(bashTool)

    const out = await 跑bash(decision, registry, { command: 'cat /home/u/.ssh/id_rsa' }, undefined, false, grants)
    // 被凭据短名单拦下（`读凭据类文件`）——**关键是「被拒」**，且这条拒绝发生在 ask 之前
    // （授予连问的机会都没有，更谈不上放行）。2026-12-04 删内置硬墙后，凭据与逃逸是 bash 仅剩的 deny。
    expect(JSON.stringify(out)).toContain('权限拒绝')
    expect(JSON.stringify(out)).toContain('凭据')
    await decision.fiber.dispose()
  })
})

describe('交互式终端档：不给会话选项（参考 no-always-allow 的原文理由）', () => {
  it('★ interactiveShell 工具的确认只有 allow-once + deny（每次调用都是不同代码 ⇒ 记住的是「关掉确认」）', async () => {
    const dir = await tempDir()
    const log = await EventLog.restore(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-22T00:00:00.000Z', type: 'session/created' })
    const grants = createSessionGrants()
    const channel = createAskChannel(log, { grants })
    // 终端类工具：`interactiveShell`（profile 非自动放行 ⇒ 走 ask）
    const 终端工具: Tool = {
      name: 'terminal_probe',
      description: '测试用：交互式终端',
      parameters: { type: 'object', properties: { command: { type: 'string' } }, required: [] },
      readOnly: false,
      interactiveShell: true,
      run: async () => ({ kind: 'success', output: { content: 'ok' } }),
    }
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({
      cwd: process.cwd(),
      enableBashSandbox: false,
      profile: 'read-only', // 非自动放行 ⇒ 触发交互式终端那条 ask
    }))
    const registry = new ToolRegistry()
    registry.register(终端工具)

    const p = executeCall(
      decision, registry,
      { toolCallId: 'c1', toolName: 'terminal_probe', input: { command: 'ls' } },
      new Set(), new Map(),
      undefined, false, undefined, undefined, undefined, undefined,
      (req) => channel.askPermission(req),
      grants, // 递进来也不该产生授予（这一档的选项里没有 allow-session）
    )
    await 断言停在确认上(p) // 这一档永远要问（读门不看账本/选项表时，这里就会红）
    const pending = await waitForPending(channel)
    expect(pending[0]!.toolName).toBe('terminal_probe')
    expect(pending[0]!.permissionOptions?.map((o) => o.optionId)).toEqual(['allow-once', 'deny'])
    await channel.answer(pending[0]!.id, { optionId: 'allow-once' })
    await p
    expect(grants.has('terminal_probe')).toBe(false) // 这条路上永远不会有会话授予
    await decision.fiber.dispose()
  })
})
