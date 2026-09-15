/**
 * completion-guard step（spec/a2-plan-goal.md A2b：显式完成契约 + 验证核验）。
 *
 * **问题（A2 层1 探测暴露）**：完成此前是**推断**出来的——request step 把「LLM 不再要求调工具」
 * 直接当作完成（`{next:'end'}`）。两处漏：①目标还挂着 active，run 已结束；②**改过文件却没有
 * 跑过任何通过的验证**，模型照样宣布完成（探测里 agent 靠心算/自编轻验证敷衍，甚至用
 * `globalThis` 挂载绕开真实实现）。纯提示词管不住第二条——所以这里做**结构性核验**。
 *
 * **契约**（`goalUnconfirmed` + `verificationMissing`，两条都在文本出口前判定）：
 * | 条件 | 行为 |
 * |---|---|
 * | 有活跃目标（`state.goal.status==='active'`）且不在计划模式 | 未确认完成：须显式 `goal update status=completed`（或 blocked） |
 * | 本轮改过**非文档**文件，且最后一次改动之后没有**成功的**验证命令 | 未确认完成：须真跑一次通过的验证 |
 * | 都不成立 | 放行 `{next:'end'}` |
 * | 成立 | append `[system 纠正]` 点名缺什么 → **游标回归 request**（继续干） |
 * | 提醒超上限（默认 2） | 如实结束：runner 据同一判据补 `stopReason`（`goal-incomplete` / `verification-missing`）并把说明写进返回文本——**绝不谎报完成** |
 *
 * **为什么参考里没有、daluo 仍要做**（用户决策）：dsh 与 claudecode 的完成门禁都停在
 * 「显式声明 / 可配钩子」层（dsh `authority.ts:111-118` 是权威门禁非证据门禁；claudecode 的
 * 验证靠 `VERIFICATION_AGENT` 特性开关 + 提示词契约），内置的「没验证就不许结束」硬闸两家都没有。
 * daluo 的产品判断是：**harness 该自己核验，而不是求模型自觉**——故补上确定性核验。
 *
 * **参考实读**：dsh `goal-round-driver/src/index.ts:140-183`（续跑至终态，`maxGoalRounds`
 * 以 `round-limit` 收束：**有界**）；`tool-goal/src/prompt.ts:20-23`「声称完成前取证」；
 * claudecode `query/stopHooks.ts:60-63,257-267` + `query.ts:1282-1302`（Stop 钩子阻断 →
 * 主循环重入）、`utils/hooks.ts:3776-3796`（TaskCompleted 拦截「标记完成」并回传反馈）、
 * `tools/AgentTool/built-in/verificationAgent.ts:134-151`（独立验证子代理，特性开关）。
 *
 * **诚实边界（v1）**：验证命令按**模式**识别（`DEFAULT_VERIFY_PATTERNS`，可经装配覆盖）——
 * 不做命令语义理解；真·独立核验（起验证子代理）是后续强化项，不是本版假装做到了。
 * 纯文档改动（`.md/.mdx/.txt/.rst/.adoc`）不要求可执行验证——A2 的缺口是「改代码不验证」。
 */
import { isTextPart, isToolCallPart } from '../../event/schema.ts'
import { normalizeDeclaration, type UnverifiableDeclaration } from '../../../agent/tools/declare-unverifiable.ts'
import type { Goal, SessionEvent } from '../../event/schema.ts'
import type { EventLog } from '../../event-log.ts'
import type { Step, StepOutcome } from '../scheduler.ts'
import { countDenials, denialLoopActive, type DenialCounts } from '../../../agent/denial.ts'
import { DECLARE_UNVERIFIABLE, VERIFY_WORK } from '../../../agent/tools/names.ts'

/** 该 step 的 id（runner 装配 + request step 的文本出口都指向它）。 */
export const COMPLETION_GUARD_STEP_ID = 'completion-guard'

/** 默认最多提醒次数（对齐 recover-text-loop 的 maxRecoveries）。 */
export const DEFAULT_COMPLETION_NUDGES = 2

/** 纯文档扩展名：改这些不要求可执行验证（缺口的对象是代码改动）。 */
const DOC_EXTENSIONS = ['.md', '.mdx', '.txt', '.rst', '.adoc'] as const

/**
 * 默认「验证命令」模式（**可经装配覆盖**，见 `CompletionGuardConfig.body` 的 patterns）。
 * 只做**词边界**匹配，不解析命令语义——命中即视为候选，还须该命令**执行成功**才算数。
 */
export const DEFAULT_VERIFY_PATTERNS: readonly RegExp[] = [
  /(^|[\s;&|(])(test|tests|vitest|jest|pytest|mocha|rspec|spec)([\s;&|)"'.:/]|$)/i,
  /(^|[\s;&|(])(tsc|typecheck|type-check|lint|eslint|biome)([\s;&|)"'.:/]|$)/i,
  /(^|[\s;&|(])(build|compile|make|check|verif\w*)([\s;&|)"'.:/]|$)/i,
  /npm\s+run\s+[\w:-]*(test|check|lint|build|verify|typecheck)[\w:-]*/i,
  /(cargo|go|dotnet)\s+test\b/i,
]

/** 活跃目标：存在且尚未终态（completed/blocked 都算已表态，放行）。 */
export function activeGoal(goal: Goal | undefined): Goal | undefined {
  return goal?.status === 'active' ? goal : undefined
}

/** 该 fold 态是否有「未表态的活跃目标」（step 与 runner 共用同一判据，防两处条件漂移）。 */
export function goalUnconfirmed(goal: Goal | undefined, planMode: boolean | undefined): boolean {
  return activeGoal(goal) !== undefined && planMode !== true
}

/** 一次文件改动的可核验信息。 */
export interface VerificationInspection {
  /** 本轮是否改过**需要验证**的文件（成功改动；纯文档不算）。 */
  mutated: boolean
  /** 最后一次需验证改动**之后**成功通过的验证命令（无则 undefined）。 */
  verifiedBy?: string
  /** 本轮是否显式声明受阻（`goal update status=blocked`）——显式承认没干完，不再要求验证。 */
  blocked: boolean
}

/** 工具名注入（**由装配方传入**——session 层不反向依赖 agent 层的工具名常量）。 */
export interface VerificationTools {
  /** 会改动文件的工具名（write_file/edit/multiedit）。 */
  mutationTools: readonly string[]
  /** 执行类工具名（bash）。 */
  bashTool: string
  /** 验证命令模式（缺省 `DEFAULT_VERIFY_PATTERNS`）。 */
  patterns?: readonly RegExp[]
  /** 独立验证工具名（verify_work）。注入 + `requireIndependent` 才启用「改文件须独立验证」。 */
  verifyTool?: string
  /** 「不可验证」结构化声明工具名（declare_unverifiable）。注入后自述未验证可被有效声明豁免。 */
  exemptionTool?: string
  /** 是否要求独立验证（A2b-5）：改过非文档文件时必须有 verify_work 的 verified 结论。 */
  requireIndependent?: boolean
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
}

/** 该工具输出是否失败（dispatch 把失败统一成 `{ error }`）。 */
function isFailedOutput(output: unknown): boolean {
  const rec = asRecord(output)
  return rec !== undefined && 'error' in rec
}

/** 取本次改动涉及的文件路径（multiedit 是 edits[].path，其余是 path）。 */
function mutatedPaths(input: unknown): string[] {
  const rec = asRecord(input)
  if (!rec) return []
  if (Array.isArray(rec.edits)) {
    return rec.edits
      .map((e) => asRecord(e)?.path)
      .filter((p): p is string => typeof p === 'string')
  }
  return typeof rec.path === 'string' ? [rec.path] : []
}

/** 是否纯文档路径（不要求可执行验证）。 */
function isDocPath(path: string): boolean {
  const lower = path.toLowerCase()
  return DOC_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/** 命令是否匹配验证模式（先剥掉引号内容——防 `echo "hello tests"` 这类误命中）。 */
export function isVerificationCommand(command: string, patterns: readonly RegExp[] = DEFAULT_VERIFY_PATTERNS): boolean {
  const bare = command.replace(/"[^"]*"|'[^']*'/g, ' ')
  return patterns.some((p) => bare.match(p) !== null)
}

/** 事件窗口内的 assistant tool-call 索引（toolCallId → 工具名 + 入参）。 */
function collectCalls(events: readonly SessionEvent[]): Map<string, { toolName: string; input: unknown }> {
  const calls = new Map<string, { toolName: string; input: unknown }>()
  for (const event of events) {
    if (event.type !== 'message/assistant') continue
    for (const part of event.content) {
      if (isToolCallPart(part)) calls.set(part.toolCallId, { toolName: part.toolName, input: part.input })
    }
  }
  return calls
}

/** 成功通过的验证命令（按时间序；后台 bash 不算——它立即返回，没有结果可言）。 */
function successfulVerifications(
  events: readonly SessionEvent[],
  calls: Map<string, { toolName: string; input: unknown }>,
  tools: VerificationTools,
): { seq: number; command: string }[] {
  const patterns = tools.patterns ?? DEFAULT_VERIFY_PATTERNS
  const runs: { seq: number; command: string }[] = []
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || call.toolName !== tools.bashTool || isFailedOutput(event.output)) continue
    const rec = asRecord(call.input)
    const command = typeof rec?.command === 'string' ? rec.command : undefined
    if (command === undefined || rec?.run_in_background === true) continue
    if (isVerificationCommand(command, patterns)) runs.push({ seq: event.seq, command })
  }
  return runs
}

/**
 * 核验本轮证据（纯函数，只读事件序列；`seq` 递增即时间序）。
 * 判定链：成功的改动工具 → 最后一次「需验证改动」的位置 → 其后是否有**成功**的验证命令。
 */
export function inspectVerification(
  events: readonly SessionEvent[],
  tools: VerificationTools,
): VerificationInspection {
  const calls = collectCalls(events)
  const runs = successfulVerifications(events, calls, tools)
  let lastMutationSeq = -1
  let mutated = false
  let blocked = false
  for (const event of events) {
    if (event.type === 'goal/set' && event.status === 'blocked') blocked = true
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || isFailedOutput(event.output)) continue
    if (!tools.mutationTools.includes(call.toolName)) continue
    const paths = mutatedPaths(call.input)
    if (paths.some((p) => !isDocPath(p))) {
      mutated = true
      lastMutationSeq = event.seq // 新改动让此前的验证失效（核验必须覆盖最新状态）
    }
  }
  const after = runs.filter((r) => r.seq > lastMutationSeq)
  const verifiedBy = mutated && after.length > 0 ? after[after.length - 1]!.command : undefined
  return { mutated, blocked, ...(verifiedBy ? { verifiedBy } : {}) }
}

/**
 * 最后一次「需验证改动」（非文档文件的成功写）涉及的**文件清单**。
 *
 * 为什么单独导出：验证主体要按**与完成门完全相同的判据**来定（哪些文件是这次要验的），
 * 否则会出现「验了 A、门槛要的是 B」——两处各写一份判据必然漂移。
 * 返回空数组 = 本轮没有需验证的改动（调用方据此走「未指定 artifacts」的退化路径）。
 */
export function lastMutatedFiles(events: readonly SessionEvent[], tools: VerificationTools): string[] {
  const calls = collectCalls(events)
  let last: string[] = []
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || isFailedOutput(event.output)) continue
    if (!tools.mutationTools.includes(call.toolName)) continue
    const paths = mutatedPaths(call.input).filter((p) => !isDocPath(p))
    if (paths.length > 0) last = paths
  }
  return last
}

/**
 * 本轮在**最后一次需验证改动之后**是否拿到过独立验证通过。
 *
 * **判据是结构化事件**（2026-09-15 收紧）：只认 `verify/verdict` 事件的 `verdict === 'verified'`，
 * 且其 `seq` 晚于最后一次需验证改动。
 *
 * 为什么不再看工具结果里的判定行：那是对自由文本做**子串匹配**（`独立验证结果：verified`）——
 * 执行者自己在工具结果里写一行同样的话就能骗过闸，而「验证者的结论」应当是验证者的产物、
 * 有独立会话日志可审计。改读事件后这个口子关掉（见 spec/a2-plan-goal.md A2b-6 的变异记录）。
 */
export function independentVerificationPassed(
  events: readonly SessionEvent[],
  tools: VerificationTools,
): boolean {
  if (tools.verifyTool === undefined) return false
  const calls = collectCalls(events)
  let lastMutationSeq = -1
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || isFailedOutput(event.output)) continue
    if (!tools.mutationTools.includes(call.toolName)) continue
    const paths = mutatedPaths(call.input)
    if (paths.some((p) => !isDocPath(p))) lastMutationSeq = event.seq
  }
  for (const event of events) {
    if (event.type !== 'verify/verdict') continue
    if (event.seq <= lastMutationSeq) continue
    if (event.verdict !== 'verified') continue
    return true
  }
  return false
}

/**
 * 读本轮**结构化**的「不可验证」声明（`declare_unverifiable` 的成功结果）。
 *
 * **不解析文本**：只认工具输出里的 `declared` 字段，并用**与工具同一套规则**（`normalizeDeclaration`）
 * 复核一遍——日志被手改/旧格式/字段不合规都不算数（不自证清白）。
 */
export function unverifiableDeclarations(
  events: readonly SessionEvent[],
  exemptionTool: string,
): UnverifiableDeclaration[] {
  const calls = collectCalls(events)
  const out: UnverifiableDeclaration[] = []
  for (const event of events) {
    if (event.type !== 'tool/result' || isFailedOutput(event.output)) continue
    const call = calls.get(event.toolCallId)
    if (!call || call.toolName !== exemptionTool) continue
    const rec = asRecord(event.output)
    const normalized = normalizeDeclaration(rec?.declared)
    if ('declaration' in normalized) out.push(normalized.declaration)
  }
  return out
}

/** 本轮是否跑过**成功通过的验证命令**（不看改动——只问「有没有真跑过一次验证」）。 */
export function ranVerificationCommand(
  events: readonly SessionEvent[],
  tools: VerificationTools,
): string | undefined {
  const runs = successfulVerifications(events, collectCalls(events), tools)
  return runs.length > 0 ? runs[runs.length - 1]!.command : undefined
}

/**
 * 「自述未验证」模式（可经装配覆盖）：目标指向**第一人称的未验证声明**——
 * 把「我承认没验证」从免责变成待办（spec/a2-plan-goal.md A2b-4）。
 */
export const DEFAULT_UNVERIFIED_CLAIM_PATTERNS: readonly RegExp[] = [
  /未(经)?验证|未实测|未测试|未经测试|未做验证|未跑|没跑|未执行验证|无法验证|无法实测|未能验证/,
  /\b(unverified|untested|not verified|not tested|no tests? run|not measured)\b/i,
]

/** 交付文本是否自述「未验证」。**不剥引号**——引号里的自述同样是自述（宁可多问一轮，不可漏）。 */
export function claimsUnverified(
  text: string,
  patterns: readonly RegExp[] = DEFAULT_UNVERIFIED_CLAIM_PATTERNS,
): boolean {
  return patterns.some((p) => text.match(p) !== null)
}

/** 事件窗口内**最后一条 assistant 文本**（自述声明的载体）。 */
function lastAssistantTextOf(events: readonly SessionEvent[]): string {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!
    if (event.type !== 'message/assistant') continue
    const text = event.content.filter(isTextPart).map((p) => p.text).join('')
    if (text) return text
  }
  return ''
}

/** 完成前的未满足条件（step 与 runner 共用，防两处判据漂移）。 */
export interface CompletionConditions {
  /**
   * **拒绝回环**（spec/policy.md「拒绝熔断」）：本轮被策略拒绝的次数越限
   * （连续 ≥3 / 累计 ≥20，对齐 claudecode `denialTracking`）。判据来自工具结果，
   * 不来自模型自述——「换着参数反复撞拒绝」由此被兜住（原先只有 repeat-reminder 管同参数重复）。
   */
  denialLoop: boolean
  /** 拒绝计数（提醒/说明文案要点名次数与最近一次原因）。 */
  denial: DenialCounts
  /** 有活跃目标未显式表态。 */
  goalActive: boolean
  /** 改过非文档文件，但之后没有成功通过的验证命令。 */
  verificationMissing: boolean
  /**
   * 本轮**干了实际动作**（执行过非只读工具：改文件/跑命令/编排子代理等）却没有在本轮
   * 显式声明完成——**判据来自 harness 观察到的动作，不来自模型是否主动 create goal**。
   * 这是「契约不能被『不创建目标』绕过」的那一条。
   */
  declarationMissing: boolean
  /**
   * 交付文本自述「未验证/未实测」，而本轮**一次成功通过的验证都没跑**（且有实际动作）。
   * 「我承认没验证」不再算免责——要么去跑一次，要么写明不可验证的原因（A2b-4）。
   */
  unverifiedClaimed: boolean
  /**
   * 改过非文档文件、却**没有独立验证**（verify_work → verified）——自验证只到命令模式匹配层面。
   * 仅当装配方注入 `verification.verifyTool` 且 `requireIndependent` 为真时判定（A2b-5 / 审计 B6）。
   */
  independentMissing: boolean
}

/** 本轮是否执行过非只读工具（attempt 级：工具被真正调用即算，失败/被拒也算「动过手」）。 */
export function actionsPerformed(
  events: readonly SessionEvent[],
  actionTools: readonly string[],
): boolean {
  if (actionTools.length === 0) return false
  for (const event of events) {
    if (event.type !== 'message/assistant') continue
    for (const part of event.content) {
      if (isToolCallPart(part) && actionTools.includes(part.toolName)) return true
    }
  }
  return false
}

/** 本轮是否显式声明了完成/受阻（`goal/set` 的终态，落在**本轮窗口内**才算）。 */
export function declaredThisRun(events: readonly SessionEvent[]): boolean {
  return events.some((e) => e.type === 'goal/set' && (e.status === 'completed' || e.status === 'blocked'))
}

/**
 * 本轮的任务描述（供 harness 自动立目标用）：窗口内第一条**非纠正** user 消息。
 * 截断到 200 字符——目标要能一眼看懂，不是把整段 prompt 塞进去。
 */
export function runObjective(events: readonly SessionEvent[]): string {
  for (const event of events) {
    if (event.type !== 'message/user') continue
    if (event.content.startsWith('[system 纠正]')) continue
    const text = event.content.trim().replace(/\s+/g, ' ')
    return text.length > 200 ? `${text.slice(0, 200)}…` : text
  }
  return '(未记录任务描述)'
}

/**
 * 判定「是否可以算完成」。`verification` 缺省 = 不做验证核验；`actionTools` 缺省 = 不判动作。
 * `events` 应是**本轮**事件（装配方按 run 边界切）。
 */
export function inspectCompletion(input: {
  events: readonly SessionEvent[]
  goal: Goal | undefined
  planMode: boolean | undefined
  verification?: VerificationTools
  actionTools?: readonly string[]
  /** 「自述未验证」模式（缺省 `DEFAULT_UNVERIFIED_CLAIM_PATTERNS`）。 */
  claimPatterns?: readonly RegExp[]
  /** 拒绝熔断阈值（缺省见 denial.ts；测试可收紧）。 */
  denialLimits?: { maxConsecutive?: number; maxTotal?: number }
}): CompletionConditions {
  const goalActive = goalUnconfirmed(input.goal, input.planMode)
  let verificationMissing = false
  let unverifiedClaimed = false
  if (input.verification !== undefined) {
    const v = inspectVerification(input.events, input.verification)
    // blocked = 显式承认没干完 → 没有「完成」被声称，不要求验证（但 blocked 必须在**本轮**表态）
    verificationMissing = v.mutated && v.verifiedBy === undefined && !v.blocked
    // A2b-4：交付文本自述「未验证/未实测」，而本轮**一次成功通过的验证都没跑** → 免责变待办
    const claimed = claimsUnverified(lastAssistantTextOf(input.events), input.claimPatterns)
    // 结构化豁免：本轮登记过**有效**的「不可验证」声明 → 自述不再算未确认（且声明已入日志可审计）
    const exempted = input.verification.exemptionTool !== undefined
      && unverifiableDeclarations(input.events, input.verification.exemptionTool).length > 0
    unverifiedClaimed = claimed && !exempted
      && ranVerificationCommand(input.events, input.verification) === undefined
      && input.actionTools !== undefined
      && actionsPerformed(input.events, input.actionTools)
  }
  let independentMissing = false
  if (input.verification !== undefined && input.verification.requireIndependent === true && input.verification.verifyTool !== undefined) {
    const v = inspectVerification(input.events, input.verification)
    independentMissing = v.mutated && !v.blocked && !independentVerificationPassed(input.events, input.verification)
  }
  const denial = countDenials(input.events)
  const declared = declaredThisRun(input.events)
  const actionPerformed = input.actionTools !== undefined && actionsPerformed(input.events, input.actionTools)
  return {
    denialLoop: denialLoopActive(denial, input.denialLimits ?? {}),
    denial,
    goalActive,
    verificationMissing,
    declarationMissing: actionPerformed && !declared && input.planMode !== true,
    unverifiedClaimed,
    independentMissing,
  }
}

/** 未确认完成时写进返回文本的说明（与预算终止说明同层——调方要能看见「为什么停在这儿」）。 */
export function describeUnconfirmed(conditions: CompletionConditions, goal: Goal | undefined): string {
  const parts: string[] = []
  if (conditions.goalActive && goal) {
    parts.push(`目标「${goal.objective}」仍为 active（若已完成用 goal update status=completed 显式声明，若受阻用 status=blocked 说明卡点）`)
  } else if (conditions.declarationMissing) {
    parts.push('本轮执行了实际动作却没有显式声明完成（harness 已代为建立目标——完成请 goal update status=completed，受阻请 status=blocked）')
  }
  if (conditions.verificationMissing) {
    parts.push('改过文件但未检测到**成功通过**的可执行验证（请跑项目真实验证，如 npm test / npx vitest run / tsc --noEmit / npm run build）')
  }
  if (conditions.independentMissing) {
    parts.push(`改过文件但没有**独立验证**（${VERIFY_WORK} 的 verified 结论）——自验证只到命令模式匹配层面（请用 ${VERIFY_WORK} 起独立验证者对关键主张复检）`)
  }
  if (conditions.denialLoop) {
    parts.push(`本轮被拒绝 ${conditions.denial.total} 次（尾部连续 ${conditions.denial.consecutive} 次）→ 判定为**拒绝回环**而停止；最近一次拒绝：${conditions.denial.lastReason ?? '未记录'}`)
  }
  if (conditions.unverifiedClaimed) {
    parts.push(`交付文本自述「未验证/未实测」而本轮没跑过任何成功通过的验证，也没有登记结构化豁免（要么去跑一次；确实跑不了就用 ${DECLARE_UNVERIFIABLE} 写明是什么/分类/具体原因/试过什么——只在正文里含糊说一句不算）`)
  }
  return `（本轮结束时完成未被确认：${parts.join('；')}）`
}

export interface CompletionGuardConfig {
  /** 提醒后回到哪一步（默认 request）。 */
  next?: string
  /** 最多提醒次数（默认 2）；超限如实结束，不无限回环。 */
  maxNudges?: number
  /** 本轮起始 seq：只核验**本轮**的改动/验证/动作（不把历史轮次的账算到本轮）。缺省 0 = 全日志。 */
  fromSeq?: number
  /**
   * 验证核验的工具面（装配方注入）。缺省不核验——仅做目标契约（既有行为不变）。
   */
  verification?: VerificationTools
  /** 拒绝熔断阈值（缺省连续 3 / 累计 20；见 denial.ts）。 */
  denialLimits?: { maxConsecutive?: number; maxTotal?: number }
  /**
   * 非只读工具名（装配方按 registry 的 readOnly 元数据注入）。
   * 注入即启用「动作 → 必须显式声明完成」判据：**模型不 create goal 也绕不过契约**。
   */
  actionTools?: readonly string[]
}

/** harness 自动立目标时的 goalId（与 goal 工具的 g- 前缀区分开，便于审计来源）。 */
function autoGoalId(): string {
  return `g-auto-${Date.now().toString(36)}`
}

/**
 * 造一个 completion-guard step。计数在闭包内（per-run，与 recover-text-loop 同形）。
 */
export function createCompletionGuardStep(config: CompletionGuardConfig = {}): Step {
  const next = config.next ?? 'request'
  const maxNudges = config.maxNudges ?? DEFAULT_COMPLETION_NUDGES
  const fromSeq = config.fromSeq ?? 0
  let nudges = 0

  const windowOf = (log: EventLog): SessionEvent[] => log.snapshot().filter((e) => e.seq > fromSeq)
  const inspect = (log: EventLog): CompletionConditions =>
    inspectCompletion({
      events: windowOf(log),
      goal: log.state.goal,
      planMode: log.state.planMode,
      ...(config.verification ? { verification: config.verification } : {}),
      ...(config.actionTools ? { actionTools: config.actionTools } : {}),
      ...(config.denialLimits ? { denialLimits: config.denialLimits } : {}),
    })

  return {
    id: COMPLETION_GUARD_STEP_ID,
    run: async (_ctx, log: EventLog): Promise<StepOutcome> => {
      const events = windowOf(log)
      const conditions = inspect(log)
      if (!conditions.denialLoop && !conditions.goalActive && !conditions.verificationMissing && !conditions.declarationMissing && !conditions.unverifiedClaimed && !conditions.independentMissing) {
        const goal = log.state.goal
        const reason = goal === undefined
          ? 'no-goal'
          : log.state.planMode === true ? 'confirmed-planning' : `confirmed-${goal.status}`
        return { next: 'end', reason }
      }
      // 拒绝回环：**提醒已由循环中的 denial-guard 发过**（它能看到「正在打转」那一刻），
      // 这里不再重复提醒，直接如实止损（避免两处都提醒 → 一次打转发三条纠正）。
      if (conditions.denialLoop) return { next: 'end', reason: 'denial-loop-abandoned' }
      // 本轮动了手却没有可表态的目标（模型从未 create，或旧目标已终态）→ harness 代为建立。
      // 这是「不创建目标就绕过契约」的堵口：目标由 harness 从**已发生的动作**推出，不靠模型自觉。
      if (conditions.declarationMissing && activeGoal(log.state.goal) === undefined) {
        const sessionId = log.state.sessionId
        if (sessionId) {
          await log.append({
            sessionId,
            seq: log.snapshot().length + 1,
            ts: new Date().toISOString(),
            type: 'goal/set',
            goalId: autoGoalId(),
            objective: runObjective(events),
            status: 'active',
          })
        }
      }
      nudges += 1
      if (nudges > maxNudges) {
        // 提醒无效：如实结束（runner 据同一判据补 stopReason + 说明），不无限回环
        const verifyLike = conditions.independentMissing || conditions.verificationMissing || conditions.unverifiedClaimed
        const reason = primaryIssue(conditions) === 'denial-loop'
          ? 'denial-loop-abandoned' // 如实点名「不是干完了，是在撞拒绝」
          : verifyLike && !conditions.goalActive && !conditions.declarationMissing
            ? 'verification-abandoned'
            : 'incomplete-abandoned'
        return { next: 'end', reason }
      }
      // append user 纠正（[system 纠正] 前缀，与 recover-text-loop 同形）——下一轮 request 看到它
      const sessionId = log.state.sessionId
      if (sessionId) {
        await log.append({
          sessionId,
          seq: log.snapshot().length + 1,
          ts: new Date().toISOString(),
          type: 'message/user',
          content: `[system 纠正] ${nudgeText(conditions, log.state.goal)}`,
        })
      }
      return { next, reason: `${primaryIssue(conditions)}-nudged-${nudges}` }
    },
  }
}

/** 主因（用于 reason 标签；多条并存时按「验证 → 声明 → 目标」取最具体的一条）。 */
function primaryIssue(conditions: CompletionConditions): string {
  if (conditions.denialLoop) return 'denial-loop'
  if (conditions.independentMissing) return 'independent-verification-missing'
  if (conditions.verificationMissing) return 'verification-missing'
  if (conditions.unverifiedClaimed) return 'unverified-claimed'
  if (conditions.declarationMissing && !conditions.goalActive) return 'completion-undeclared'
  return 'goal-incomplete'
}

/** 提醒文本：点名缺什么 + 可执行的补救动作（模型据此自我修正，而非猜）。 */
function nudgeText(conditions: CompletionConditions, goal: Goal | undefined): string {
  const parts: string[] = []
  if (conditions.goalActive && goal) parts.push(`会话目标「${goal.objective}」仍为 active——你还没有显式宣布完成`)
  else if (conditions.declarationMissing) parts.push('本轮执行了实际动作，却没有显式声明完成')
  if (conditions.verificationMissing) parts.push('你改过文件，但之后没有**成功通过**的验证命令')
  if (conditions.independentMissing) parts.push('你改过文件，但只有**自验证**（跑过一条命令）而没有**独立验证**——模式匹配判断不了「这条测试是否覆盖了改动」')
  if (conditions.unverifiedClaimed) parts.push('你的回复自述了「未验证/未实测」，而本轮**一次成功通过的验证都没跑过**')
  const actions: string[] = []
  if (conditions.independentMissing) {
    actions.push(`用 ${VERIFY_WORK} 起独立验证者对关键主张做对抗性复检（独立会话、只读+shell、任务是证伪）`)
  }
  if (conditions.verificationMissing || conditions.unverifiedClaimed) {
    actions.push(`先运行项目真实的可执行验证（如 npm test / npx vitest run / tsc --noEmit / npm run build）并让它通过；确实跑不了（缺 key/无网络/无对照样本）就用 ${DECLARE_UNVERIFIABLE} 登记结构化豁免（what + category + why + attempted）——**只在正文里说一句「未验证」不算**`)
  }
  if (conditions.goalActive || conditions.declarationMissing) actions.push('然后用 goal update status=completed 显式声明完成（若无法推进：status=blocked 并说明卡点）')
  return `${parts.join('；')}。请${actions.join('，')}；否则不要结束。`
}
