import { appendEventLocked } from './event-log.ts'
/**
 * 遗留询问的**语义级闭合**（`P1-59` 的「定时清理 / 替换旧 pending 先 deny」，`spec/ask-channel.md` 演进节）。
 *
 * ## 它治的是什么（实测，2026-10-22 探针）
 *
 * `ask/requested` 里带了 `expiresAt`，但**没有任何消费者**——超时收尾只靠 `createAskChannel` 里那个
 * `setTimeout`。于是进程一死（Ctrl+C 两次 / 崩溃 / `kill`），定时器随之消失，`ask/answered reason:'timeout'`
 * **从未写下**。下一个进程打开同一份日志（`--resume` / `daluo serve` 列会话）看到的是：
 *
 * ```
 * fold 的待应答项数： 1         ← expiresAt 已过期 60 秒
 * 侧栏会显示「在等你拍板」吗： true   ← server.ts 的 waiting 判据只数 pending.length
 * 等 300ms 后还在吗： true        ← 没有任何东西替它收尾
 * ```
 *
 * 两条害处：① 侧栏**永远**显示「在等你拍板」（一条死了的询问）；② 用户点它，`/answer` 回 409
 * 「该会话当前没有等待应答的通道」——**界面说有、答的时候说没有**，这正是条目原文里的「语义冲突」。
 *
 * ## 为什么分读写两侧
 *
 * - **读侧**（`liveAsks`）纯函数、无副作用：列表页/侧栏只是「看一眼」，看一眼不该写盘（列表要能
 *   在只读介质上跑）。过期项不算「在等」。
 * - **写侧**（`closeStaleAsks`）只在**真的接手这个会话**时调——挂在 `session/recovery.ts` 的
 *   `closeInterruptedTurn` 里（`AgentRunner.runInner` 开头调它）：它闭合的就是「上一回合没走完的遗留」，
 *   悬空 tool-call 与过期询问是同一类东西，收在同一处才不会各入口漏一个。
 *
 * ## 三条刻意的边界
 *
 * 1. **只闭合已过期的**：未过期的可能真有一个活着的进程在等（多入口 attach 同一会话），替它判死是错的。
 * 2. **`expiresAt` 缺失 ⇒ 不动**：旧日志没有这个字段，不能替它发明一个截止时间（行为与改动前逐字等价）。
 * 3. **`expiresAt` 解析不出 ⇒ 也当「未知」，两侧都不动**：宁可留一条幽灵，也不误杀一条活着的询问
 *    （fail-open 在这里的方向是「不替人做决定」）。若真出现，日志是坏的——那是 `repair` 的事。
 */
import type { EventLog } from './event-log.ts'

/** 一条询问的到期时刻（毫秒）。**未知 = `undefined`**（缺失/坏值都归这里——见文件头边界 2、3）。 */
export function askExpiresAtMs(ask: { expiresAt?: string }): number | undefined {
  if (ask.expiresAt === undefined) return undefined
  const ms = Date.parse(ask.expiresAt)
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * 读侧：**还算「在等」**的那几条（按原顺序）。
 *
 * 过期 = `expiresAt` 已知且 `now ≥ expiresAt`。未知到期时刻的照旧算「在等」（同上边界）。
 */
export function liveAsks<T extends { expiresAt?: string }>(asks: readonly T[], now: number = Date.now()): T[] {
  return asks.filter((ask) => {
    const 到点 = askExpiresAtMs(ask)
    return 到点 === undefined || now < 到点
  })
}

/** 写侧的结果：闭合了哪几条（id 列表，按日志顺序）。 */
export interface CloseStaleAsksResult {
  closedIds: string[]
}

/**
 * 写侧：把**已过期**的待应答项按 `deny` + `reason:'abandoned'` 收尾。
 *
 * **幂等**：没有过期项 ⇒ 一个事件都不 append（返回空表）。故可安全地放在每次开 run 的开头。
 * 写进去的是 `allow:false`（权限档 = 拒绝）与 `answer:''`（提问档 = 空答案）——与超时那条同形，
 * 区别只在 `reason`：**`timeout` 是「有人等、等超了」；`abandoned` 是「等的人已经没了」**。
 * 两者对模型的含义完全不同（前者说明用户在场但没答；后者说明那一轮早就断了），不许混成一句话。
 */
export async function closeStaleAsks(
  log: EventLog,
  opts: { now?: number } = {},
): Promise<CloseStaleAsksResult> {
  const now = opts.now ?? Date.now()
  const 过期 = log.state.asks.pending.filter((ask) => {
    const 到点 = askExpiresAtMs(ask)
    return 到点 !== undefined && now >= 到点
  })
  if (过期.length === 0) return { closedIds: [] }

  const sessionId = log.state.sessionId ?? ''
  for (const ask of 过期) {
    await appendEventLocked(log, {
      sessionId,
      ts: new Date().toISOString(),
      type: 'ask/answered',
      id: ask.id,
      reason: 'abandoned',
      allow: false,
      answer: '',
    })
  }
  return { closedIds: 过期.map((ask) => ask.id) }
}
