/**
 * **每调用**的工具运行态（`D-29` 修正）：`/running` 交付「此刻在跑的 toolCallId 集合」，
 * 页面据此逐条判定「进行中 / 中断」。
 *
 * ## 为什么不是会话级布尔
 *
 * 旧实现把「这个会话此刻有没有一轮在跑」当成**每一条**工具行的状态依据。反例（对抗审查 `U-33` P1-1）：
 * 同一会话第一轮留下悬挂 `tool/intent`（进程被杀，永远不回 result），第二轮在跑时
 * `busy=true` ⇒ **那条旧调用被重新显示成「进行中」**，第二轮结束又跳回「中断」。
 * 「这一条调用还在跑吗」只能按 `toolCallId` 答。
 *
 * ## 为什么是进程内运行态（原则 1 的豁免）
 *
 * 集合来自 `RunInput.onToolCall/onToolResult` 回调，进程死即灭、**不进日志**：它答的是
 * 「**此刻**这一条还在执行吗」，不是会话领域态。进程重启后集合为空 ⇒ 旧悬挂调用如实显示
 * 「中断」（正是 `D-29` 要的口径）。
 *
 * ## 只收主代理
 *
 * 子代理 / 验证者 / 团队成员的调用经同一条回调冒上来（`agent` 非空），但它们的事件写在**别的会话日志**
 * 里，不属于本会话 thread 的任何一行。收进来只会让 `/running` 多出无主 id（页面永远匹配不到），
 * 还会让「本会话在跑几条」失真——所以这里只收无归属的调用。
 */

export interface 工具运行登记 {
  /** 工具**开始执行**（含等待确认/早退分支——那也算「这次调用发生过了」）。 */
  started(logFile: string, toolCallId: string): void
  /** 工具结束（成功/失败/被拒都算）。 */
  finished(logFile: string, toolCallId: string): void
  /** 主循环结束、只剩 turn 边界段（记忆提取/上下文上报）——`run` 的 `onPhase('post')` 调它。 */
  markPost(logFile: string): void
  /** 这个会话此刻是否在**收尾段**（post）。 */
  post(logFile: string): boolean
  /** 这一轮收尾：整表清掉（**只清本会话**，并发会话互不影响）。 */
  clear(logFile: string): void
  /** 此刻在跑的调用 id（按开始顺序；用于 `/running` 的交付）。 */
  running(logFile: string): readonly string[]
  /** 快照（按会话）：关闭路径遍历用——**不是**真相，只是进程内登记。 */
  entries(): readonly (readonly [string, readonly string[]])[]
}

export class ToolActivity implements 工具运行登记 {
  private readonly 表 = new Map<string, Set<string>>()
  private readonly post表 = new Set<string>()

  started(logFile: string, toolCallId: string): void {
    const 集 = this.表.get(logFile)
    if (集 === undefined) this.表.set(logFile, new Set([toolCallId]))
    else 集.add(toolCallId)
  }

  finished(logFile: string, toolCallId: string): void {
    const 集 = this.表.get(logFile)
    if (集 === undefined) return
    集.delete(toolCallId)
    if (集.size === 0) this.表.delete(logFile)
  }

  markPost(logFile: string): void {
    this.post表.add(logFile)
  }

  post(logFile: string): boolean {
    return this.post表.has(logFile)
  }

  clear(logFile: string): void {
    this.表.delete(logFile)
    this.post表.delete(logFile)
  }

  running(logFile: string): readonly string[] {
    return [...(this.表.get(logFile) ?? [])]
  }

  entries(): readonly (readonly [string, readonly string[]])[] {
    return [...this.表].map(([file, 集]) => [file, [...集]] as const)
  }
}


/** 运行阶段的封闭集合（`/running` 的 `phase`；界面据此画「收尾中」而不是靠猜）。 */
export type 运行阶段 = 'model' | 'tools' | 'post'

/**
 * 由三份进程内事实算阶段（纯函数，判据直接喂）：
 * - 会话没在跑 ⇒ `undefined`（不发阶段，页面不拿旧值当现在）；
 * - post（主循环已结束、只剩边界段）⇒ `'post'`；
 * - 有在跑的工具 ⇒ `'tools'`；否则 `'model'`（等模型/流式中）。
 */
export function 运行阶段(会话在跑: boolean, 在跑工具数: number, post: boolean): 运行阶段 | undefined {
  if (!会话在跑) return undefined
  if (post) return 'post'
  return 在跑工具数 > 0 ? 'tools' : 'model'
}
