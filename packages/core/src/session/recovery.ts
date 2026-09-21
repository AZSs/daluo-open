/**
 * 撕裂 turn 的**语义级闭合**（`spec/session-lifecycle.md` 演进：P0-5）。
 *
 * **本仓此前只有字节级容错**：末行 torn tail（写一半）会被丢弃容忍（`storage/jsonl.ts`、
 * `log-io.ts`）——那解决的是「**读**不进来的残行」。但还有一类撕裂是**字节级完全合法**的：
 * 进程在「已 append `message/assistant`（含 tool-call 块）」与「append `tool/result`」**之间**死掉，
 * 或被 Ctrl-C 打断。此时日志每一行都是完整 JSON，**折出来的却是半截 turn**。
 *
 * **它的后果不是「少点信息」，是请求非法**：`to-llm` 只在 `'output' in callState` 时才补 tool 消息
 * ⇒ 悬空的 tool-call 折出来的请求是「assistant 声明了 tool_calls，却没有对应的 tool 响应」——
 * 多数 provider 直接 400。也就是说**续跑建立在一个错的请求上**。
 *
 * 参考实现：
 * - sirius-base `packages/sdk/src/event/interrupted-turn.ts` 的 `interruptedTurnClosers`：**确定性**
 *   synthetic closer（幂等；日志已平衡 → 返回空数组）；且它区分 `tool-not-started` 与
 *   `tool-outcome-unknown` 两种 code。
 * - codex `core/src/context/turn_aborted.rs`：一条 user 角色的 `<turn_aborted>` 提示
 *   （原话：*"The user interrupted the previous turn on purpose. Any running unified exec processes may
 *   still be running in the background. If any tools/commands were aborted, they may have partially
 *   executed."*）——**中断语义要显式告诉模型**，别让它以为工具干净地失败了。
 *
 * **本仓与 sirius-base 的一处有意不同（如实记）**：它靠 `tool/call` 事件与 assistant 消息里的
 * tool-call 块**两份记录**分辨「没开始」与「开始了但结果未知」；本仓的事件模型里没有独立的
 * `tool/call` 事件（tool-call 只在 assistant 消息里），**分辨不了**这两种情况。
 * ⇒ 本仓只发**一个** code：`tool-outcome-unknown`，并且措辞如实覆盖两种可能（「可能没执行、
 * 也可能已部分执行」）。**不发明一个我们观测不到的区别**。
 */
import type { EventLog } from './event-log.ts'

/** 闭合时写进 tool 结果的 code（可 grep、可用于判据）。 */
export const TOOL_OUTCOME_UNKNOWN = 'tool-outcome-unknown'

/** 闭合时写进 tool 结果的文案（**如实覆盖两种可能**，不假装知道）。 */
export const TOOL_OUTCOME_UNKNOWN_MESSAGE =
  '结果未知：上一回合在本次工具调用返回前被中断（用户中断或进程崩溃）——它可能根本没执行，也可能已部分执行'

export interface CloseInterruptedTurnResult {
  /** 被闭合的 tool-call id（按日志出现序）。 */
  closedToolCallIds: readonly string[]
  /** 被闭合的工具名（去重，按首次出现序）——给中断提示用。 */
  closedToolNames: readonly string[]
}

/**
 * 把「悬空的 tool-call」补成明确的**结果未知**，并注入一条中断语义提示。
 *
 * **幂等**：日志已平衡（没有悬空调用）⇒ 不 append 任何事件，返回空结果。故可安全地在每次
 * 新 run 开头调用（`AgentRunner.runInner` 就是这么用的）——同一个 run 内 request 与 tool-dispatch
 * 是同步相位，所以「开新 run 时仍悬空」只可能来自**被中断的上一回合**。
 *
 * **确定性**：结论只由日志的 fold 态推出（悬空判据 = toolCalls 里 `'output' in call` 为假），
 * 故重放同一份日志得到同一结果；写入的事件本身进日志，之后重放不再变化。
 */
export async function closeInterruptedTurn(log: EventLog): Promise<CloseInterruptedTurnResult> {
  const pending: { toolCallId: string; toolName: string }[] = []
  for (const call of log.state.toolCalls.values()) {
    if (!('output' in call)) pending.push({ toolCallId: call.toolCallId, toolName: call.toolName })
  }
  if (pending.length === 0) return { closedToolCallIds: [], closedToolNames: [] }

  const sessionId = log.state.sessionId ?? ''
  let seq = log.snapshot().length + 1
  for (const p of pending) {
    await log.append({
      sessionId,
      seq,
      ts: new Date().toISOString(),
      type: 'tool/result',
      toolCallId: p.toolCallId,
      output: { error: TOOL_OUTCOME_UNKNOWN_MESSAGE, code: TOOL_OUTCOME_UNKNOWN },
    })
    seq += 1
  }

  // 中断语义**只在真闭合过时**注入（cleaned 日志不该多一条噪音，否则每个新会话都带一条）
  await log.append({
    sessionId,
    seq,
    ts: new Date().toISOString(),
    type: 'context/injected',
    content: interruptedTurnNotice(pending),
  })

  return {
    closedToolCallIds: pending.map((p) => p.toolCallId),
    closedToolNames: [...new Set(pending.map((p) => p.toolName))],
  }
}

/**
 * 中断语义提示（对齐 codex `<turn_aborted>` 的三条要点 + 本仓的「自己去查」纪律）。
 * 走 `context/injected`（本仓既有的注入通道——与动态上下文块同一条路，故去重/重放语义都现成）。
 */
export function interruptedTurnNotice(calls: readonly { toolName: string }[]): string {
  const names = [...new Set(calls.map((c) => c.toolName))].join('、')
  return (
    `[上一回合被中断] 上一回合被打断（用户有意中断，或进程崩溃），其中 ${calls.length} 个工具调用没有结果（${names}）——` +
    `已按「结果未知」登记。请按下面三条办：\n` +
    `· 这些调用**可能已部分执行**（写了一半的文件、跑了一半的命令）——**不要**假设它们没生效；\n` +
    `· 后台进程/命令**可能仍在运行**；\n` +
    `· 要判断当前实际状态请**自己查**（读文件 / 查任务列表），不要凭这段叙述推断。`
  )
}
