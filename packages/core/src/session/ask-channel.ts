/**
 * 审批 / 提问通道（spec/ask-channel.md 决策 2）：**事件是真相**（可审计、UI 经 `/events` 就能看见），
 * **进程内等待者是唤醒机制**（`EventLog` 单写者 ⇒ 应答必须由持有同一实例的进程写入）。
 *
 * 与 `session/inbox.ts` 同一分工：校验在落盘前（按 fold 态判），fold 层的拒应用 + `asks.failures`
 * 防的是绕过本模块的写入。
 *
 * **fail-safe 不破**（`spec/c1-permission-ask.md` 判据 3）：不装通道 ⇒ 既有行为照旧（ask 命中即 deny，
 * 且不写事件）；装了通道但没人应答 ⇒ **超时即按拒绝收尾**并留下 `reason:'timeout'` 的记录。
 *
 * **2026-09-22（`spec/permission-response.md`）**：权限档从「一个布尔」升级为**结构化请求/应答**——
 * 请求带 `options`（选项由请求方给出，见 `agent/permission-options.ts`），应答可带
 * `optionId` 与「改后批准」的 `modifiedInput`。`askUser`（布尔）保留为**薄适配**，
 * 且那条路上**永远不做会话授予**（对齐参考的 legacy 投影纪律：旧端认不出会话语义，
 * 给它一个名不副实的按钮比不给更糟）。会话授予的账本由 S-01 的 `authorization` 提供，不新造状态。
 *
 * **账本归宿主，本模块只当写方**（2026-09-22）：授予写进 `opts.grants`（宿主注入的那一份），
 * 而**读**在 dispatch 的 ask 分支（宿主的 `RunInput.sessionGrants`）——模块自己**不导出读/撤销口**。
 * 理由是账本的寿命是**会话级**，而通道是**每次 run 的临时件**：给通道挂一个读口，等于邀请调用方
 * 在「跑完了」之后去问一个已经死掉的对象（`daluo serve` 的 `/grants` 早期就是这么写的，
 * 症状是「刚批的总是允许，跑完就查不到也撤不掉」）。
 */
import { randomBytes } from 'node:crypto'

import { createSessionGrants, type SessionGrants } from '../authorization/session-grants.ts'
import { resolvePermissionAnswer, type PermissionOption, type ResolvedPermission, type RiskLevel } from '../agent/permission-options.ts'
import type { PermissionRule } from '../agent/permission-rules.ts'
import { LifecycleUserError, requireSessionId } from './lifecycle.ts'
import type { EventLog } from './event-log.ts'
import { appendEventLocked } from './event-log.ts'
import type { AskRequest } from './fold.ts'
import type { AskOrigin } from './event/schema.ts'
import type { UserAnswer, UserQuestion } from '../agent/tools/ask-user-question.ts'

/** 等应答的默认上限（spec 决策 2）：到点即按拒绝收尾（宁拒不放行）。 */
export const DEFAULT_ASK_TIMEOUT_MS = 5 * 60_000

/** 是否已中止（包一层：TS 会把 `signal?.aborted === false` 的窄化带到后面，而 await 之后它可能已经变）。 */
const 已中止 = (signal: AbortSignal | undefined): boolean => signal?.aborted === true

/** 应答内容：permission 看 `allow`/`optionId`，question 看 `answer`/`selected`。 */
export interface AskDecision {
  allow?: boolean
  answer?: string
  selected?: string[]
  /**
   * 回了哪个按钮（permission 档；`ask/requested.permissionOptions` 里的 id）。
   * 刻意是 `string` 而不是闭集：**认不出的 id 由解析层拒**（见 `resolvePermissionAnswer`），
   * 写成 enum 会让「客户端拼错」变成「不合法的事件」——那是两种完全不同的失败。
   */
  optionId?: string
  /** 改后批准：**改写后的输入**（审计要的就是它——「这次批准到底批了什么」）。 */
  modifiedInput?: unknown
}

/** 一次权限确认的结构化请求（`spec/permission-response.md` 决策 1）：选项由**请求方**给出。 */
export interface PermissionRequest {
  question: string
  /** 触发它的工具名——**会话授予要按它记账**（`tool:<名字>`），所以这里是必填。 */
  toolName: string
  /** 呈现时不暴露 input；执行侧用它做重检的起点。 */
  input: unknown
  options: readonly PermissionOption[]
  allowModify?: boolean
  /**
   * 这次确认的风险档（`spec/permission-response.md` 演进 S-03）——**请求方声明**，落进
   * `ask/requested` 事件（呈现方按它分层、审计按它检索）。缺省 ⇒ 事件不带档（不替请求方发明）。
   */
  riskLevel?: RiskLevel
  /**
   * 这次确认的**来源**（`spec/permission-provenance.md`）：子代理 / workflow node / 团队成员发起的
   * 请求带它（主代理自己的询问不带）。**请求方声明**——通道只负责如实落盘，不替请求方发明来源。
   */
  origin?: AskOrigin
  /**
   * 本次 run 的中止信号（2026-10-31，`spec/ask-channel.md` 演进节）：等待者愿意被 run 的中止提前收口。
   * **已 aborted 时通道直接拒绝且不写 `ask/requested`**（询问没发生，不落幽灵）；等待中 abort ⇒
   * 按 `reason:'abandoned'` 收尾（与 stale 收尾器同一个语义：「等的人已经没了」）。
   * 不传 ⇒ 行为与改动前逐字相同（只靠应答 / 5 分钟超时）。
   */
  signal?: AbortSignal
}

/** 结构化应答 → 执行侧语义（`ResolvedPermission` 的别名，让调用方不必 import 两个模块）。 */
export type PermissionAnswer = ResolvedPermission

export interface AskChannel {
  /**
   * 本 run **明确没有审批 UI**（`L-01` 的 IM 渠道）：调用方（Guardian/doom-loop 的 confirm）看到它
   * 就该**立即按拒绝收尾**，而不是把问题挂进通道等 5 分钟超时。
   */
  readonly noApproval?: boolean
  /** 权限布尔（`RunInput.askUser` 的形状）。超时/拒绝 → false。**这条路不做会话授予**。 */
  askUser(question: string): Promise<boolean>
  /** 结构化权限确认（`RunInput.askPermission` 的形状）。 */
  askPermission(request: PermissionRequest): Promise<PermissionAnswer>
  /** 结构化提问（`RunInput.askQuestion` 的形状）。 */
  askQuestion(question: UserQuestion): Promise<UserAnswer>
  /** **宿主调**（HTTP 端点 / TUI / 测试）：应答一条待应答项并唤醒等待者。未知/已应答 → 抛。 */
  answer(id: string, decision: AskDecision): Promise<void>
  /** 当前待应答项（只读，直接读 fold 态）。 */
  pending(): readonly AskRequest[]
}

export function createAskChannel(
  log: EventLog,
  opts: {
    timeoutMs?: number
    grants?: SessionGrants
    /** 「总是允许（写进设置）」的落盘口（刀67b）：宿主注入；不注入 = 不持久化（见 `settle` 里的注释）。 */
    persistRule?: (rule: PermissionRule) => void | Promise<void>
    /**
     * **本次 run 的中止信号**（issue #60）：通道级兜底——权限请求自带 `request.signal` 时以它为准，
     * 提问（`askQuestion`）没有 per-request 信号，靠这条与权限同源收尾。
     * 不传 ⇒ 行为与改动前逐字相同（只靠应答 / 5 分钟超时）。
     */
    signal?: AbortSignal
    /** 本 run 没有审批 UI（见 `AskChannel.noApproval`）。 */
    noApproval?: boolean
  } = {},
): AskChannel {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_ASK_TIMEOUT_MS
  /**
   * 会话授予账本：**宿主注入的那一份**（宿主在别处也要读同一份 ⇒ 两处指向同一实例，
   * 「批了就生效」不需要额外同步）。不注入时自建一份——那样授予只是写进本模块，
   * 读门没接上，`allow-session` 按钮等于**空承诺**；这条留给测试与独立使用。
   */
  const grants = opts.grants ?? createSessionGrants()
  const waiters = new Map<string, (decision: AskDecision) => void>()
  /**
   * 已应答的 id → 决定。**为什么需要它**：`request()` 的顺序是
   * `await log.append(ask/requested)` → 注册等待者，两步之间有一个窗口——
   * 应答若落在这个窗口里（`settle` 已经把 `ask/answered` 写进日志、却没有等待者可唤醒），
   * 等待者注册后就会一直等到超时，于是**日志说「用户批准了」、运行却按拒绝走**。
   * 记下来，`request()` 注册等待者前先查一次即可（查完删掉，不留增长）。
   */
  const settled = new Map<string, AskDecision>()

  const base = (): { sessionId: string; ts: string } => ({
    sessionId: requireSessionId(log, 'askChannel'),
    ts: new Date().toISOString(),
  })

  /** 落一条应答（真相）+ 唤醒等待者（若有）。**未知/已应答的 id 直接抛**——防同一条决定被重复沿用。 */
  async function settle(id: string, decision: AskDecision, reason: 'user' | 'timeout' | 'abandoned'): Promise<void> {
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
    const 待 = log.state.asks.pending.find((ask) => ask.id === id)
    /**
     * **解析（唯一解析处）**：无效应答（认不出的 `optionId` / 只喊 `modify` 没给输入）⇒ **抛**，
     * 且**在 append 之前抛** —— 于是它既不写 `ask/answered`、也不唤醒等待者：
     * 答错一次不该消耗掉这次询问，更不该把「客户端答错了」记成一条决定（那条日志会被当成「用户拒绝了」读）。
     */
    const 解析 = resolvePermissionAnswer(待?.permissionOptions ?? [], decision)
    if (解析 === undefined) {
      throw new LifecycleUserError(
        `askChannel.answer: 认不出的选项（${decision.optionId ?? '?'}）——这次询问仍在等待`,
      )
    }
    await appendEventLocked(log, { ...base(), type: 'ask/answered', id, reason, ...decision })
    /**
     * **会话授予的写入方**（`spec/permission-response.md` 决策 3）。这是**唯一**的授予入口，
     * 且它只能由「这次 ask 真的给了 `allow-session` 选项、应答回了它的 id」触发：
     * `解析` 来自 `待.permissionOptions`，而 `askUser`（布尔旧路）压根不落这个字段
     * ⇒ **旧路上选不出会话授予**（机械保证，不靠记得）。
     */
    if (reason === 'user' && 解析.kind === 'allow-session' && 待?.toolName !== undefined) {
      grants.grant(待.toolName, { at: new Date().toISOString(), reason: '用户选择「本会话总是允许」' })
    }
    /**
     * **「总是允许（写进设置）」的落盘口**（刀67b）：规则**由选项带进来**（请求方算好的），
     * 通道只负责交给宿主——设置文件在哪、写不写得进去是**宿主**的事（core 不碰用户配置）。
     *
     * 没注入 `persistRule` 时**什么都不做**：那一次照常放行（调用方那边兜底成「只放这一次」），
     * 而**不会**悄悄变成「以后都不问」——放不宽的方向才是安全的缺省。
     */
    if (reason === 'user' && 解析.kind === 'allow-persist') {
      try {
        await opts.persistRule?.(解析.rule)
      } catch {
        // 落盘失败不该把「用户批了这一次」也吞掉：这一次的执行由调用方继续，缺的是持久化。
        // （TUI 那条路不是这么处理的——它要**如实告诉用户**，见 `tui/session.ts` 的 `askPermission`。）
      }
    }
    const wake = waiters.get(id)
    waiters.delete(id)
    if (wake === undefined) settled.set(id, decision) // 等待者还没注册：留给 request() 取
    else wake(decision)
  }

  async function request(
    kind: 'permission' | 'question',
    question: UserQuestion,
    extra: { toolName?: string; input?: unknown; permissionOptions?: PermissionOption[]; allowModify?: boolean; riskLevel?: RiskLevel; origin?: AskOrigin } = {},
    /** run 的中止信号（2026-10-31）：等待者允许被它提前收口，见 `PermissionRequest.signal`。 */
    signal?: AbortSignal,
  ): Promise<AskDecision> {
    // 已经中止 ⇒ 询问**不发生**：不写 `ask/requested`（否则留下一条永远没人答的幽灵），直接拒绝
    if (已中止(signal)) return { allow: false, answer: '' }
    const id = `ask-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    const expiresAt = new Date(Date.now() + timeoutMs).toISOString()
    await appendEventLocked(log, {
      ...base(),
      type: 'ask/requested',
      id,
      kind,
      question: question.question,
      ...(question.options !== undefined ? { options: question.options } : {}),
      // 权限档的选项是**另一个字段**（形状不同，见 event/schema.ts）：挤进同一个 union 会静默丢 effect
      ...(extra.permissionOptions !== undefined ? { permissionOptions: extra.permissionOptions } : {}),
      ...(extra.allowModify !== undefined ? { allowModify: extra.allowModify } : {}),
      ...(question.multiSelect !== undefined ? { multiSelect: question.multiSelect } : {}),
      // 工具名：呈现方标「批准什么」用，也是会话授予的记账对象（此前权限档缺这个字段）
      ...(extra.toolName !== undefined ? { toolName: extra.toolName } : {}),
      // 输入：呈现方预填「要改什么」用（改后批准）；不是新泄露面——tool-call 事件早就有同一份（见 schema）
      ...(extra.input !== undefined ? { input: extra.input } : {}),
      // 风险档（S-03）：呈现方分层、审计检索用——请求方没声明就不带（不替它发明）
      ...(extra.riskLevel !== undefined ? { riskLevel: extra.riskLevel } : {}),
      // 来源（S-06）：同样是「请求方声明」——没声明就不带，别替它发明（父自己的询问就是没有来源）
      ...(extra.origin !== undefined ? { origin: extra.origin } : {}),
      expiresAt,
    })
    // 中止恰好落在 append 之后、注册等待者之前（同一个窗口问题，见 settled 的注释）：
    // 补一条 `abandoned` 收口，别让这次询问悬在 pending 里等 5 分钟。
    if (已中止(signal)) {
      await settle(id, { allow: false, answer: '' }, 'abandoned').catch(() => undefined)
      return { allow: false, answer: '' }
    }
    // 应答可能已在本函数 append 之后、注册等待者之前到达（见 settled 的注释）——先查一次
    const early = settled.get(id)
    if (early !== undefined) {
      settled.delete(id)
      return early
    }
    return await new Promise<AskDecision>((resolve) => {
      /**
       * 收口（四个出口共用：应答 / 超时 / 中止 / 重复触发）：**幂等**——第二次调用直接返回，
       * 否则 abort 与 timeout 同时到会写两条 `ask/answered`（fold 会把第二条记成违规）。
       */
      let 收过 = false
      const 收 = (decision: AskDecision): void => {
        if (收过) return
        收过 = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', 中止)
        resolve(decision)
      }
      const 中止 = (): void => {
        if (收过) return
        waiters.delete(id)
        void settle(id, { allow: false, answer: '' }, 'abandoned').then(
          () => { settled.delete(id); 收({ allow: false, answer: '' }) },
          () => { settled.delete(id); 收({ allow: false, answer: '' }) },
        )
      }
      const timer = setTimeout(() => {
        // 超时即按拒绝收尾（fail-safe）：**留下记录**，别让「没人答」变成无声的挂起
        if (收过) return
        waiters.delete(id)
        void settle(id, { allow: false, answer: '' }, 'timeout').then(
          () => { settled.delete(id); 收({ allow: false, answer: '' }) },
          () => { settled.delete(id); 收({ allow: false, answer: '' }) },
        )
      }, timeoutMs)
      waiters.set(id, 收)
      // 注册后再查一次：abort 若发生在上面的窗口里，事件监听不会再触发
      signal?.addEventListener('abort', 中止, { once: true })
      if (已中止(signal)) 中止()
    })
  }

  return {
    ...(opts.noApproval === true ? { noApproval: true as const } : {}),
    async askUser(question: string): Promise<boolean> {
      const decision = await request('permission', { question }, {}, opts.signal)
      return decision.allow === true
    },
    async askPermission(request_: PermissionRequest): Promise<PermissionAnswer> {
      const decision = await request('permission', { question: request_.question }, {
        toolName: request_.toolName,
        input: request_.input,
        permissionOptions: [...request_.options],
        ...(request_.allowModify !== undefined ? { allowModify: request_.allowModify } : {}),
        ...(request_.riskLevel !== undefined ? { riskLevel: request_.riskLevel } : {}),
        ...(request_.origin !== undefined ? { origin: request_.origin } : {}),
      }, request_.signal ?? opts.signal)
      // 超时 / 中止 ⇒ request 返回 `{allow:false}` ⇒ 解析成 deny（fail-safe）；无效应答在 settle 里就抛了
      return resolvePermissionAnswer(request_.options, decision) ?? { kind: 'deny' }
    },
    async askQuestion(question: UserQuestion): Promise<UserAnswer> {
      // 与 askPermission 同源（issue #60）：提问也吃 run 的中止信号 ⇒ 中断后一个 tick 内收尾。
      const decision = await request('question', question, {}, opts.signal)
      return { answer: decision.answer ?? '', ...(decision.selected !== undefined ? { selected: decision.selected } : {}) }
    },
    answer: (id, decision) => settle(id, decision, 'user'),
    pending: () => log.state.asks.pending,
  }
}
