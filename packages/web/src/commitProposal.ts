/**
 * **提交提议卡**（`D-24` 第三刀）。
 *
 * ## 为什么不是「一键提交」按钮
 *
 * 参照设计里那张卡是 `Commit the footer? [Yes, commit] [Show me first]` —— 它背后有一个
 * **带审批语义的提交端点**。我们**没有**（`packages/server/src` 里没有任何 git commit 端点），
 * 而为了一个按钮新增「静默提交工作区全部改动」的端点，是产品级决定，不该由界面这一刀顺手做掉。
 *
 * 所以这张卡走诚实的形态：
 * - **说清现状**（有 N 个改动、还没提交）；
 * - **把命令摊开给人看**（`git add -A && git commit -m "…"`）——不是黑箱；
 * - 动作只有「**复制命令**」与「**先看 diff**」，**没有一个按钮会真的提交**。
 *
 * ## 为什么 pure
 *
 * 卡片要不要出现、说什么话、命令长什么样，全部可判据；界面只负责画。
 */
import type { GitFacts } from './api.ts'

export interface 提交提议 {
  /** 是否该显示这张卡（没有改动就不显示，别在空工作区里劝人提交）。 */
  readonly 显示: boolean
  /** 一句话现状（给用户看，不许含糊）。 */
  readonly 现状: string
  /** 摊开的命令（`add` 只加已跟踪改动 + 未跟踪文件，不含忽略项）。 */
  readonly 命令: string
  /** 为什么我们不代你提交（写在卡上，省得以为是漏做）。 */
  readonly 说明: string
}

const 默认消息 = 'wip: 提交工作区改动'

/**
 * 生成提议。
 *
 * @param facts git 事实（`null` = 还没读到，此时**不显示**——不知道就别劝）
 * @param 消息 提交信息（缺省给一个诚实的占位，不用「update」这种空话）
 */
export function 提交提议(facts: GitFacts | null, 消息: string = 默认消息): 提交提议 {
  const 数 = facts?.changed.length ?? 0
  if (facts === null || !facts.isRepo || 数 === 0) {
    return { 显示: false, 现状: '', 命令: '', 说明: '' }
  }
  const 干净消息 = 消息.trim() === '' ? 默认消息 : 消息.trim()
  return {
    显示: true,
    现状: `${String(数)} 个改动还没提交（分支 ${facts.branch ?? 'HEAD'}）`,
    命令: `git add -A && git commit -m ${JSON.stringify(干净消息)}`,
    说明: '大罗不替你提交：命令给你，跑不跑由你决定（或在对话里让我来做，那会走审批）。',
  }
}
