/**
 * 变更面板容器：`GET /git` 一次取 `GitFacts`（分支 / 上游 / ahead/behind / 变更清单），
 * 刷新按钮重取同一条路（旧页 `.grefresh` 同款）。失败显示服务端原话；网络失败显示
 * `读不到 git 状态：…`（旧页同款，不带 code——这条不是文件读面）。
 *
 * **`/watch` 驱动的重取**（`spec/file-watch.md` 呈现侧）：任何变更都可能动 git 状态（`git checkout`
 * 换分支就是一次 `change`），旧页对新页里每个 git 页都排一次重取，并且**固定窗口 600ms 合并**
 * （`scheduleGitReload`，`page.js:2272-2281`：一次保存能带出好几条变更，重取一次就够）。
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'

import { getJson } from '../lib/api.ts'
import { createCoalescedBatch, type CoalescedBatch } from '../watch/timers.ts'
import type { WatchSubscribe } from '../watch/types.ts'

import { failureText } from './errors.ts'
import { GitView } from './GitView.tsx'
import type { DockGitFacts } from './types.ts'

/** git 重取的合并窗口（旧页 `setTimeout(..., 600)`，`page.js:2280`）。 */
const GIT_RELOAD_WINDOW_MS = 600

export function GitPane({
  onOpenDiff,
  watchSubscribe,
}: {
  onOpenDiff: (path: string) => void
  watchSubscribe: WatchSubscribe | null
}): ReactElement {
  const [facts, setFacts] = useState<DockGitFacts | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  const load = useCallback((): void => {
    // 刷新时先回到「读取中…」（旧页 loadGit 开头就清分支、清列表）——不把旧结果当新结果摆着。
    setFacts(null)
    setFailure(null)
    getJson<DockGitFacts>('/git')
      .then((payload) => {
        setFacts(payload)
        setFailure(null)
      })
      .catch((error: unknown) => {
        setFacts(null)
        setFailure(failureText('读不到 git 状态', error, false))
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // 变更合并器：`run` 里要跑**当前**的 load（换成新函数后不许还跑旧闭包）。
  const loadRef = useRef(load)
  loadRef.current = load
  const batchRef = useRef<CoalescedBatch<string> | null>(null)
  let batch = batchRef.current
  if (batch === null) {
    batch = createCoalescedBatch<string>({
      windowMs: GIT_RELOAD_WINDOW_MS,
      run: () => {
        loadRef.current()
      },
    })
    batchRef.current = batch
  }

  useEffect(() => {
    if (watchSubscribe === null) return undefined
    const off = watchSubscribe(() => {
      // 挂着的 git 页收到任何变更都排一次重取（旧页 `变更落到视图` 里 `scheduleGitReload(made)`）。
      batch.push('git')
    })
    return () => {
      off()
      batch.cancel()
    }
  }, [watchSubscribe, batch])

  return <GitView facts={facts} failure={failure} onRefresh={load} onOpenDiff={onOpenDiff} />
}
