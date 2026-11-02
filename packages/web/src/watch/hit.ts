/**
 * 「这条变更要动哪个视图」——**判断本身在 `core/watch.ts`**（逐字移植旧页 `watch-core`，
 * `packages/server/src/ui/page.js:6923-6955`；判据在 `packages/web/test/core/watch.test.ts`）。
 * 这里只做**类型化的门面**：把英文视图输入翻成模块里的中文键（`预览路径` / `目录`），
 * 让 dock 侧不直接背中文键、也不重复实现那三档规则。
 *
 * 规则复述（报告里引用它就够）：
 * ① 预览只有「就是你正看的这份」才直接判 `gone`；上层目录被删只报 `change`（`mv`/原子替换会先
 *    unlink 再 add，判死是误报）；
 * ② 目录只重取「变动直接落在它这一层」或「它就在变了的那棵子树里」的**已展开**层；
 * ③ `path === ''`（平台给不出名字）最保守：预览当可能变了、展开着的全重取。
 */
import { 变更命中 as changeHitRaw } from '../core/watch.ts'

import type { WatchEvent } from './types.ts'

export interface WatchView {
  /** 当前预览页的路径（没开预览就 `''`）。 */
  previewPath: string
  /** 当前文件树里**可见且展开**的层（含恒在的根 `''`；`tree.ts` 的 `expandedDirs`）。 */
  dirs: readonly string[]
}

export interface ChangeHit {
  /** `gone` = 可以立刻判死；`change` = 交回 `/file-version` 探针去问；`null` = 与预览无关。 */
  preview: 'gone' | 'change' | null
  /** 需要重取的已展开层（保持输入顺序；空数组 = 一层都不用动）。 */
  dirs: string[]
}

interface CoreView {
  预览路径: string
  目录: readonly string[]
}

const changeHitCore = changeHitRaw as (
  event: WatchEvent | null,
  view: CoreView | null,
) => { 预览: 'gone' | 'change' | null; 目录: string[] }

/** 一条变更 + 当前视图 → 要动的视图（输入不整也不炸：缺的按最保守的那档走）。 */
export function changeHit(
  event: WatchEvent | null | undefined,
  view: WatchView | null | undefined,
): ChangeHit {
  const coreView: CoreView | null =
    view === null || view === undefined
      ? null
      : { 预览路径: view.previewPath, 目录: view.dirs }
  const hit = changeHitCore(event ?? null, coreView)
  return { preview: hit.预览, dirs: hit.目录 }
}
