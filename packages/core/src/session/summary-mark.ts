/**
 * 摘要消息的**前缀标记**（一处定义，两边引用）。
 *
 * 为什么单独一个文件：这个前缀有两个消费者，而它们互相 import 会形成环 ——
 * `fold.ts` 用它在投影里拼摘要消息，`compaction.ts` 用它在规则摘要里**识别上一条摘要**
 * （否则每压一次就多一层 `assistant: [前文摘要] assistant: [前文摘要] …`，2026-10-21 实测到三层）。
 * 放常量在这里，两边都单向依赖它，没有环。
 */

/** 压缩摘要消息的文本前缀（`fold.ts` 投影时拼、`compaction.ts` 识别时剥）。 */
export const SUMMARY_PREFIX = '[前文摘要]'

/** 分支摘要消息的前缀（`session/lifecycle.ts` 的 fork 摘要，同一族标记）。 */
export const BRANCH_SUMMARY_PREFIX = '[分支摘要]'
