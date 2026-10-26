/**
 * `/feedback`（`spec/message-feedback.md` 的命令面；补齐「结构化人工反馈事件」条目的最后一块，即 CLI 入口）：
 * 把「这条答得好/差」与「这次会话怎么了」记进**会话真相**——一条 log-only 事件 + fold 态投影，
 * 不进模型历史（dsh 原文「does not start model work」，见 core 的 `session/feedback.ts`）。
 *
 * 三件事说在前头（都是故意的选择）：
 *
 * ① **只记，不改执行**：反馈不触发重试、不影响下一轮。唯一消费者是日后的人工复查与统计
 *    （Web UI 的动作行已经能看/撤回，见 `spec/message-feedback.md` 的呈现侧修正）。
 * ② **评级的目标是「最后一条助手回复」**：TUI 里没有「选中某条消息」的通道，让用户手敲 seq 等于
 *    先逼他翻日志。真要指名某条时再加 `--at <seq>`（重估条件写进 spec 演进节）。
 * ③ **首 token 必须恰是 `+` 或 `-`** 才算评级：`+1`、`-_-` 这类是正文（用户写的备注原样进 note），
 *    不猜意图——猜错的代价是一条记错评级的元数据。
 */
import { EventLog } from '@daluo/core'
import { ensureSession, recordFeedback, type SessionEvent } from '@daluo/core/internal'

/**
 * 「这条助手事件是一条**有正文**的回复」——评级的目标判定。
 *
 * 与 `/rewind` 的锚点口径同义（只认有正文的那些）：挑中的是一条 `/rewind` 也会认的锚点，
 * 用户日后想「回退到被批的那一条」时不会落空。空正文的助手轮（只调工具）不占评级目标。
 */
function 有正文(e: Extract<SessionEvent, { type: 'message/assistant' }>): boolean {
  const parts: unknown = e.content
  if (!Array.isArray(parts)) return false
  return parts.some((p) => {
    const part = p as { type?: string; text?: string }
    return part.type === 'text' && (part.text ?? '').trim() !== ''
  })
}

export const FEEDBACK_USAGE =
  '用法：/feedback <+|-|备注…>——`+`/`-` 给最后一条回复记好评/差评（后面可跟备注），其余话记在本会话上'

/** 解析后的意图。`usage` 也进联合：调用方就不必在两层各写一次「空参数怎么办」。 */
export type FeedbackPlan =
  | { kind: 'usage' }
  | { kind: 'message'; rating: 'positive' | 'negative'; note?: string }
  | { kind: 'session'; note: string }

/** 参数 → 意图（纯函数）。空白按整条参数一起 trim：`/feedback   -   太慢  ` = 差评 + 备注「太慢」。 */
export function planFeedback(args: string): FeedbackPlan {
  const 文 = args.trim()
  if (文 === '') return { kind: 'usage' }
  const 空白 = 文.search(/\s/)
  const 首 = 空白 < 0 ? 文 : 文.slice(0, 空白)
  const 余 = 空白 < 0 ? '' : 文.slice(空白 + 1).trim()
  if (首 === '+' || 首 === '-') {
    return { kind: 'message', rating: 首 === '+' ? 'positive' : 'negative', ...(余 === '' ? {} : { note: 余 }) }
  }
  return { kind: 'session', note: 文 }
}

/**
 * 意图 + 落盘结果 → 消息区那一行（纯函数，判据在 `test/tui-feedback.test.ts`）。
 *
 * **必须说清「记到哪了」**：`+`/`-` 的目标是壳替你挑的（最后一条助手回复），不写 seq 的话
 * 用户无法确认自己批的是不是想批的那条。
 */
export function feedbackReceipt(plan: FeedbackPlan, o: { seq?: number; id: string }): string {
  const 只落日志 = '只落会话日志、不进模型历史（daluo log 里看得到）'
  if (plan.kind === 'message') {
    const 评级 = plan.rating === 'positive' ? '好评' : '差评'
    const 备注 = plan.note === undefined ? '' : `（备注：${plan.note}）`
    return `已记下${评级}：seq ${o.seq} 那条回复${备注} · ${o.id}——${只落日志}`
  }
  return `已记下本会话的反馈：${plan.kind === 'session' ? plan.note : ''} · ${o.id}——${只落日志}`
}

export type FeedbackResult = { ok: true; 回执: string } | { ok: false; error: string }

/** 一条助手回复都没有时的说法（评级要有一条可指的回复；备注仍可记在本会话上）。 */
export const 无助手回复 = '本会话还没有助手回复——改成 `/feedback <备注>` 记在本会话上（评级要有一条可指的回复）'

/**
 * 真写一次（`EventLog.restore` → `ensureSession` → core 的 `recordFeedback`，与 `/rename`/`/model`/
 * `/compact` **同一条路子**；校验只有 core 一处，这里不重写规则）。
 *
 * 空日志（`/new` 之后还没说话就想批一条）先补 `session/created`——不补会得到「日志无 sessionId」
 * 这种查不出原因的假故障（`/compact` 踩过同一个坑）。
 */
export async function recordFeedbackIn(input: {
  logFile: string
  sessionId: string
  args: string
}): Promise<FeedbackResult> {
  const 计划 = planFeedback(input.args)
  if (计划.kind === 'usage') return { ok: false, error: FEEDBACK_USAGE }
  try {
    const log = await EventLog.restore(input.logFile, { onTruncated: () => undefined })
    await ensureSession(log, input.sessionId)
    if (计划.kind === 'message') {
      // 从**刚 restore 的那份**里挑（`snapshot()` 是同一份内存投影）：不再另开一次只读重放——
      // 那会把日志读两遍，而且多出一个读入口（`spec/corruption-policy.md` 的注册表要逐条声明）。
      const 末条 = log.snapshot().filter((e) => e.type === 'message/assistant').filter(有正文).at(-1)
      if (末条 === undefined) return { ok: false, error: 无助手回复 }
      const id = await recordFeedback(log, {
        kind: 'message',
        rating: 计划.rating,
        messageSeq: 末条.seq,
        ...(计划.note !== undefined ? { note: 计划.note } : {}),
      })
      return { ok: true, 回执: feedbackReceipt(计划, { seq: 末条.seq, id }) }
    }
    const id = await recordFeedback(log, { kind: 'session', note: 计划.note })
    return { ok: true, 回执: feedbackReceipt(计划, { id }) }
  } catch (error) {
    return { ok: false, error: `反馈没记上：${error instanceof Error ? error.message : String(error)}` }
  }
}
