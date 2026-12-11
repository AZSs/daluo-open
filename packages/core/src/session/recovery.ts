import { appendEventLocked } from './event-log.ts'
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
 * **演进（2026-11-19，`P0-1`）**：此前本仓的事件模型里没有独立的「工具开始执行」记录
 * （tool-call 只活在 assistant 消息里）⇒ 分辨不了「没开始」与「开始了但结果未知」，只能发**一个**
 * code：`tool-outcome-unknown`（措辞如实覆盖两种可能）。现在 `tool-dispatch` 在 `tool.run` **之前**
 * append `tool/intent`（spec/session-event.md 演进），于是恢复能分两码：
 * **有意图无结果** ⇒ `tool-outcome-unknown`（可能已部分执行）；**无意图无结果** ⇒ `tool-not-started`
 * （执行没开始过，可安全重试）。旧日志没有 `tool/intent` ⇒ 一律按「未开始」闭合——如实反映
 * 「那份日志里我们观测不到执行迹象」，不凭空升级成「结果未知」。
 *
 * 与 sirius-base 的对照：它靠 `tool/call` 事件与 assistant 的 tool-call 块两份记录分辨；本仓用
 * `tool/intent` 达成同一判据（**一个**独立事件，不是两份投影）。
 */
import type { EventLog } from './event-log.ts'
import { closeStaleAsks } from './stale-asks.ts'

/** 闭合时写进 tool 结果的 code（可 grep、可用于判据）：**有执行意图**、但没有结果。 */
export const TOOL_OUTCOME_UNKNOWN = 'tool-outcome-unknown'

/** 闭合时写进 tool 结果的文案（**如实覆盖两种可能**，不假装知道）。 */
export const TOOL_OUTCOME_UNKNOWN_MESSAGE =
  '结果未知：上一回合在本次工具调用返回前被中断（用户中断或进程崩溃）——它可能根本没执行，也可能已部分执行'

/** 闭合时写进 tool 结果的 code：日志里**没有执行意图** ⇒ 执行没开始过（`P0-1`）。 */
export const TOOL_NOT_STARTED = 'tool-not-started'

/** not-started 的文案：**可以安全重试**（与「结果未知」的保守口径相反，因为这里有观测依据）。 */
export const TOOL_NOT_STARTED_MESSAGE =
  '未开始执行：上一回合在本次工具调用开始前被中断（用户中断或进程崩溃）——本次调用没有执行，可以安全重试'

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
  /**
   * 执行**是否开始过**（`tool/intent` 存在与否，`P0-1`）：`true` ⇒ 结果未知（可能已部分执行）；
   * `false` ⇒ 没开始，可安全重试。`undefined` = 调用方没有意图信息（如 `revert` 从 assistant 消息重建
   * 的「重新提议」清单）——提示里不贴标签，也不据此给「可安全重试」的承诺。
   */
  started?: boolean
}

/**
 * 中断提示里单条调用参数的上限（字符）。
 *
 * 为什么要有上限：一次 `write` 的参数可能是几十 KB 的正文——整段灌进提示会吃掉一大块上下文，
 * 而提示的用途只是「让人认出这是哪一次调用」。超限**如实标注**（不静默截、不假装完整）。
 */
export const INTERRUPTED_CALL_INPUT_MAX_CHARS = 240

/**
 * 单条调用的一行（**有界**摘要）——提示（`interruptedTurnNotice`）、人类面报告
 * （`interruptedCallsReport`）与回退侧的「原本要跑」共用这一处实现（各写一份必漂移）。
 */
export function callDigestLine(call: InterruptedCall): string {
  const 标签 = call.started === true ? '（结果未知）' : call.started === false ? '（未开始）' : ''
  return `· ${call.toolCallId} ${call.toolName}${标签} ${inputDigest(call.input)}`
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
    if (!('output' in call)) {
      pending.push({
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: call.input,
        started: call.intent !== undefined,
      })
    }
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
  for (const p of pending) {
    await appendEventLocked(log, {
      sessionId,
      ts: new Date().toISOString(),
      type: 'tool/result',
      toolCallId: p.toolCallId,
      output: p.started
        ? { error: TOOL_OUTCOME_UNKNOWN_MESSAGE, code: TOOL_OUTCOME_UNKNOWN }
        : { error: TOOL_NOT_STARTED_MESSAGE, code: TOOL_NOT_STARTED },
    })
  }

  // 中断语义**只在真闭合过时**注入（cleaned 日志不该多一条噪音，否则每个新会话都带一条）
  await appendEventLocked(log, {
    sessionId,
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
  const 结果未知 = calls.filter((c) => c.started !== false).length
  const 未开始 = calls.filter((c) => c.started === false).length
  const 建议: string[] = []
  if (结果未知 > 0) 建议.push('标「结果未知」的：可能已部分执行 —— 先查实际状态（文件 / 进程），再决定重跑或改参数')
  if (未开始 > 0) 建议.push('标「未开始」的：执行没开始过，可以安全重试')
  建议.push('**重跑** = 就在这轮说一声；**修改** = 给出新参数；**忽略** = 什么都不用做')
  return (
    `  ⚠ 上一回合有 ${calls.length} 个工具调用**没跑完**（执行迹象已按事件日志登记，见下方标签）：\n${明细}\n` +
    `  怎么办（由你定）：\n${建议.map((s) => `  · ${s}`).join('\n')}`
  )
}

/**
 * 中断语义提示（对齐 codex `<turn_aborted>` 的三条要点 + 本仓的「自己去查」纪律）。
 * 走 `context/injected`（本仓既有的注入通道——与动态上下文块同一条路，故去重/重放语义都现成）。
 */
export function interruptedTurnNotice(
  calls: readonly { toolCallId?: string; toolName: string; input?: unknown; started?: boolean }[],
): string {
  const names = [...new Set(calls.map((c) => c.toolName))].join('、')
  /**
   * **按执行迹象分节**（`P0-1`）：有 `tool/intent` 的才是「可能已部分执行」；没有的可以明说「没开始」。
   * `started === undefined`（调用方没给意图信息）按**保守**归入「可能已执行」——不凭空给「安全重试」承诺。
   */
  const 可能已执行 = calls.filter((c) => c.started !== false)
  const 未开始 = calls.filter((c) => c.started === false)
  // 逐条摊出**原调用**（`G3-16`「重新提议」）：只报工具名的话，人得自己去日志里刨参数才谈得上
  // 「重跑 / 修改 / 忽略」。参数用**有界**摘要（`inputDigest`），`calls[].input` 仍是原样。
  const 明细 = calls
    .map((c) => {
      const 标签 = c.started === true ? '（结果未知）' : c.started === false ? '（未开始）' : ''
      return `· ${c.toolCallId !== undefined ? `${c.toolCallId} ` : ''}${c.toolName}${标签}` +
        (c.input !== undefined ? ` ${inputDigest(c.input)}` : '')
    })
    .join('\n')
  const 要点: string[] = []
  if (可能已执行.length > 0) {
    要点.push('这些调用**可能已部分执行**（写了一半的文件、跑了一半的命令）——**不要**假设它们没生效；')
    要点.push('后台进程/命令**可能仍在运行**；')
  }
  if (未开始.length > 0) {
    要点.push(`其中 ${未开始.length} 个调用**没有开始执行**（日志里没有执行意图）——可以安全重试；`)
  }
  要点.push('要判断当前实际状态请**自己查**（读文件 / 查任务列表），不要凭这段叙述推断。')
  return (
    `[上一回合被中断] 上一回合被打断（用户有意中断，或进程崩溃），其中 ${calls.length} 个工具调用没有结果（${names}）——` +
    `已按事件日志里的执行迹象登记。请按下面几条办：\n` +
    要点.map((s) => `· ${s}`).join('\n') + '\n' +
    `被中断的调用（重跑 / 改参数重来 / 忽略，都看这里）：\n${明细}`
  )
}

/**
 * **未确认的「结果未知」调用**（`P0-2`）：悬空（没有 `tool/result`）**且**有 `tool/intent`（真的开始执行过）。
 *
 * 纯读、幂等（不改日志）。`AgentRunner` 在每个 run 开头拿它当**推进闸**：非空且调用方没有显式确认
 * （`RunInput.resolveUnknownOutcome`）⇒ **不闭合、不 append 任何事件**、结构化停（`stopReason:
 * 'unknown-outcome'`）——把「要不要重试一个可能已部分执行的动作」交给人，而不是静默接着跑。
 *
 * 与 `tool-not-started` 的区别（`P0-1`）：没有执行意图的悬空调用**不拦**——它什么都没做，自动闭合
 * 并继续是安全的（旧日志因此保持原行为）。
 */
export function pendingUnknownOutcomes(log: EventLog): InterruptedCall[] {
  const out: InterruptedCall[] = []
  for (const call of log.state.toolCalls.values()) {
    if ('output' in call) continue
    if (call.intent === undefined) continue
    out.push({ toolCallId: call.toolCallId, toolName: call.toolName, input: call.input, started: true })
  }
  return out
}

/**
 * 「结果未知未确认」的**拒绝推进说明**（给人看；`stopReason: 'unknown-outcome'` 的 reply 正文）。
 *
 * 单一来源：runner 用它当 reply，CLI/MCP/server 直接展示，不再各自写一份（各写必漂）。
 * 只给**下一步**（查实际状态 → 显式确认 → 重跑），不替用户判断要不要重试。
 */
export function unknownOutcomeRefusal(calls: readonly InterruptedCall[]): string {
  const 明细 = calls.map((c) => `  ${callDigestLine(c)}`).join('\n')
  return (
    `⛔ 上一回合有 ${calls.length} 个工具调用的**结果未知**（可能已部分执行），未确认前不继续推进：\n${明细}\n` +
    `怎么办：\n` +
    `  1. 先**自己查**实际状态（文件是否改了、命令进程是否还在）——不要假设它们没生效；\n` +
    `  2. 确认可以继续后，用 \`--resolve-unknown\` 重跑本轮（会话端传 resolveUnknownOutcome: true）：\n` +
    `     之后这些调用会按「结果未知」登记进日志，模型会收到中断语义提示。\n` +
    `本次没有写入任何事件——日志保持原样，随时可以查完再回来。`
  )
}
