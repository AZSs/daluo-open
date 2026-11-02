/**
 * 预览页容器（旧页 `makePreviewPage` / `openFile`）：**一枚标签一份状态**——地址、已读文本、
 * 读到第几行、字节数都在组件里，切标签不重取（隐藏而不是卸载）。
 *
 * 加载唯一入口是本组件的 `load(offset)`：首屏 offset=1，「载入更多」按 `offset + lines` 续读。
 * 迟到的旧响应按递增序号丢弃（旧页 `ctx.seq`：换预览对象后不画旧文件的内容）。
 * 图片档不发请求（服务端没有字节端点，见 `preview.ts` 文件头），直接出说明。
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'

import { getJson } from '../lib/api.ts'

import { PreviewView } from './PreviewView.tsx'
import {
  canLoadMore,
  mergePreviewText,
  nextOffsetOf,
  normalizePage,
  previewFailureOf,
  previewModeOf,
  previewStatusOf,
  type PreviewFailure,
  type PreviewPageLike,
} from './preview.ts'
import type { DockFilePage } from './types.ts'

export function PreviewPane({ path }: { path: string }): ReactElement {
  const [text, setText] = useState('')
  const [page, setPage] = useState<PreviewPageLike | null>(null)
  const [failure, setFailure] = useState<PreviewFailure | null>(null)
  const seq = useRef(0)

  const load = useCallback(
    (offset: number): void => {
      const my = seq.current + 1
      seq.current = my
      getJson<DockFilePage>(`/file?path=${encodeURIComponent(path)}&offset=${offset}`)
        .then((raw) => {
          if (my !== seq.current) return
          const chunk = typeof raw.text === 'string' ? raw.text : ''
          setText((prev) => (offset <= 1 ? chunk : mergePreviewText(prev, chunk)))
          setPage(normalizePage(raw))
          setFailure(null)
        })
        .catch((error: unknown) => {
          if (my !== seq.current) return
          setFailure(previewFailureOf(error))
        })
    },
    [path],
  )

  useEffect(() => {
    seq.current += 1
    setText('')
    setPage(null)
    setFailure(null)
    if (previewModeOf(path) === 'image') return
    load(1)
  }, [path, load])

  const mode = previewModeOf(path, failure?.code ?? null)
  // 首屏（还没拿到第一页）先显示「读取中…」——旧页一挂上就写这三个字；图片档不发请求，不写字。
  const status = failure !== null ? '' : page !== null ? previewStatusOf(page) : mode === 'image' ? '' : '读取中…'
  const hasMore = page !== null && canLoadMore(page)

  return (
    <PreviewView
      path={path}
      text={text}
      mode={mode}
      failure={failure?.text ?? null}
      status={status}
      canLoadMore={hasMore}
      onLoadMore={() => {
        if (page !== null) load(nextOffsetOf(page))
      }}
    />
  )
}
