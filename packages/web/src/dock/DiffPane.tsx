/**
 * 改动页容器：`GET /git/diff?path=`（**按地址开**：同一路径复用同一枚标签，reveal 语义由
 * `core/dock.ts` 管）。服务端总是 200 + `{diff, truncated}`，空 diff 表示「已提交或二进制」；
 * 只有坏 path 等才抛错。
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'

import { getJson } from '../lib/api.ts'

import { DiffView } from './DiffView.tsx'
import { failureText } from './errors.ts'
import type { DockGitDiff } from './types.ts'

export function DiffPane({ path }: { path: string }): ReactElement {
  const [diff, setDiff] = useState('')
  const [truncated, setTruncated] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback((): void => {
    setLoading(true)
    setFailure(null)
    getJson<DockGitDiff>(`/git/diff?path=${encodeURIComponent(path)}`)
      .then((payload) => {
        setDiff(typeof payload.diff === 'string' ? payload.diff : '')
        setTruncated(payload.truncated === true)
        setFailure(null)
        setLoading(false)
      })
      .catch((error: unknown) => {
        setDiff('')
        setTruncated(false)
        setFailure(failureText('读不到', error, false))
        setLoading(false)
      })
  }, [path])

  useEffect(() => {
    load()
  }, [load])

  return <DiffView path={path} diff={diff} failure={failure} truncated={truncated} loading={loading} />
}
