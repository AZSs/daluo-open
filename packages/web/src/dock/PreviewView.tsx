/**
 * 预览页的纯呈现（只画数据）：文件路径头 + 正文（纯文本 / markdown / 图片说明 / 二进制兜底）+
 * 「载入更多行」+ 分页状态行。正文与旧页同样的 `.fview` / `.fpath2` / `.fpdir` / `.fpname` /
 * `.ftext` / `.fline` / `.fnote` / `.ferr` 结构；markdown 走 `components/Markdown.tsx`
 * （与流里同一份渲染器，零 innerHTML）。
 */
import { Fragment, type ReactElement } from 'react'

import { Markdown } from '../components/Markdown.tsx'

import { IMAGE_PREVIEW_NOTE, previewLinesOf, splitPreviewPath, type PreviewMode } from './preview.ts'

export function PreviewView({
  path,
  text,
  mode,
  failure,
  status,
  canLoadMore,
  onLoadMore,
}: {
  path: string
  text: string
  mode: PreviewMode
  /** 已拼好的失败文案；null = 没失败。 */
  failure: string | null
  /** 分页状态行（含字节数 / 行号 / 末尾提示）；空串不画。 */
  status: string
  canLoadMore: boolean
  onLoadMore: () => void
}): ReactElement {
  const parts = splitPreviewPath(path)
  const softFailure = failure !== null && (mode === 'binary' || mode === 'too-large')
  const lines = previewLinesOf(text)
  // 「载入更多」失败时已读到的正文**留着**（旧页 ctx.text 不清，只在状态行报错）——
  // 只有首屏就失败（正文为空）才用错误行取代正文。
  const showFailureAlone = failure !== null && text === ''
  const body =
    mode === 'image' ? (
      <div className="fnote">{IMAGE_PREVIEW_NOTE}</div>
    ) : mode === 'markdown' ? (
      <Markdown text={text} />
    ) : (
      <pre className="ftext">
        {lines.map((line, index) => (
          <span key={index} className="fline">
            {`${line}\n`}
          </span>
        ))}
      </pre>
    )
  return (
    <div className="fview">
      <div className="fpath2" title={path}>
        {parts.dir === '' ? null : <span className="fpdir">{parts.dir}</span>}
        <span className="fpname">{parts.name}</span>
      </div>
      {showFailureAlone ? (
        softFailure ? (
          <div className="fnote">{failure}</div>
        ) : (
          <div className="ferr">{failure}</div>
        )
      ) : (
        <Fragment>
          {body}
          {failure === null ? null : <div className={softFailure ? 'fnote' : 'ferr'}>{failure}</div>}
        </Fragment>
      )}
      <button className="btn" type="button" hidden={!canLoadMore} onClick={onLoadMore}>
        载入更多行
      </button>
      {status === '' ? null : <div className="fnote">{status}</div>}
    </div>
  )
}
