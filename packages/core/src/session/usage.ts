/**
 * usage 聚合（读侧原语，spec/session-event.md 演进节）。
 *
 * `message/assistant.usage` 是**记录事实**（provider 回什么记什么，未回则不写）；
 * 本函数从事件序列**重算**总量——与「真相在日志、派生可重算」一致，不另存任何快照。
 *
 * 用途：`daluo usage` 命令、批阅报告、将来的成本看板（定价表仍未引入，见 spec/budget.md）。
 * **缺 usage 的 assistant 不计入**（`requests` 与 `withUsage` 分开报：前者是轮数，后者是有账的轮数）。
 */
import type { SessionEvent } from './event/schema.ts'

export interface UsageTotals {
  /** assistant 轮数（含无 usage 的）。 */
  requests: number
  /** 其中**带回 usage** 的轮数——`requests !== withUsage` 说明有轮次没有账（流式缺末块 usage 等）。 */
  withUsage: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** 缓存命中 token 合计；**一轮都没报 → undefined**（不伪造 0：否则「缺数据」会被算成 0% 命中）。 */
  cachedTokens?: number
  /** 思维链 token 合计；同上，一轮都没报 → undefined。 */
  reasoningTokens?: number
}

export function sumUsage(events: readonly SessionEvent[]): UsageTotals {
  const totals: UsageTotals = { requests: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  for (const e of events) {
    if (e.type !== 'message/assistant') continue
    totals.requests += 1
    if (!e.usage) continue
    totals.withUsage += 1
    totals.promptTokens += e.usage.promptTokens
    totals.completionTokens += e.usage.completionTokens
    if (e.usage.cachedTokens !== undefined) totals.cachedTokens = (totals.cachedTokens ?? 0) + e.usage.cachedTokens
    if (e.usage.reasoningTokens !== undefined) totals.reasoningTokens = (totals.reasoningTokens ?? 0) + e.usage.reasoningTokens
  }
  totals.totalTokens = totals.promptTokens + totals.completionTokens
  return totals
}

/**
 * **旁路 LLM 调用**的 token 账（`P1-39` 步一，2026-10-21）。
 *
 * 为什么必须与 `UsageTotals` **分成两个口径**：`UsageTotals.requests` 的语义是「对话轮」
 * （分母用于命中率与「平均每轮成本」）。把记忆提取这类旁路调用并进去，会让那个分母失真
 * —— 「本题一次/累加/估算必须分字段」是同一条纪律。
 *
 * 为什么它此前根本不存在：`sumUsage` 只消费 `message/assistant.usage`，而提取是 turn 边界的
 * **自己的一次请求**（`[{role:'user', content: 拍平的整个会话}]`），它的账落在 `memory/extract.usage`
 * 上 —— 于是唯一的账单出口系统性少算这笔。同族的 `verify/verdict` 早就带 usage。
 *
 * 当前来源两处（`memory/extract`、`compaction/summary`）；新增旁路调用时**在 `旁路事件` 里登记**，别另起聚合。
 * 注意登记面只解决**用量**：`compaction/summary` 的 `usage` 只在 LLM 摘要成功时才有（规则兜底 / 显式摘要不带）。
 *
 * **这里只放「账」**：这次调用花了多少 token、有没有拿到账。**结果好没好**是另一个口径
 * （`ExtractResultTotals`）——混进同一个结构，读者分不清「4 次调用」与「4 次里有产出的次数」。
 * 两个口径的**分母也不同**（`calls` 含 `compaction/summary`，结果分档只数 `memory/extract`），
 * 所以「五档之和 = `calls`」只在纯提取的事件集上成立——判据里钉的是「= `memory/extract` 次数」。
 */
export interface SideCallTotals {
  /** 旁路调用次数（含没拿到 usage 的那些）。 */
  calls: number
  /** 其中**带回 usage** 的次数——`calls !== withUsage` 说明有调用没账。 */
  withUsage: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** 一次都没报 → undefined（不伪造 0）。 */
  cachedTokens?: number
}

/** 落在事件上的**旁路调用账**来源（一处登记；扩展时只加这里）。 */
const 旁路事件 = ['memory/extract', 'compaction/summary'] as const

export function sumSideCalls(events: readonly SessionEvent[]): SideCallTotals {
  const totals: SideCallTotals = { calls: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  for (const e of events) {
    if (!(旁路事件 as readonly string[]).includes(e.type)) continue
    const usage = 'usage' in e ? e.usage : undefined
    totals.calls += 1
    if (usage === undefined) continue
    totals.withUsage += 1
    totals.promptTokens += usage.promptTokens
    totals.completionTokens += usage.completionTokens
    if (usage.cachedTokens !== undefined) totals.cachedTokens = (totals.cachedTokens ?? 0) + usage.cachedTokens
  }
  totals.totalTokens = totals.promptTokens + totals.completionTokens
  return totals
}

/**
 * 旁路调用**结果**的分档（2026-10-23，`spec/a4-memory.md` 演进「三种空结果」）。
 *
 * 为什么必须分档：`memory/extract` 的「候选为空」曾是**一个值**，背后却是四种不同的事——
 * ①模型合法地答了空数组（prompt 明写「没有值得记住的就输出 []」）；②输出解析不出来；
 * ③数组非空但每项都不合 schema；④过闸全拒（判完了，只是没留）。写侧此前把它们压成两个标志位，
 * 而 `failedClosed` 是由「候选为空」**推出来**的 ⇒ 85 份真日志 74 次提取里 17 次（23%）记成「解析失败」，
 * 拿真端点探 14 次 **0 次**解析失败。一个报着不存在故障的诊断字段，比没有它更坏：
 * 读的人会去查一个没有的问题。
 *
 * 五档互斥（判定顺序见 `sumExtractResults`），**之和 + `unlabeled` = 事件集里 `memory/extract` 的次数**。
 * 不是 `sumSideCalls().calls`——那个分母还含 `compaction/summary`（2026-10-31 起登记为旁路），
 * 两个口径的分母不同，判据里各钉一条。
 */
export interface ExtractResultTotals {
  /** 过闸后真有产出（`admitted` 非空）。 */
  admitted: number
  /** 判完都拒了（`admitted` 空、`rejected` 非空）——闸在工作，不是故障。 */
  allRejected: number
  /** 模型**合法地**答了 `[]`（事件带 `emptyResult`）。 */
  empty: number
  /** 输出真用不了（事件带 `failedClosed`）。**老日志里这一档还混着历史空数组**——那时没有 `emptyResult`，分不开。 */
  unusable: number
  /**
   * 调用**自己抛错**（网络/HTTP/超时，事件带 `error`）。
   *
   * **为什么要从「没账」里拆出来**：`memory/extract` 的字段都是可选的，于是「这次没账」有三种原因——
   * ①日志写这行字时**字段还不存在**（早于 `P1-39` 步一）；②provider 回了内容没回 usage；③调用抛错。
   * 只有③在日志里可判、也只有③可行动。85 份真日志 68 次没账：65 次是①、3 次是③
   * ——一律报成「没拿到 usage」，读的人会去查 provider。
   */
  errored: number
  /** 既没产出、也没任何标志位的（老日志/字段不一致）。**照实报，不并进任何一档**。 */
  unlabeled: number
}

export function sumExtractResults(events: readonly SessionEvent[]): ExtractResultTotals {
  const t: ExtractResultTotals = { admitted: 0, allRejected: 0, empty: 0, unusable: 0, errored: 0, unlabeled: 0 }
  for (const e of events) {
    if (e.type !== 'memory/extract') continue
    // 顺序即优先级：抛错（**连输出都没有**）> 输出用不了 > 模型判无内容 > 有产出 > 判完都拒了。
    // 前两个是「这一轮没得到可用候选」的两种病，后两个是正常结论——档位从「故障」排到「正常」。
    if (e.error !== undefined) t.errored += 1
    else if (e.failedClosed === true) t.unusable += 1
    else if (e.emptyResult === true) t.empty += 1
    else if (e.admitted.length > 0) t.admitted += 1
    else if (e.rejected.length > 0) t.allRejected += 1
    else t.unlabeled += 1
  }
  return t
}
