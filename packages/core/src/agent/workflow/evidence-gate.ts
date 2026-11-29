/**
 * workflow node 交付证据门（spec/workflow.md 演进节「node 交付证据门」，G5-47）。
 *
 * **缺口**：node 的 `completed` 此前只代表「子代理那次 run 没抛错」——主控把改动派给子代理去做，
 * 主控自己没动过文件 ⇒ 完成门（`session/scheduler/steps/completion-guard.ts`）那条判据不触发
 * ⇒ **worker 的交付零门**。worker 回传的 `reply` 是自由文本，与「我干完了」之间没有可核验的差别。
 *
 * **做法**：证据不是 worker 自报的，是主控从 **worker 自己的会话日志**里机械提取的。
 * 本模块**不新写判据**——直接复用完成门的 `inspectVerification` / `lastMutatedFiles`
 * （「成功改动 → 最后一次需验证改动 → 其后是否有真通过的验证」），以及 `isGenuinePass`
 * 背后的三条轴（非 error + 无否定退出码 + 无假绿）。另写一份判据必然与完成门漂移。
 *
 * **为什么复用同一张表**：本门的判定等价于「那个子代理 run 自己的完成门会不会判
 * `verificationMissing`」——两条路读同一份事件、同一批工具名，结论必然一致，
 * 不会出现「子代理以为自己过了、主控却判它没过」这种两处口径打架的情形。
 *
 * **边界（如实记未覆盖，详见 spec 演进节）**：不做有界修复一轮（daluo 无 `WorkOrder` 那种
 * 可重派的任务书）、不做主控侧重跑验证、不做 GREEN/YELLOW/RED 归因交付门。
 */
import { inspectVerification, lastMutatedFiles, type VerificationTools } from '../../session/scheduler/steps/completion-guard.ts'
import type { SessionEvent } from '../../session/event/schema.ts'
import { BASH, EDIT, MULTIEDIT, WRITE_FILE } from '../tools/names.ts'

/**
 * 证据门的工具面。与主控侧 `verificationTools`（`agent/runner.ts`）取自**同一份常量表**
 * `agent/tools/names.ts`——工具名是 agent 层的事，session 层的完成门不认识它们（由装配方注入）。
 */
export const NODE_EVIDENCE_TOOLS: VerificationTools = {
  mutationTools: [WRITE_FILE, EDIT, MULTIEDIT],
  // 与主控侧同一套分界（`runner.ts` 的 verificationTools）：`.txt` 被**写出**时算交付物、要验证
  writeTools: [WRITE_FILE],
  bashTool: BASH,
}

/** 从一段 node 的会话事件里提取到的交付证据。 */
export interface NodeEvidence {
  /**
   * 读到的事件条数（`0` = 这次子 run **没留下任何证据**）。
   *
   * 为什么要它：`mutated === false` 同时覆盖「只读 node（探查/审阅）」与「日志一条都没有」两种实况，
   * 而后者可能是子 run 根本没跑、或日志写到了别处（主控读错路径）。不区分就会把「零证据」判成
   * `completed`——这正是 2026-11-29 审查抓到的 ⑥。
   */
  eventCount: number
  /** 证据来自哪份日志（错误文案里点名，便于主控自己去核）。 */
  logFile?: string
  /**
   * 子 run 的结束原因（`RunOutput.stopReason`，S11 边界①）：有任何非空 stopReason 都表示
   * 「不是正常完成」（预算/熔断/让出等待/计划提交）——不能当 completed。
   */
  stopReason?: string
  /**
   * 日志里是否有**实质事件**（message/user、message/assistant 或 tool/*）。真实子 run 一开始就落
   * `session/created`，所以「零事件」判断不到「启动了但什么都没干」；该字段补这一档。
   * 只算「用户消息/助手/工具」——`context/injected`、`plan/mode` 这类元事件不算干了活。
   */
  hasActivity: boolean
  /**
   * 事件里的 `sessionId` 与期望的 node 不符 ⇒ **读到的是别人的日志**（④ 撞名的下游症状）。
   *
   * 为什么要查：事件条数只能证明「有东西」，证明不了「是本 node 的东西」。撞名时子 run 会在
   * 前一个 node 的会话里续跑（`ensureSession` 返回历史 sessionId），证据门若只看 `mutated` 会
   * 跟着「更绿」。带期望值后，这种串会话会**响亮失败**而不是假绿。
   *
   * **覆盖方向（如实划界）**：本校验只覆盖「我读到了别人的日志」；**不**覆盖「别人把事件写进了我的
   * 日志」（那要靠文件名对原 id 单射，见 `nodeLogFileName`）。它依赖 `EventLog.append` 的写侧
   * sessionId 一致性 + 下面「全篇事件都查」的读侧检查；不是完整隔离。
   */
  sessionMismatch?: { expected: string; actual: string }
  /** node 是否改过**需要验证**的文件（成功改动；纯文档不算——缺口的对象是代码改动）。 */
  mutated: boolean
  /**
   * 最后一次需验证改动涉及的路径（理由文案要点名它）。
   * 不变式：`mutated === true` ⇒ 本数组非空（两者出自同一批成功改动事件）。
   */
  files: readonly string[]
  /** 最后一次改动**之后**真通过的验证命令（无则 undefined = 没验过或验了不算数）。 */
  verifiedBy?: string
  /**
   * 其后「`exit 0` 但自称零用例」的**假绿**运行条数（G5-48 / P0-04；无则 undefined）。
   * 只用来如实点名（理由要告诉主控「那条命令不算验证」），不参与判定——`inspectVerification`
   * 的 `verifiedBy` 已经由 `isGenuinePass` 拒掉了假绿。
   */
  falseGreenRuns?: number
}

/**
 * 从 **node 自己的会话日志**里机械提取交付证据（纯函数，只读事件序列；`seq` 递增即时间序）。
 *
 * 调用方传 `EventLog.restore(子日志).snapshot()` 与**那份日志的路径**（`RunOutput.logFile`——
 * 子 run 自报的落点，不是主控猜的路径；⑥ 修正）。
 */
export function inspectNodeEvidence(
  events: readonly SessionEvent[],
  logFile?: string,
  expectedSessionId?: string,
  stopReason?: string,
): NodeEvidence {
  const 核验 = inspectVerification(events, NODE_EVIDENCE_TOOLS)
  // **全篇查**，不只首条：截头/手改的日志可能首条恰好对、后续是别的会话
  //（`loadEventsDetailed` 只校验 schema/seq，不校验 sessionId 一致——一致性靠写侧 `EventLog.append`）。
  const 异session = expectedSessionId === undefined
    ? undefined
    : events.find((e) => e.sessionId !== expectedSessionId)
  const sessionMismatch = expectedSessionId !== undefined && 异session !== undefined
    ? { expected: expectedSessionId, actual: 异session.sessionId }
    : undefined
  return {
    eventCount: events.length,
    hasActivity: events.some((e) => e.type === 'message/user' || e.type === 'message/assistant' || e.type.startsWith('tool/')),
    ...(logFile === undefined ? {} : { logFile }),
    ...(stopReason === undefined ? {} : { stopReason }),
    ...(sessionMismatch === undefined ? {} : { sessionMismatch }),
    mutated: 核验.mutated,
    files: lastMutatedFiles(events, NODE_EVIDENCE_TOOLS),
    ...(核验.verifiedBy !== undefined ? { verifiedBy: 核验.verifiedBy } : {}),
    ...(核验.falseGreenRuns !== undefined ? { falseGreenRuns: 核验.falseGreenRuns } : {}),
  }
}

/** node 交付的三态判定（spec/workflow.md 演进节的判定表）。 */
export type NodeDeliveryVerdict =
  | { status: 'completed' }
  /** 缺证据：理由写明缺什么（主控据此自己决定要不要重派——本门不做修复）。 */
  | { status: 'failed'; reason: string }
  /** 取不到证据（日志零事件/读错路径）：与 failed 分开，供 UI 区分「没干好」与「没证据」。 */
  | { status: 'unverified'; reason: string }

/**
 * 三态判定：
 * | node 实况 | 判定 |
 * |---|---|
 * | **日志零事件**（没跑 / 写到了别处） | `unverified` —— 拒绝把「零证据」当只读交付；S11/D3 起与 failed 分开 |
 * | **没改过非文档文件**（只读活：探查/审阅/取数） | `completed` —— **不适用码门**（对齐上游 `worker-write-gate.ts:71-74`） |
 * | 改过 + 其后有真通过的验证 | `completed` |
 * | 改过 + 其后**没有**真通过的验证（含只跑出假绿） | `failed` —— 理由写明缺什么 + 怎么办 |
 *
 * 不消费 `inspectVerification` 的 `blocked`：node 跑在子代理会话里，而 `goal` 工具只在
 * 目标模式注册（`agent/runner.ts` 的 `if (goalMode)`），子 run 显式 `requireGoalCompletion: false`
 * ⇒ **node 日志里不可能出现 `goal/set status=blocked`**，那一条对 node 恒为假，留着是死分支。
 */
export function nodeDeliveryVerdict(evidence: NodeEvidence): NodeDeliveryVerdict {
  if (evidence.eventCount === 0) {
    // D3（S11）：取不到证据 ≠ 交付失败；单独判 unverified，由调度器按 fail-closed 级联 skipped。
    return {
      status: 'unverified',
      reason: `子会话日志没有任何事件（${evidence.logFile === undefined || evidence.logFile === '' ? '路径未知' : evidence.logFile}）——node 未真正执行，或日志写到了别处；拒绝把「零证据」当只读交付`,
    }
  }
  if (evidence.sessionMismatch !== undefined) {
    return {
      status: 'failed',
      reason: `读到的是别的会话的日志（期望 ${evidence.sessionMismatch.expected}，实际 ${evidence.sessionMismatch.actual}）——拒绝把别人的事件算成本 node 的证据`,
    }
  }
  // S11 边界①：只落会话骨架（session/created）⇒ 启动了但没真正干活，不能按「只读 node」放行
  if (!evidence.hasActivity) {
    return {
      status: 'unverified',
      reason: `子会话只落了会话骨架（session/created），没有 message/tool 事件——node 启动了但没真正干活；拒绝判 completed`,
    }
  }
  // S11 边界①：优雅停（预算/熔断/让出/计划提交/未知结果）都不是「正常完成」。
  // **例外 `verification-missing`**：它正是「改过但没验证」的完成门结论，交给下面的证据门判
  // failed（并带 failureKind=evidence-missing），不能降级成 unverified。
  if (evidence.stopReason !== undefined && evidence.stopReason !== 'verification-missing') {
    return {
      status: 'unverified',
      reason: `子 run 以 stopReason='${evidence.stopReason}' 结束（不是正常完成）——取不到完整交付；拒绝判 completed`,
    }
  }
  // 只读 node 不适用码门——否则「什么都验不了」的探索型 node 会被一律判死（上游同样 skip）
  if (!evidence.mutated) return { status: 'completed' }
  if (evidence.verifiedBy !== undefined) return { status: 'completed' }
  const 缺什么 = evidence.falseGreenRuns !== undefined && evidence.falseGreenRuns > 0
    ? `只跑出 ${evidence.falseGreenRuns} 条假绿（exit 0 但自称零用例），不算验证通过`
    : '没有成功通过的验证（如 npm test / npx vitest run / tsc --noEmit）'
  return {
    status: 'failed',
    reason: `改过非文档文件但${缺什么}（最后一次改动：${evidence.files.join(', ')}）`,
  }
}
