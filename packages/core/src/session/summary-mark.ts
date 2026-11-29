/**
 * 摘要消息的**前缀标记**（一处定义，两边引用）。
 *
 * 为什么单独一个文件：这个前缀有两个消费者，而它们互相 import 会形成环 ——
 * `fold.ts` 用它在投影里拼摘要消息，`compaction.ts` 用它在规则摘要里**识别上一条摘要**
 * （否则每压一次就多一层 `assistant: [前文摘要] assistant: [前文摘要] …`，2026-10-21 实测到三层）。
 * 放常量在这里，两边都单向依赖它，没有环。
 */

// 工具名走单一来源（结构门钉「工具名位置不得出现字面量」）——它与 fold/compaction 无依赖环。
import { SESSION_READ, SESSION_SEARCH } from '../agent/tools/names.ts'

/** 压缩摘要消息的文本前缀（`fold.ts` 投影时拼、`compaction.ts` 识别时剥）。 */
export const SUMMARY_PREFIX = '[前文摘要]'

/** 分支摘要消息的前缀（`session/lifecycle.ts` 的 fork 摘要，同一族标记）。 */
export const BRANCH_SUMMARY_PREFIX = '[分支摘要]'

/**
 * **压缩边界标记**（`P1-30` 的「尾巴可寻址」那半，2026-10-21）。
 *
 * 为什么需要：压缩后的投影只有 `[前文摘要] <正文>` —— 模型**不知道**折叠掉了多少、原文还在不在、
 * 该怎么找回。长会话里这会退化成两种坏行为：凭摘要猜（细节失真），或把早期结论当新问题重新探索
 * （`session_search` 的行为指引此前只说「跨会话」，模型不会想到本会话被折叠的部分也能搜）。
 *
 * **两个消费者**（同 `SUMMARY_PREFIX` 的形态）：`fold.ts` 拼进摘要消息（带条数）、
 * `compaction.ts` 的 `ruleSummary` 在并入旧摘要时**把这个标记及其后整段剥掉** ——
 * 不剥的话，每压一次摘要就多一句「折叠了 N 条」，噪音逐层累积。
 *
 * 为什么信息**从投影算**而不是落进事件（不新增字段）：N 只由「压缩前消息条数 − 事件里的 `keepMessages`」
 * 决定，seq 区间只由「被折掉那些投影消息的来源事件 seq」决定——两者都是 fold 的纯函数
 * ⇒ 老日志重放同样能得到，零迁移。
 */
export const FOLDED_NOTE_MARK = '〔压缩边界〕'

/** 被折叠消息对应的**日志事件 seq 区间**（`V-01`；fold 从投影消息的来源 seq 算，见 `fold.ts` 的 `折叠seq区间`）。 */
export interface FoldedSeqRange {
  /** 折叠起点（被折掉的最早一条消息的事件 seq）。 */
  from: number
  /** 折叠终点（被折掉的最晚一条消息的事件 seq）。 */
  to: number
}

/**
 * 压缩后模型看到的那一行指路（`fold.ts` 拼；N 是本次折叠掉的消息条数）。
 *
 * `V-01` 起带**事件 seq 区间**：`session_read` 本来就能按 `from_seq`/`to_seq` 读回原文，
 * 缺的只是「读哪一段」——不直接给区间，模型必须先 `session_search` 猜一个关键词才能直达。
 * 区间缺省（SDK 手搓的投影消息没有来源 seq）时退回不带坐标的措辞：宁可不给，也不给错。
 */
export function foldedNote(折叠条数: number, 区间?: FoldedSeqRange): string {
  if (区间 === undefined) {
    return `\n${FOLDED_NOTE_MARK}本次折叠了 ${折叠条数} 条消息（原文仍在本会话日志里）。`
      + `需要早期细节就检索回来 —— ${SESSION_SEARCH} 的检索面**包含本会话**（含工具输出）；`
      + `命中给出 file#seq 后，用 ${SESSION_READ} 按同一个 seq 读回原文。`
  }
  return `\n${FOLDED_NOTE_MARK}本次折叠了 ${折叠条数} 条消息（对应日志事件 seq ${区间.from}..${区间.to}，`
    + `原文仍在本会话日志里）。用 ${SESSION_READ} 的 from_seq=${区间.from} / to_seq=${区间.to} 读回原文`
    + `（一次有上限，超出按返回的续读点分页继续）；也可以先用 ${SESSION_SEARCH} 检索`
    + `（检索面**包含本会话**，含工具输出），命中给出 file#seq 后按 seq 定位。`
}
