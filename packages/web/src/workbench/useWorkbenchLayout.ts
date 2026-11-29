/**
 * 工作台布局的 React 宿主：状态 + 节流落盘 + 页面消失时强制 flush。
 *
 * **设计参考**：边界 flush 的时机（pagehide / beforeunload / 页面隐藏）照
 * `the-snowpear/omp-studio` v0.2.12 的 `apps/renderer/src/dock/store.ts` 写（照设计写，未复制源码）。
 *
 * 布局是 UI 偏好、可从本地偏好重建，属可丢弃派生态：**不进会话事件日志**，不参与
 * fold / snapshot / compaction（`spec/web-workbench-regions.md` 决策 5）。
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import { 创建布局存储 } from './layoutStore.ts'
import { 布局动作, 规范化 } from './regions/model.ts'
import { 读取布局 } from './regions/persist.ts'
import type { 布局, 布局动作 as 动作 } from './regions/types.ts'

export interface 工作台布局宿主 {
  readonly 布局: 布局
  readonly 派发: (动作: 动作) => void
  /** 立刻落盘（"设置 → 恢复默认"这类操作里用）。 */
  readonly 立即落盘: () => boolean
}

export function useWorkbenchLayout(选项: { readonly 锁定?: boolean } = {}): 工作台布局宿主 {
  const [布局, set布局] = useState<布局>(() => 规范化(读取布局()))
  const 锁定 = 选项.锁定 ?? false
  const 存储 = useRef<ReturnType<typeof 创建布局存储> | null>(null)
  if (存储.current === null) 存储.current = 创建布局存储()

  const 派发 = useCallback(
    (动作: 动作) => {
      set布局((上一个) => 布局动作(上一个, 动作, 锁定))
    },
    [锁定],
  )

  const 立即落盘 = useCallback(() => 存储.current?.立即落盘() ?? true, [])

  // 每次布局变化只记进待写槽；真正的写由存储的 200ms 窗口合并（AC-16）。
  useEffect(() => {
    存储.current?.保存(布局)
  }, [布局])

  useEffect(() => {
    const 冲 = (): void => {
      存储.current?.立即落盘()
    }
    const 可见性 = (): void => {
      if (globalThis.document?.visibilityState === 'hidden') 冲()
    }
    globalThis.addEventListener('pagehide', 冲)
    globalThis.addEventListener('beforeunload', 冲)
    globalThis.document?.addEventListener('visibilitychange', 可见性)
    return () => {
      globalThis.removeEventListener('pagehide', 冲)
      globalThis.removeEventListener('beforeunload', 冲)
      globalThis.document?.removeEventListener('visibilitychange', 可见性)
      存储.current?.释放()
    }
  }, [])

  return { 布局, 派发, 立即落盘 }
}
