/**
 * 布局落盘：**200ms 节流合并 + 页面消失时强制 flush**。
 *
 * **设计参考**：批处理与边界 flush 的做法照 `the-snowpear/omp-studio` v0.2.12 的
 * `apps/renderer/src/dock/store.ts`（`PERSIST_DELAY` / `pagehide` / `beforeunload` / 页面隐藏）
 * 写（照设计写，未复制源码）。
 *
 * 为什么必须节流：拖区域分隔条时每帧都会产生新布局，逐帧 `JSON.stringify` 整棵树再写
 * localStorage 既卡又无意义；只有最后一次才算数。
 *
 * 为什么必须 flush：浏览器关页/切走时不保证再跑定时器，不 flush 就丢掉最后一次改动。
 *
 * 这里只做**可测的纯逻辑**（注入定时器与落盘函数），浏览器事件绑定在 `useWorkbenchLayout.ts`。
 */

import { 保存布局 } from './regions/persist.ts'
import type { 布局 } from './regions/types.ts'

export const 落盘延迟ms = 200

export interface 定时器 {
  setTimeout(回调: () => void, 毫秒: number): unknown
  clearTimeout(句柄: unknown): void
}

const 真定时器: 定时器 = {
  setTimeout: (回调, 毫秒) => globalThis.setTimeout(回调, 毫秒),
  clearTimeout: (句柄) => {
    globalThis.clearTimeout(句柄 as ReturnType<typeof setTimeout>)
  },
}

export interface 布局存储 {
  /** 记下最新布局；200ms 内多次调用只落盘一次，且落的是最后一次。 */
  保存(布局: 布局): void
  /** 立刻落盘（清掉待写）。没有待写时返回 true 且不写。 */
  立即落盘(): boolean
  /** 还有没落盘的改动吗（测试与"未保存"提示用）。 */
  待写(): boolean
  /** 释放：先 flush 再清定时器。 */
  释放(): void
}

export interface 布局存储选项 {
  readonly 延迟?: number
  readonly 定时器?: 定时器
  /** 落盘实现；默认写 localStorage（失败返回 false，不抛）。 */
  readonly 落盘?: (布局: 布局) => boolean
}

export function 创建布局存储(选项: 布局存储选项 = {}): 布局存储 {
  const 延迟 = 选项.延迟 ?? 落盘延迟ms
  const 定时器 = 选项.定时器 ?? 真定时器
  const 落盘 = 选项.落盘 ?? ((布局: 布局): boolean => 保存布局(布局))
  let 待写布局: 布局 | null = null
  let 句柄: unknown = null

  const 清定时 = (): void => {
    if (句柄 === null) return
    定时器.clearTimeout(句柄)
    句柄 = null
  }

  const 写掉 = (): boolean => {
    if (待写布局 === null) return true
    const 布局 = 待写布局
    待写布局 = null
    try {
      return 落盘(布局)
    } catch {
      return false
    }
  }

  return {
    保存(布局: 布局): void {
      待写布局 = 布局
      // 已有定时器就不重置：200ms 窗口从第一次改动开始算，避免连续拖动把落盘无期限推后。
      if (句柄 !== null) return
      句柄 = 定时器.setTimeout(() => {
        句柄 = null
        写掉()
      }, 延迟)
    },
    立即落盘(): boolean {
      清定时()
      return 写掉()
    },
    待写: () => 待写布局 !== null,
    释放(): void {
      清定时()
      写掉()
    },
  }
}
