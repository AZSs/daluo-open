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
import { closeStaleAsks } from './stale-asks.ts'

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
  /**
   * **原调用**（id / 工具名 / **参数原样**，按日志出现序）——空 = 本次没有悬空调用（幂等 no-op）。
   *
   * 为什么要有它（`G3-16`「重新提议原工具调用」）：人类面要能看见「上一轮那个没跑完的调用是什么」，
   * 才谈得上选择**重跑 / 修改 / 忽略**；只报工具名的话，用户还得自己去日志里刨参数。
   * 单一来源 = fold 的 `toolCalls`（不从日志文本再抽一遍——那是第二份解析）。
   */
  calls: readonly InterruptedCall[]
  /**
   * 被顺带收尾的**过期询问** id（`P1-59`，见 `stale-asks.ts`）——空 = 没有遗留询问。
   * 它和悬空 tool-call 是**同一类遗留**（上一回合没走完），所以同一处闭合、同一份返回。
   */
  closedAskIds: readonly string[]
}

/** 一条被闭合的调用（`input` **原样**：重跑 / 修改都得靠它；有界摘要只出现在提示文本里）。 */
export interface InterruptedCall {
  toolCallId: string
  toolName: string
  input: unknown
}

/**
 * 中断提示里单条调用参数的上限（字符）。
 *
 * 为什么要有上限：一次 `write_file` 的参数可能是几十 KB 的正文——整段灌进提示会吃掉一大块上下文，
 * 而提示的用途只是「让人认出这是哪一次调用」。超限**如实标注**（不静默截、不假装完整）。
 */
export const INTERRUPTED_CALL_INPUT_MAX_CHARS = 240

/**
 * 单条调用的一行（**有界**摘要）——提示（`interruptedTurnNotice`）、人类面报告
 * （`interruptedCallsReport`）与回退侧的「原本要跑」共用这一处实现（各写一份必漂移）。
 */
export function callDigestLine(call: InterruptedCall): string {
  return `· ${call.toolCallId} ${call.toolName} ${inputDigest(call.input)}`
}

/** 参数摘要（确定性；**只给提示文本用**——`calls[].input` 永远原样）。 */
function inputDigest(input: unknown): string {
  let text: string
  try {
    text = JSON.stringify(input) ?? String(input)
  } catch {
    text = String(input)
  }
  return text.length > INTERRUPTED_CALL_INPUT_MAX_CHARS
    ? `${text.slice(0, INTERRUPTED_CALL_INPUT_MAX_CHARS)}…（已截断，共 ${text.length} 字符）`
    : text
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
  const pending: InterruptedCall[] = []
  for (const call of log.state.toolCalls.values()) {
    if (!('output' in call)) pending.push({ toolCallId: call.toolCallId, toolName: call.toolName, input: call.input })
  }
  /**
   * **遗留询问同批收尾**（`P1-59`，`stale-asks.ts`）：上一回合问了、发起它的进程随后结束（Ctrl+C /
   * 崩溃）⇒ `ask/answered` 永远没写下 ⇒ 侧栏永远「在等你拍板」、点开答它只回 409。
   * 它与悬空 tool-call 是**同一类遗留**（上一回合没走完），所以收在同一处——**放在早退之前**，
   * 否则「只有遗留询问、没有悬空调用」的日志永远轮不到它（那正是最常见的一种）。
   * 幂等（没有过期项 ⇒ 一个事件都不写），且**只动已过期的**（未过期的可能真有活进程在等）。
   */
  const 收掉的询问 = (await closeStaleAsks(log)).closedIds
  if (pending.length === 0) {
    return { closedToolCallIds: [], closedToolNames: [], calls: [], closedAskIds: 收掉的询问 }
  }

  const sessionId = log.state.sessionId ?? ''
  let seq = log.nextSeq()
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
    calls: pending.map((p) => ({ ...p })), // 拷贝一份：返回值不该是 fold 内部对象的别名
    closedAskIds: 收掉的询问,
  }
}

/**
 * 给**人类面**的报告（`G3-16`：让「重跑 / 修改 / 忽略」成为可执行的选择）。
 *
 * 单一来源：各入口（CLI run/chat/tui、mcp-agent、server）都用它，别各写一份文案（必漂移）。
 * **只报事实 + 三条出口**：本仓**不**自己执行工具——执行路径只有一条（dispatch + 权限闸），
 * 在这里另开一条就是第二套执行路径（权限、决策点、结果预算全都会绕过）。
 */
export function interruptedCallsReport(calls: readonly InterruptedCall[]): string {
  const 明细 = calls.map((c) => `  ${callDigestLine(c)}`).join('\n')
  return (
    `  ⚠ 上一回合有 ${calls.length} 个工具调用**没跑完**（结果未知：可能根本没执行，也可能已部分执行）：\n${明细}\n` +
    `  怎么办（由你定）：**重跑** = 就在这轮说一声；**修改** = 给出新参数；**忽略** = 已按「结果未知」登记，什么都不用做。`
  )
}

/**
 * 中断语义提示（对齐 codex `<turn_aborted>` 的三条要点 + 本仓的「自己去查」纪律）。
 * 走 `context/injected`（本仓既有的注入通道——与动态上下文块同一条路，故去重/重放语义都现成）。
 */
export function interruptedTurnNotice(
  calls: readonly { toolCallId?: string; toolName: string; input?: unknown }[],
): string {
  const names = [...new Set(calls.map((c) => c.toolName))].join('、')
  // 逐条摊出**原调用**（`G3-16`「重新提议」）：只报工具名的话，人得自己去日志里刨参数才谈得上
  // 「重跑 / 修改 / 忽略」。参数用**有界**摘要（`inputDigest`），`calls[].input` 仍是原样。
  const 明细 = calls
    .map((c) => `· ${c.toolCallId !== undefined ? `${c.toolCallId} ` : ''}${c.toolName}` +
      (c.input !== undefined ? ` ${inputDigest(c.input)}` : ''))
    .join('\n')
  return (
    `[上一回合被中断] 上一回合被打断（用户有意中断，或进程崩溃），其中 ${calls.length} 个工具调用没有结果（${names}）——` +
    `已按「结果未知」登记。请按下面三条办：\n` +
    `· 这些调用**可能已部分执行**（写了一半的文件、跑了一半的命令）——**不要**假设它们没生效；\n` +
    `· 后台进程/命令**可能仍在运行**；\n` +
    `· 要判断当前实际状态请**自己查**（读文件 / 查任务列表），不要凭这段叙述推断。\n` +
    `被中断的调用（重跑 / 改参数重来 / 忽略，都看这里）：\n${明细}`
  )
}
