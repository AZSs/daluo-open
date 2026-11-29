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
): NodeEvidence {
  const 核验 = inspectVerification(events, NODE_EVIDENCE_TOOLS)
  return {
    eventCount: events.length,
    ...(logFile === undefined ? {} : { logFile }),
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

/**
 * 三态判定：
 * | node 实况 | 判定 |
 * |---|---|
 * | **日志零事件**（没跑 / 写到了别处） | `failed` —— 拒绝把「零证据」当只读交付（⑥） |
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
    return {
      status: 'failed',
      reason: `子会话日志没有任何事件（${evidence.logFile ?? '路径未知'}）——node 未真正执行，或日志写到了别处；拒绝把「零证据」当只读交付`,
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
