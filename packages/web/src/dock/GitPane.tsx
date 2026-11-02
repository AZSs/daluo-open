/**
 * 变更面板容器：`GET /git` 一次取 `GitFacts`（分支 / 上游 / ahead/behind / 变更清单），
 * 刷新按钮重取同一条路（旧页 `.grefresh` 同款）。失败显示服务端原话；网络失败显示
 * `读不到 git 状态：…`（旧页同款，不带 code——这条不是文件读面）。
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'

import { getJson } from '../lib/api.ts'

import { failureText } from './errors.ts'
import { GitView } from './GitView.tsx'
import type { DockGitFacts } from './types.ts'

export function GitPane({ onOpenDiff }: { onOpenDiff: (path: string) => void }): ReactElement {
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

  return <GitView facts={facts} failure={failure} onRefresh={load} onOpenDiff={onOpenDiff} />
}
