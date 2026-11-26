/**
 * **REPL 的会话级 vm 状态**（`R-01`，`spec/repl-tool.md` 决策 8）。
 *
 * 脚本变量要能跨**调用**存活，而每次 run 都是新的工具注册表 ⇒ 只能放在**进程内**、按**会话 id** 分。
 *
 * 三条纪律（都是 spec 里写死的）：
 * 1. **不能挂在 `assembleTools` 的共享对象上**：那是进程级一份，server 一个进程跑多个会话 ⇒ 那等于
 *    跨会话变量泄漏（A 的变量在 B 里能读到）。
 * 2. **有界淘汰**（仿 `file-gate` 的 64）：长跑进程不该把每个会话的 vm 永久留在内存里。
 * 3. **进程内状态**：进程死即灭、不进日志、不参与 fold——已登记在 `spec/in-process-state.md`；
 *    `--resume` 之后变量必然丢失，由工具**如实报错**（不是静默 `undefined`）。
 */

/** 一个会话的脚本上下文。`state` 是脚本里跨调用可见的那个对象（`var`/`let` 不跨调用）。 */
export interface ReplContext {
  state: Record<string, unknown>
  /** 已被淘汰/重置（`--resume` 或淘汰后第一次调用要报错）。 */
  resetReason?: string
}

/** 最多保留多少个会话的 vm（超出淘汰最久未用的）。 */
export const MAX_REPL_SESSIONS = 64

const 表 = new Map<string, ReplContext>()

/** 取（或建）会话上下文；超出上限时淘汰最久未用的。 */
export function replContextFor(sessionId: string): ReplContext {
  const 已有 = 表.get(sessionId)
  if (已有 !== undefined) {
    // 命中即刷新 LRU 序（Map 保插入序 ⇒ 删了再塞等于移到末尾）
    表.delete(sessionId)
    表.set(sessionId, 已有)
    return 已有
  }
  const 新: ReplContext = { state: {} }
  表.set(sessionId, 新)
  while (表.size > MAX_REPL_SESSIONS) {
    const 最旧 = 表.keys().next().value
    if (最旧 === undefined || 最旧 === sessionId) break
    表.delete(最旧)
  }
  return 新
}

/** 会话结束/删除时清掉（server 的删除路由、以及测试隔离）。 */
export function 释放Repl会话(sessionId: string): void {
  表.delete(sessionId)
}

/** 测试用：清空（生产不调用）。 */
export function 重置全部Repl会话(): void {
  表.clear()
}

/** 当前保留的会话数（判据用；生产不调用）。 */
export function repl会话数(): number {
  return 表.size
}

/** 被判据/工具用来区分「这个会话的 vm 还在不在」。 */
export function 有Repl会话(sessionId: string): boolean {
  return 表.has(sessionId)
}
