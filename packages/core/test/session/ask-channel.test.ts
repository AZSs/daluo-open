import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession, type AskRequest } from '../../src/session/fold.ts'
import { createAskChannel, type AskChannel } from '../../src/session/ask-channel.ts'
import { createSessionGrants } from '../../src/authorization/session-grants.ts'
import { permissionOptionsFor } from '../../src/agent/permission-options.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 审批/提问通道（spec/ask-channel.md）：事件是真相（可审计 + UI 经 /events 可见），
 * 进程内等待者是唤醒机制；**超时即按拒绝收尾**（fail-safe 不破）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ask-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function seedLog(dir: string): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' })
  return log
}

/**
 * 等「待应答项出现」——`askUser` 内部要 `await log.append`（含 fsync），tick 数不确定，
 * 用固定 tick（setImmediate）猜时间必飘。**有界轮询**是确定性写法。
 */
async function waitForPending(channel: AskChannel, count = 1): Promise<readonly AskRequest[]> {
  for (let i = 0; i < 400; i += 1) {
    const pending = channel.pending()
    if (pending.length >= count) return pending
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('waitForPending 超时：待应答项没出现')
}

describe('askChannel：权限 ask（布尔）', () => {
  it('★ 应答放行 → true；应答拒绝 → false（都不阻塞）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)

    const yes = channel.askUser('要写 .env，放行吗？')
    const first = await waitForPending(channel)
    await channel.answer(first[0]!.id, { allow: true })
    await expect(yes).resolves.toBe(true)

    const no = channel.askUser('再问一次')
    const second = await waitForPending(channel)
    await channel.answer(second[0]!.id, { allow: false })
    await expect(no).resolves.toBe(false)

    // 真相在日志里：两条 requested + 两条 answered（reason=user），且不再待应答
    const again = await EventLog.restore(log.file)
    expect(again.snapshot().filter((e) => e.type === 'ask/requested')).toHaveLength(2)
    const answered = again.snapshot().filter((e) => e.type === 'ask/answered')
    expect(answered.map((e) => e.reason)).toEqual(['user', 'user'])
    expect(again.state.asks.pending).toEqual([])
    expect(again.state.asks.failures).toEqual([])
  })

  it('★ 超时 → 按**拒绝**收尾，并留下 reason=timeout 的记录（不无声挂起）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log, { timeoutMs: 30 })
    await expect(channel.askUser('没人答我')).resolves.toBe(false)
    const again = await EventLog.restore(log.file)
    const answered = again.snapshot().filter((e) => e.type === 'ask/answered')
    expect(answered).toHaveLength(1)
    expect(answered[0]).toMatchObject({ reason: 'timeout', allow: false })
    expect(again.state.asks.pending).toEqual([])
  })

  it('★ 未知 id 应答仍被拒——**有界重试不把错 id 变成接受**（走完窗口才放弃）', async () => {
    const channel = createAskChannel(await seedLog(await tempDir()))
    const started = Date.now()
    await expect(channel.answer('ask-unknown', { allow: true })).rejects.toThrow(/不在队列里/)
    // 2026-09-15：`settle` 对「本进程刚写入、尚未折叠」的窗口做了 20×10ms 的有界重试。
    // 这条断言钉住「重试是有的、且是有界的」——负载只会让它更长，不会更短。
    expect(Date.now() - started).toBeGreaterThanOrEqual(100)
  })

  it('★ 未知/已应答的 id 应答 → 抛（防同一条决定被重复沿用）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    await expect(channel.answer('ask-nope', { allow: true })).rejects.toThrow(/不在队列里/)
    const p = channel.askUser('问一次')
    const id = (await waitForPending(channel))[0]!.id
    await channel.answer(id, { allow: true })
    await p
    await expect(channel.answer(id, { allow: true })).rejects.toThrow(/不在队列里/)
  })
})

describe('askChannel：结构化提问', () => {
  it('★ 选项/多选原样落盘，答案（含 selected）原样回传', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const answer = channel.askQuestion({
      question: '选哪个方案？',
      options: [{ label: 'A', description: '快' }, { label: 'B' }],
      multiSelect: false,
    })
    const pending = (await waitForPending(channel))[0]!
    expect(pending).toMatchObject({ kind: 'question', question: '选哪个方案？', multiSelect: false })
    expect(pending.options).toEqual([{ label: 'A', description: '快' }, { label: 'B' }])
    await channel.answer(pending.id, { answer: 'A', selected: ['A'] })
    await expect(answer).resolves.toEqual({ answer: 'A', selected: ['A'] })
  })

  it('提问超时 → 空答案（调用方看到的是「没答」，不是挂起）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log, { timeoutMs: 20 })
    await expect(channel.askQuestion({ question: '?' })).resolves.toEqual({ answer: '' })
  })
})

describe('askChannel：结构化权限确认（选项 / 会话授予 / 改后批准）', () => {
  /** 一次完整的结构化确认：发问 → 等 pending → 应答。 */
  async function 确认(
    channel: AskChannel,
    req: Parameters<AskChannel['askPermission']>[0],
    decision: Parameters<AskChannel['answer']>[1],
  ): Promise<Awaited<ReturnType<AskChannel['askPermission']>>> {
    const p = channel.askPermission(req)
    const pending = (await waitForPending(channel))[0]!
    await channel.answer(pending.id, decision)
    return await p
  }

  const 请求 = {
    question: 'bash 要跑这条命令，放行吗？',
    toolName: 'bash',
    input: { command: 'echo alpha' },
    options: permissionOptionsFor({ 可会话记忆: true, 允许改写: true }),
    allowModify: true,
  }

  it('★ 选项与工具名落进 ask/requested（呈现方不必猜按钮、也标得出「批准什么」）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const p = channel.askPermission(请求)
    const pending = (await waitForPending(channel))[0]!
    expect(pending.permissionOptions?.map((o) => o.optionId))
      .toEqual(['allow-once', 'allow-session', 'modify', 'deny'])
    expect(pending.toolName).toBe('bash')
    expect(pending.allowModify).toBe(true)
    await channel.answer(pending.id, { optionId: 'deny' })
    await p
  })

  it('★ 选 allow-session ⇒ 返回会话语义 **且**授予真的落进**宿主那份账本**（可枚举/可撤销）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    // **账本归宿主**：通道只当写方（读口在宿主那一侧，见 ask-channel.ts 的文件头）。
    // 所以判据也钉在宿主那个实例上——「通道说自己记了」不构成证据。
    const 账 = createSessionGrants()
    const channel = createAskChannel(log, { grants: 账 })
    expect(账.list()).toEqual([])
    const 答 = await 确认(channel, 请求, { optionId: 'allow-session' })
    expect(答).toEqual({ kind: 'allow-session' })
    expect(账.list().map((r) => r.key)).toEqual(['tool:bash'])
    expect(账.list()[0]).toMatchObject({ allowed: true, scope: 'session' })
    expect(账.has('bash')).toBe(true) // 宿主读门的形状（`RunInput.sessionGrants` 就是问这个）
    expect(账.revoke('bash', { at: 't' })).toBe(true)
    expect(账.has('bash')).toBe(false) // 撤了 ⇒ 下一次判定又会问
    // 撤销是 `null`（显式清除）而不是 `deny`：条目还在（审计），但不再放行
    expect(账.list()[0]).toMatchObject({ allowed: false, basis: 'default' })
    expect(账.revoke('bash', { at: 't' })).toBe(false) // 幂等：已撤销，不留痕
  })

  it('★ askUser（布尔旧路，没给选项）里选会话选项 ⇒ **无效应答**（legacy 不许撒谎）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const 账 = createSessionGrants()
    const channel = createAskChannel(log, { grants: 账 })
    const p = channel.askUser('要写 .env，放行吗？')
    const pending = (await waitForPending(channel))[0]!
    await expect(channel.answer(pending.id, { optionId: 'allow-session', allow: true })).rejects.toThrow(/认不出的选项/)
    // 无效应答**不消耗**这次询问：条目仍在、也没写 answered
    expect(channel.pending().map((a) => a.id)).toEqual([pending.id])
    await channel.answer(pending.id, { allow: true })
    await expect(p).resolves.toBe(true)
    expect(账.list()).toEqual([]) // 旧路不产生任何授予（它压根没落 permissionOptions）
  })

  it('★ 带选项表的确认若只回布尔（旧客户端）⇒ 只放这一次，**不写授权**', async () => {
    // 这一条与上一条是**两个不同的口**：上一条是「这次确认压根没有选项表」（askUser 那条路），
    // 这条是「有选项表，但客户端没回 optionId、只回了个布尔」。后者的诱惑更大——
    // 解析层手里明明有 allow-session 这个选项，顺手把它当答案就是**替用户做了会话语义的决定**
    // （他只是点了「允许」）。判据钉住：布尔 ⇒ `allow`（一次），**不是** allow-session、也不落账本。
    const dir = await tempDir()
    const log = await seedLog(dir)
    const 账 = createSessionGrants()
    const channel = createAskChannel(log, { grants: 账 })
    const 答 = await 确认(channel, 请求, { allow: true })
    expect(答).toEqual({ kind: 'allow' })
    expect(账.list()).toEqual([])
  })

  it('★ 改后批准：应答带回改写输入，`ask/answered` 上留得住（审计「批了什么」）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const 答 = await 确认(channel, 请求, { optionId: 'modify', modifiedInput: { command: 'echo beta' } })
    expect(答).toEqual({ kind: 'modify', input: { command: 'echo beta' } })
    const again = await EventLog.restore(log.file)
    const answered = again.snapshot().find((e) => e.type === 'ask/answered')
    expect(answered).toMatchObject({ optionId: 'modify', modifiedInput: { command: 'echo beta' } })
    expect(again.state.asks.failures).toEqual([])
  })

  it('★ 未知 optionId ⇒ 抛且**不写 ask/answered**（答错一次不消耗这次询问）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const p = channel.askPermission(请求)
    const pending = (await waitForPending(channel))[0]!
    await expect(channel.answer(pending.id, { optionId: 'allow-sessionn' })).rejects.toThrow(/认不出的选项/)
    const again = await EventLog.restore(log.file)
    expect(again.snapshot().filter((e) => e.type === 'ask/answered')).toHaveLength(0)
    await channel.answer(pending.id, { optionId: 'allow-once' })
    await expect(p).resolves.toEqual({ kind: 'allow' })
  })

  it('结构化确认也会超时 ⇒ 按拒收尾（fail-safe 不破）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const 账 = createSessionGrants()
    const channel = createAskChannel(log, { timeoutMs: 20, grants: 账 })
    await expect(channel.askPermission(请求)).resolves.toEqual({ kind: 'deny' })
    expect(账.list()).toEqual([]) // 没人答 ⇒ 更不该有授予
  })
})

describe('fold：ask 违规拒应用（防绕过通道的写入）', () => {
  const ev = (seq: number, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq, ts: 't', ...extra }) as SessionEvent

  it('★ 未知 id 的 answered / 重复 requested / 空问题 → 各自拒应用并记 failures', () => {
    const s = foldSession([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'ask/answered', id: 'ghost', allow: true }),
      ev(3, { type: 'ask/requested', id: 'a', kind: 'permission', question: '放行吗' }),
      ev(4, { type: 'ask/requested', id: 'a', kind: 'permission', question: '重复' }),
      ev(5, { type: 'ask/requested', id: 'b', kind: 'permission', question: '   ' }),
    ])
    expect(s.asks.pending.map((a) => a.id)).toEqual(['a'])
    expect(s.asks.failures).toHaveLength(3)
  })

  it('answer 后不再 pending（一条决定只用一次）', () => {
    const s = foldSession([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'ask/requested', id: 'a', kind: 'question', question: '?' }),
      ev(3, { type: 'ask/answered', id: 'a', answer: '答', reason: 'user' }),
    ])
    expect(s.asks.pending).toEqual([])
    expect(s.asks.failures).toEqual([])
  })
})

/**
 * ask 等待绑定 **run 生命周期**（2026-10-31，上游复盘 codex `a4b4082b5f` 的形态）。
 *
 * 改前只有两个出口：有人答 / 5 分钟到点。程序化中止后卡片挂满 5 分钟、run 拿不到收口结果。
 * 这里钉四件事：①已 aborted ⇒ 不写 `ask/requested`（询问没发生，不落幽灵）且立即拒绝；
 * ②等待中 abort ⇒ 立即拒绝 + 真相里 `reason:'abandoned'`（复用 stale 收尾器同一语义）；
 * ③abort 后有人再应答 ⇒ **不写第二条事件**（一条决定只用一次）；④监听器收口时摘除（abort 两次不炸）。
 */
describe('★ askChannel：中止（AbortSignal）即收口 —— 不靠 5 分钟超时兜底', () => {
  const 请求 = (signal?: AbortSignal) => ({
    question: '要写 .env，放行吗？',
    toolName: 'write_file',
    input: { path: '.env', content: 'X=1' },
    options: permissionOptionsFor({ 可会话记忆: false, 允许改写: false }),
    ...(signal !== undefined ? { signal } : {}),
  })

  it('★ 已 aborted ⇒ 立即 deny，且**不写** ask/requested（询问没发生）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const ac = new AbortController()
    ac.abort()

    const 答 = await channel.askPermission(请求(ac.signal))

    expect(答.kind).toBe('deny')
    const again = await EventLog.restore(log.file)
    expect(again.snapshot().filter((e) => e.type === 'ask/requested'), '不落幽灵').toHaveLength(0)
  })

  it('★ 等待中 abort ⇒ 立即 deny（远早于 5 分钟）+ 真相里 reason=abandoned + 只写一条', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const ac = new AbortController()

    const 等 = channel.askPermission(请求(ac.signal))
    const pending = await waitForPending(channel)
    const 起 = Date.now()
    ac.abort()
    const 答 = await 等
    expect(答.kind, 'fail-safe：中止 = 拒绝').toBe('deny')
    expect(Date.now() - 起, '不许等满 5 分钟').toBeLessThan(1_000)

    const again = await EventLog.restore(log.file)
    const answered = again.snapshot().filter((e) => e.type === 'ask/answered')
    expect(answered).toHaveLength(1)
    expect((answered[0] as { reason?: string }).reason).toBe('abandoned')
    expect((answered[0] as { id?: string }).id).toBe(pending[0]!.id)
    expect(again.state.asks.pending).toEqual([])
    expect(again.state.asks.failures, '合法的收口不是日志违规').toEqual([])
  })

  it('abort 收口后再「应答」那条 id ⇒ 抛（一条决定只用一次，不写第二条事件）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const ac = new AbortController()
    const 等 = channel.askPermission(请求(ac.signal))
    const pending = await waitForPending(channel)
    ac.abort()
    await 等

    await expect(channel.answer(pending[0]!.id, { allow: true })).rejects.toThrow(/已应答|未知/)
    const again = await EventLog.restore(log.file)
    expect(again.snapshot().filter((e) => e.type === 'ask/answered')).toHaveLength(1)
  })

  it('同一 signal abort 两次不炸（监听器在收口时摘除）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const ac = new AbortController()
    const 等 = channel.askPermission(请求(ac.signal))
    await waitForPending(channel)
    ac.abort()
    await 等
    expect(() => ac.abort()).not.toThrow()
    expect(channel.pending()).toEqual([])
  })
})


/**
 * issue #60：`askQuestion` 没接 run signal —— 提问挂起时中断 run，权限路径会以 deny 收尾，
 * 提问路径却继续等默认 5 分钟，run 收不了尾。判据：channel 级 signal 覆盖提问（与权限同源）。
 */
describe('askChannel：提问接 run signal（issue #60）', () => {
  it('★ 提问挂起时 abort ⇒ 一个 tick 内收尾，不留 pending，日志记 abandoned', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const ctl = new AbortController()
    const channel = createAskChannel(log, { signal: ctl.signal, timeoutMs: 60_000 })

    const 问 = channel.askQuestion({ question: '挂起我' })
    await waitForPending(channel)
    ctl.abort()
    await expect(问).resolves.toMatchObject({ answer: '' })

    const again = await EventLog.restore(log.file)
    expect(again.state.asks.pending, '不许留残项').toEqual([])
    const answered = again.snapshot().filter((e) => e.type === 'ask/answered')
    expect(answered.map((e) => e.reason)).toEqual(['abandoned'])
  })

  it('★ channel 级 signal 也兜住没带 request.signal 的权限询问（同一条 run 中止）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const ctl = new AbortController()
    const channel = createAskChannel(log, { signal: ctl.signal, timeoutMs: 60_000 })
    const 问 = channel.askUser('要不要写？')
    await waitForPending(channel)
    ctl.abort()
    await expect(问).resolves.toBe(false)
    expect((await EventLog.restore(log.file)).state.asks.pending).toEqual([])
  })
})
