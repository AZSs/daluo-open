/**
 * 改动页的纯呈现（旧页 `makeDiffPage` / `tpl-diff`）：头部一行路径 + `+a −b` 统计，正文是
 * unified diff 逐行 `.dline`，`data-role` 决定配色（`diffLineRole` 与旧页同一份）。
 */
import { Fragment, type ReactElement } from 'react'

import { DIFF_EMPTY_NOTE, diffCountsOf, diffLinesOf, diffStatText } from './git.ts'

export function DiffView({
  path,
  diff,
  failure,
  truncated,
  loading,
}: {
  path: string
  /** 服务端给的原样 diff 正文（空串 = 没有差异）。 */
  diff: string
  failure: string | null
  truncated: boolean
  /** 首屏/重取中（旧页 stat 先写「读取中…」、正文留空）。 */
  loading: boolean
}): ReactElement {
  const stat = failure !== null ? '' : loading ? '读取中…' : diff === '' ? '没有差异' : diffStatText(diffCountsOf(diff), truncated)
  return (
    <Fragment>
      <div className="dhead">
        <span className="dpath" title={path}>
          {path}
        </span>
        <span className="dstat">{stat}</span>
      </div>
      <pre className="dbody">
        {loading ? null : failure !== null ? (
          <span className="dline">{failure}</span>
        ) : diff === '' ? (
          <span className="dline">{DIFF_EMPTY_NOTE}</span>
        ) : (
          diffLinesOf(diff).map((line, index) => (
            <span key={index} className="dline" data-role={line.role}>
              {`${line.text}\n`}
            </span>
          ))
        )}
      </pre>
    </Fragment>
  )
}
