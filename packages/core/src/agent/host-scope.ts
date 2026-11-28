/**
 * **进程内「当前 host」的作用域**（`D-18` 多窗口）。
 *
 * ## 为什么需要它
 *
 * 一个桌面进程里可以**同时**有几个 host（每窗口一份）。后台任务、命令流这些登记是**进程级**的，
 * 于是「关掉窗口 A 会把窗口 B 正在跑的长任务杀掉」（实测过：20s 任务在 `A.close()` 后变 `stopped`）。
 * 修法是**给任务记归属**，收尾只停自己的。归属得从"谁在跑这段代码"里取得。
 *
 * ## 为什么用 `AsyncLocalStorage`，而不是模块级变量
 *
 * 几个 host 的请求是**并发**的（同一事件循环里交替执行）。模块级 `let 当前host` 会在 await 之间被
 * 另一个 host 覆盖 ⇒ 任务被记到别人名下（而这种错**只在并发时出现**，单测很难撞到）。
 * `AsyncLocalStorage` 的作用域跟着**异步调用链**走，天然不被并发串味。
 *
 * ## 边界
 *
 * 它只承载「归属」这一个身份，不承载任何**状态**（不是缓存的藏身处）。
 * 没设作用域时 `currentHost()` 返回 `undefined` —— 单 host 场景（CLI / 单窗口）行为与从前逐字一致。
 */
import { AsyncLocalStorage } from 'node:async_hooks'

const 存储 = new AsyncLocalStorage<string>()

/** 在这一段（同步 + 其后续异步链）里，所有登记都归 `owner`。 */
export function runAsHost<T>(owner: string, fn: () => T): T {
  return 存储.run(owner, fn)
}

/** 当前归属；没有作用域时 `undefined`（单 host 场景）。 */
export function currentHost(): string | undefined {
  return 存储.getStore()
}
