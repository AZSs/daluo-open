import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import {
  EXTERNAL_HOOK_EVENTS,
  EXTERNAL_HOOKS_SERVICE,
  hookIdOf,
  runPreToolUseHooks,
  type ExternalHookConfig,
} from '../../src/hooks/external.ts'
import { beginSessionHooks, endSessionHooks, hookReceiptsFor, preCompactHooksForDecision, stopHooks } from '../../src/hooks/session-hooks.ts'
import { HookExecSchema } from '../../src/session/event/schema.ts'

/**
 * **外部 hook：会话起止事件 + 幂等回执**（`P1-j`，spec/external-hooks.md 演进）。
 *
 * 判据：①`hookId` 确定性（同一副作用同一 id、不同命令/调用独立）；②Pre/Post hook 跑过之后
 * 回执（intent→done+digest）落事件日志，**同一调用重跑不再产生外部副作用**，`restore` 之后仍认得出；
 * ③只有 intent 没有 done（上次崩在中间）⇒ **不重跑**（open 放过 / closed 拦下）；
 * ④`SessionStart` 每会话一次、恢复后不重放；`SessionEnd` 按 run seed 幂等；
 * ⑤契约：`hook/exec` 可 parse，事件闭集与 `EXTERNAL_HOOK_EVENTS` 同集。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-hook-'))
  dirs.push(dir)
  return dir
}

/** 计数文件 + 一个「有副作用」的 hook 命令：每跑一次 append 一行。 */
function 计数Hook(事件: ExternalHookConfig['事件'], 文件: string, 附加: Partial<ExternalHookConfig> = {}): ExternalHookConfig {
  return { 事件, 命令: `echo run >> "${文件}"; printf '{}'`, 超时ms: 3_000, 失败策略: 'open', ...附加 }
}

async function 行数(file: string): Promise<number> {
  const 文本 = await readFile(file, 'utf8').catch(() => '')
  return 文本.split('\n').filter((l) => l.trim() !== '').length
}

describe('hookIdOf：同一副作用同一 id', () => {
  it('★ 命令/工具调用/会话任一不同 ⇒ id 不同；同一输入恒等（64 位 hex）', () => {
    const a = hookIdOf({ 事件: 'PreToolUse', 命令: 'lint', sessionId: 's1', toolCallId: 'c1', toolName: 'bash' })
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(hookIdOf({ 事件: 'PreToolUse', 命令: 'lint', sessionId: 's1', toolCallId: 'c1', toolName: 'bash' })).toBe(a)
    expect(hookIdOf({ 事件: 'PreToolUse', 命令: 'lint2', sessionId: 's1', toolCallId: 'c1', toolName: 'bash' })).not.toBe(a)
    expect(hookIdOf({ 事件: 'PreToolUse', 命令: 'lint', sessionId: 's1', toolCallId: 'c2', toolName: 'bash' })).not.toBe(a)
    expect(hookIdOf({ 事件: 'PreToolUse', 命令: 'lint', sessionId: 's2', toolCallId: 'c1', toolName: 'bash' })).not.toBe(a)
  })
})

describe('PreToolUse 幂等回执（同一次调用重检/恢复只发生一次外部副作用）', () => {
  it('★ 第一次跑：副作用 1 次 + intent/done 回执（done 带 digest）；同一调用再跑 ⇒ 副作用仍 1 次', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'count.txt')
    const log = await EventLog.create(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' } as never)
    const configs: ExternalHookConfig[] = [计数Hook('PreToolUse', 文件)]
    const exec = { cwd: dir, sessionId: 's1', toolCallId: 'c1', toolName: 'bash', input: { command: 'npm test' } }

    const r1 = await runPreToolUseHooks(configs, { ...exec, receipts: hookReceiptsFor(log, undefined) })
    expect(r1?.kind).toBe('allow')
    expect(await 行数(文件), '第一次真的跑了').toBe(1)

    const 回执 = log.snapshot().filter((e) => e.type === 'hook/exec')
    expect(回执.map((e) => e.type === 'hook/exec' && e.phase)).toEqual(['intent', 'done'])
    const done = 回执.find((e) => e.type === 'hook/exec' && e.phase === 'done')
    expect(done?.type === 'hook/exec' ? done.digest : undefined, '回执带 digest').toMatch(/^[0-9a-f]{64}$/)

    // 同一调用再 dispatch（改后批准重检 / 恢复重跑）⇒ 回执认出「已发生」，不再产生副作用
    await runPreToolUseHooks(configs, { ...exec, receipts: hookReceiptsFor(log, undefined) })
    expect(await 行数(文件), '★ 外部副作用只发生一次').toBe(1)
  })

  it('★ restore 之后仍认得出（回执在事件日志里，不是进程内记忆）', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'count.txt')
    const file = join(dir, 's.jsonl')
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' } as never)
    const configs: ExternalHookConfig[] = [计数Hook('PreToolUse', 文件)]
    const exec = { cwd: dir, sessionId: 's1', toolCallId: 'c1', toolName: 'bash', input: { command: 'npm test' } }
    await runPreToolUseHooks(configs, { ...exec, receipts: hookReceiptsFor(log, undefined) })
    expect(await 行数(文件)).toBe(1)

    const restored = await EventLog.restore(file)
    await runPreToolUseHooks(configs, { ...exec, receipts: hookReceiptsFor(restored, undefined) })
    expect(await 行数(文件), '恢复后重跑同样不重复').toBe(1)
  })

  it('★ 只有 intent 没有 done（上次崩在中间）⇒ 不重跑：open 放过、closed 拦下', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'count.txt')
    const log = await EventLog.create(join(dir, 's.jsonl'))
    const 命令 = `echo run >> "${文件}"`
    const id = hookIdOf({ 事件: 'PreToolUse', 命令, sessionId: 's1', toolCallId: 'c1', toolName: 'bash' })
    await log.append({
      sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created',
    } as never)
    await log.append({
      sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'hook/exec',
      hookId: id, hookEvent: 'PreToolUse', phase: 'intent',
    } as never)
    const exec = { cwd: dir, sessionId: 's1', toolCallId: 'c1', toolName: 'bash', input: { command: 'npm test' } }
    const open = await runPreToolUseHooks([{ 事件: 'PreToolUse', 命令, 失败策略: 'open' }], { ...exec, receipts: hookReceiptsFor(log, undefined) })
    expect(open?.kind, 'open：放过去但不重跑').toBe('allow')
    expect(await 行数(文件), '结果未知 ⇒ 不重跑（宁可少做一次）').toBe(0)

    const closed = await runPreToolUseHooks([{ 事件: 'PreToolUse', 命令, 失败策略: 'closed' }], { ...exec, receipts: hookReceiptsFor(log, undefined) })
    expect(closed?.kind, 'closed：拦下并说明').toBe('deny')
    expect(closed?.kind === 'deny' ? closed.reason : '').toContain('结果未知')
  })
})

describe('SessionStart / SessionEnd（会话起止事件）', () => {
  it('★ SessionStart 每会话只发生一次（第二次同 log/session 直接跳过）+ 契约可 parse', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'start.txt')
    const log = await EventLog.create(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' } as never)
    const configs: ExternalHookConfig[] = [计数Hook('SessionStart', 文件)]
    const ctx = { log, sessionId: 's1', cwd: dir, configs }
    await beginSessionHooks(ctx)
    await beginSessionHooks(ctx)
    expect(await 行数(文件), '同会话只一次').toBe(1)
    const 回执s = log.snapshot().filter((e) => e.type === 'hook/exec')
    expect(回执s.length).toBe(2) // intent + done
    expect(HookExecSchema.safeParse({ ...回执s[1], sessionId: 's1' }).success, 'hook/exec 可 parse').toBe(true)
    // 事件闭集与契约同集（schema 里逐字写的枚举不能漂）
    const 枚举 = HookExecSchema.shape.hookEvent.options
    expect([...枚举].sort()).toEqual([...EXTERNAL_HOOK_EVENTS].sort())
  })

  it('★ Stop 按 run seed 幂等（每次 run 一次）；与 SessionEnd 是不同事件、互不串号', async () => {
    const dir = await tempDir()
    const stop文件 = join(dir, 'stop.txt')
    const end文件 = join(dir, 'end2.txt')
    const log = await EventLog.create(join(dir, 's-stop.jsonl'))
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' } as never)
    const configs: ExternalHookConfig[] = [计数Hook('Stop', stop文件), 计数Hook('SessionEnd', end文件)]
    const ctx = { log, sessionId: 's1', cwd: dir, configs }
    await stopHooks({ ...ctx, seed: 'run:1' })
    await stopHooks({ ...ctx, seed: 'run:1' })
    expect(await 行数(stop文件), '同一 run 的 Stop 只一次').toBe(1)
    await stopHooks({ ...ctx, seed: 'run:2' })
    expect(await 行数(stop文件), '下一次 run 再一次').toBe(2)
    expect(await 行数(end文件), 'Stop 不触发 SessionEnd').toBe(0)
  })

  it('★ SessionEnd 按 run seed 幂等：同 seed 一次、不同 seed 各一次', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'end.txt')
    const log = await EventLog.create(join(dir, 's.jsonl'))
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' } as never)
    const configs: ExternalHookConfig[] = [计数Hook('SessionEnd', 文件)]
    const ctx = { log, sessionId: 's1', cwd: dir, configs }
    await endSessionHooks({ ...ctx, seed: 'run:1' })
    await endSessionHooks({ ...ctx, seed: 'run:1' })
    expect(await 行数(文件), '同一次 run 只一次').toBe(1)
    await endSessionHooks({ ...ctx, seed: 'run:2' })
    expect(await 行数(文件), '下一次 run 各一次').toBe(2)
  })
})

describe('runner 接线：SessionStart / Stop / SessionEnd 真发生一次，恢复不重放 SessionStart', () => {
  it('★ 同 log 连跑两轮 ⇒ SessionStart 1 次（恢复不重放）、SessionEnd 每 run 各一次；回执落日志', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'events.txt')
    const logFile = join(dir, 's.jsonl')
    const configs: ExternalHookConfig[] = [
      计数Hook('SessionStart', 文件, { 命令: `echo S >> "${文件}"; printf '{}'` }),
      计数Hook('Stop', 文件, { 命令: `echo T >> "${文件}"; printf '{}'` }),
      计数Hook('SessionEnd', 文件, { 命令: `echo E >> "${文件}"; printf '{}'` }),
    ]
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const 跑 = async (): Promise<void> => {
      const decision = new Context()
      decision.provide(EXTERNAL_HOOKS_SERVICE, configs)
      try {
        await new AgentRunner().run({ prompt: '问一句', sessionId: 's1', logFile, llm, decision, tools: [] })
      } finally {
        await decision.fiber.dispose()
      }
    }
    await 跑()
    expect((await readFile(文件, 'utf8')).split('\n').filter(Boolean), '第一轮：S + T + E').toEqual(['S', 'T', 'E'])
    await 跑() // 同 log（续跑）：会话已经开始过 ⇒ SessionStart 不该再来一次
    expect((await readFile(文件, 'utf8')).split('\n').filter(Boolean), '第二轮：T + E（SessionStart 不重放）').toEqual(['S', 'T', 'E', 'T', 'E'])
    const 回执s = (await EventLog.restore(logFile)).snapshot().filter((e) => e.type === 'hook/exec')
    expect(回执s.filter((e) => e.type === 'hook/exec' && e.hookEvent === 'SessionStart' && e.phase === 'done')).toHaveLength(1)
    expect(回执s.filter((e) => e.type === 'hook/exec' && e.hookEvent === 'SessionEnd' && e.phase === 'done')).toHaveLength(2)
    expect(回执s.filter((e) => e.type === 'hook/exec' && e.hookEvent === 'Stop' && e.phase === 'done')).toHaveLength(2)
  }, 60_000)
})


// ── P1-70 续：SubagentStop + PreCompact（2026-11-20） ─────────────────────────────────────
describe('SubagentStop（子代理 run 收尾）', () => {
  it('★ 只触发 SubagentStop，不触发 Stop；同 seed 幂等', async () => {
    const dir = await tempDir()
    const 子文件 = join(dir, 'sub.txt')
    const 主文件 = join(dir, 'main.txt')
    const log = await EventLog.create(join(dir, 's-sub.jsonl'))
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' } as never)
    const configs: ExternalHookConfig[] = [计数Hook('Stop', 主文件), 计数Hook('SubagentStop', 子文件)]
    const ctx = { log, sessionId: 'sub-1', cwd: dir, configs }
    await stopHooks({ ...ctx, seed: 'run:9' }, 'SubagentStop')
    await stopHooks({ ...ctx, seed: 'run:9' }, 'SubagentStop')
    expect(await 行数(子文件), '同 run 只一次').toBe(1)
    expect(await 行数(主文件), '不误触主 run 的 Stop').toBe(0)
  })
})

describe('PreCompact（每次压缩前）', () => {
  it('★ 每次压缩都通知（不做幂等去重），不同 attempt 各一次；没配就零副作用', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'precompact.txt')
    const log = await EventLog.create(join(dir, 's-pc.jsonl'))
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' } as never)
    const configs: ExternalHookConfig[] = [计数Hook('PreCompact', 文件, { 命令: `echo P >> "${文件}"; printf '{}'` })]
    const decision = new Context()
    decision.provide(EXTERNAL_HOOKS_SERVICE, configs)
    try {
      await preCompactHooksForDecision({ decision, log, sessionId: 's1', cwd: dir, info: { attempt: 1, keepMessages: 8 } })
      await preCompactHooksForDecision({ decision, log, sessionId: 's1', cwd: dir, info: { attempt: 2, keepMessages: 4, force: true } })
      expect(await 行数(文件), '两次压缩通知两次').toBe(2)
    } finally {
      await decision.fiber.dispose()
    }
    // 没配置：一次都不跑（同一个 decision 已被 dispose，用空 config 验另一条分支）
    const 空 = new Context()
    try {
      await preCompactHooksForDecision({ decision: 空, log, sessionId: 's1', cwd: dir, info: { attempt: 3, keepMessages: 8 } })
      expect(await 行数(文件)).toBe(2)
    } finally {
      await 空.fiber.dispose()
    }
  })
})
