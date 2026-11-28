/**
 * **工具调用的显示状态**（`D-29`，`U-33` P1-1 修正）——区分「这一条**此刻**在跑」与
 * 「进程没了、这条调用永远不会回」。
 *
 * ## 真实现场
 *
 * 重启软件后，会话最后一条是 `tool/intent` 而**没有 `tool/result`**（进程被杀在工具半路）。
 * 界面照 `state === 'running'` 渲染成「进行中」⇒ **永远转下去**，用户看到的是"发了没反应"。
 *
 * ## 判定粒度 = **每调用**（这是修过的错）
 *
 * 第一版用**会话级** `busy`（"这个会话此刻有没有一轮在跑"）去判每一条工具行。反例：
 * 第一轮留下悬挂 `tool/intent`，第二轮在跑时 `busy=true` ⇒ **旧行被重新显示成「进行中」**，
 * 第二轮结束又跳回「中断」。所以判据必须落在 `toolCallId` 上：
 *
 * - 服务端 `/running` 交付「此刻在跑的 toolCallId 集合」+ 该快照的日志 **seq 水位**；
 * - 集合里有这条 ⇒ 进行中；
 * - 集合里没有、但这条调用出现在**水位之后** ⇒ 是轮询快照之后才起的调用（只可能是当前这一轮），
 *   乐观按进行中——否则每次工具刚开始都会闪一下「中断」；
 * - 其余（水位之前的悬挂调用、会话没在跑）⇒ **中断**。
 *
 * 集合是**进程内运行态**（进程死即灭）：重启后集合为空、水位 = 日志末尾 ⇒ 旧悬挂调用如实显示中断。
 */
export type 工具显示态 = 'ok' | 'err' | 'running' | 'interrupted'

/** 服务端 `/running` 的一次快照（页面按它逐条判定，不用会话级布尔顶替）。 */
export interface 运行快照 {
  /** 这个会话此刻有一轮在跑吗（`/running` 的 `running`）。 */
  readonly 会话在跑: boolean
  /** 此刻在跑的 `toolCallId` 集合（`/running` 的 `toolCallIds`）。 */
  readonly 在跑调用: ReadonlySet<string>
  /**
   * 这份集合对应的日志 seq 水位（`/running` 的 `seq`）。**缺省 = 服务端没给**（老服务端/无活日志）：
   * 那就只认集合，不乐观放行——宁可短暂显示「中断」也不把旧悬挂调用说成在跑。
   */
  readonly 水位?: number
}

/**
 * 这一条调用**此刻**还在跑吗。
 *
 * @param toolCallId 调用的稳定 id（`tool-call` 块与 `tool/intent/tool/result` 同一个键）
 * @param 调用seq 承载这条 `tool-call` 的 `message/assistant` 事件的 seq
 * @param 快照 服务端 `/running` 快照
 */
export function 这一条在跑(toolCallId: string, 调用seq: number, 快照: 运行快照): boolean {
  if (!快照.会话在跑) return false
  if (快照.在跑调用.has(toolCallId)) return true
  // 快照之后才出现的调用 = 当前这一轮刚起的（日志 append-only，旧轮调用不可能"后来才出现"）
  return 快照.水位 !== undefined && 调用seq > 快照.水位
}

export function 显示态(state: 'running' | 'done' | 'error', 在跑: boolean): 工具显示态 {
  if (state === 'running') return 在跑 ? 'running' : 'interrupted'
  if (state === 'error') return 'err'
  return 'ok'
}

/** 状态文案（界面与测试共用一处，避免两处各写一套中文）。 */
export function 状态文案(态: 工具显示态): string {
  switch (态) {
    case 'ok': return '完成'
    case 'err': return '失败'
    case 'running': return '进行中'
    case 'interrupted': return '中断'
  }
}
