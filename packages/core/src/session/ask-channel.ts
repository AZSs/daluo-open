/**
 * 审批 / 提问通道（spec/ask-channel.md 决策 2）：**事件是真相**（可审计、UI 经 `/events` 就能看见），
 * **进程内等待者是唤醒机制**（`EventLog` 单写者 ⇒ 应答必须由持有同一实例的进程写入）。
 *
 * 与 `session/inbox.ts` 同一分工：校验在落盘前（按 fold 态判），fold 层的拒应用 + `asks.failures`
 * 防的是绕过本模块的写入。
 *
 * **fail-safe 不破**（`spec/c1-permission-ask.md` 判据 3）：不装通道 ⇒ 既有行为照旧（ask 命中即 deny，
 * 且不写事件）；装了通道但没人应答 ⇒ **超时即按拒绝收尾**并留下 `reason:'timeout'` 的记录。
 */
import { randomBytes } from 'node:crypto'

import { LifecycleUserError, nextSeq, requireSessionId } from './lifecycle.ts'
import type { EventLog } from './event-log.ts'
import type { AskRequest } from './fold.ts'
import type { UserAnswer, UserQuestion } from '../agent/tools/ask-user-question.ts'

/** 等应答的默认上限（spec 决策 2）：到点即按拒绝收尾（宁拒不放行）。 */
export const DEFAULT_ASK_TIMEOUT_MS = 5 * 60_000

/** 应答内容：permission 看 `allow`，question 看 `answer`/`selected`。 */
export interface AskDecision {
  allow?: boolean
  answer?: string
  selected?: string[]
}

export interface AskChannel {
  /** 权限布尔（`RunInput.askUser` 的形状）。超时/拒绝 → false。 */
  askUser(question: string): Promise<boolean>
  /** 结构化提问（`RunInput.askQuestion` 的形状）。 */
  askQuestion(question: UserQuestion): Promise<UserAnswer>
  /** **宿主调**（HTTP 端点 / TUI / 测试）：应答一条待应答项并唤醒等待者。未知/已应答 → 抛。 */
  answer(id: string, decision: AskDecision): Promise<void>
  /** 当前待应答项（只读，直接读 fold 态）。 */
  pending(): readonly AskRequest[]
}

export function createAskChannel(log: EventLog, opts: { timeoutMs?: number } = {}): AskChannel {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_ASK_TIMEOUT_MS
  const waiters = new Map<string, (decision: AskDecision) => void>()
  /**
   * 已应答的 id → 决定。**为什么需要它**：`request()` 的顺序是
   * `await log.append(ask/requested)` → 注册等待者，两步之间有一个窗口——
   * 应答若落在这个窗口里（`settle` 已经把 `ask/answered` 写进日志、却没有等待者可唤醒），
   * 等待者注册后就会一直等到超时，于是**日志说「用户批准了」、运行却按拒绝走**。
   * 记下来，`request()` 注册等待者前先查一次即可（查完删掉，不留增长）。
   */
  const settled = new Map<string, AskDecision>()

  const base = (): { sessionId: string; seq: number; ts: string } => ({
    sessionId: requireSessionId(log, 'askChannel'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
  })

  /** 落一条应答（真相）+ 唤醒等待者（若有）。**未知/已应答的 id 直接抛**——防同一条决定被重复沿用。 */
  async function settle(id: string, decision: AskDecision, reason: 'user' | 'timeout'): Promise<void> {
    // **已知窗口（2026-09-15 定位）**：`EventLog.append` 是**先落盘、后折叠**，而 `/events`（以及任何
    // 读磁盘的观察者）在落盘那一刻就能看到 `ask/requested` ⇒ **比内存 fold 见到它更早**。
    // UI 看到帧后「立刻」应答就会落进这个窗口。这里的**有界重试**让折叠跑完；
    // 超出窗口仍不在 pending ⇒ 照旧按未知/已应答拒（**不把错 id 变成接受**）。
    for (let i = 0; i < 20; i += 1) {
      if (log.state.asks.pending.some((ask) => ask.id === id)) break
      if (settled.has(id)) throw new LifecycleUserError(`askChannel.answer: 待应答项 ${id} 已应答过（一条决定只用一次）`)
      if (i === 19) throw new LifecycleUserError(`askChannel.answer: 待应答项 ${id} 不在队列里（未知 / 已应答）`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await log.append({ ...base(), type: 'ask/answered', id, reason, ...decision })
    const wake = waiters.get(id)
    waiters.delete(id)
    if (wake === undefined) settled.set(id, decision) // 等待者还没注册：留给 request() 取
    else wake(decision)
  }

  async function request(
    kind: 'permission' | 'question',
    question: UserQuestion,
  ): Promise<AskDecision> {
    const id = `ask-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    const expiresAt = new Date(Date.now() + timeoutMs).toISOString()
    await log.append({
      ...base(),
      type: 'ask/requested',
      id,
      kind,
      question: question.question,
      ...(question.options !== undefined ? { options: question.options } : {}),
      ...(question.multiSelect !== undefined ? { multiSelect: question.multiSelect } : {}),
      expiresAt,
    })
    // 应答可能已在本函数 append 之后、注册等待者之前到达（见 settled 的注释）——先查一次
    const early = settled.get(id)
    if (early !== undefined) {
      settled.delete(id)
      return early
    }
    return await new Promise<AskDecision>((resolve) => {
      const timer = setTimeout(() => {
        // 超时即按拒绝收尾（fail-safe）：**留下记录**，别让「没人答」变成无声的挂起
        waiters.delete(id)
        void settle(id, { allow: false, answer: '' }, 'timeout').then(
          () => { settled.delete(id); resolve({ allow: false, answer: '' }) },
          () => { settled.delete(id); resolve({ allow: false, answer: '' }) },
        )
      }, timeoutMs)
      waiters.set(id, (decision) => {
        clearTimeout(timer)
        resolve(decision)
      })
    })
  }

  return {
    async askUser(question: string): Promise<boolean> {
      const decision = await request('permission', { question })
      return decision.allow === true
    },
    async askQuestion(question: UserQuestion): Promise<UserAnswer> {
      const decision = await request('question', question)
      return { answer: decision.answer ?? '', ...(decision.selected !== undefined ? { selected: decision.selected } : {}) }
    },
    answer: (id, decision) => settle(id, decision, 'user'),
    pending: () => log.state.asks.pending,
  }
}
