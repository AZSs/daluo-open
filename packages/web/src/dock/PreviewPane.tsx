/**
 * 预览页容器（旧页 `makePreviewPage` / `openFile` / `probeVersion`）：**一枚标签一份状态**——地址、
 * 已读文本、读到第几行、字节数都在组件里，切标签不重取（隐藏而不是卸载）。
 *
 * 加载唯一入口是本组件的 `load(offset)`：首屏 offset=1，「载入更多」按 `offset + lines` 续读。
 * 迟到的旧响应按递增序号丢弃（旧页 `ctx.seq`：换预览对象后不画旧文件的内容）。
 * 图片档不发请求（服务端没有字节端点，见 `preview.ts` 文件头），直接出说明。
 *
 * **变更条**（`spec/file-watch.md` 呈现侧，2026-11-02；旧页 `page.js:7409-7447`）：
 * - 收到 `/watch` 变更 → `changeHit` 判「是不是我这份」；
 * - 是我这份且 `unlink` ⇒ 能立刻判死，直接画「文件不在了」（`gone`）；
 * - 否则（内容变了 / 上层目录被删 / 路径不明）⇒ **不猜**，走 `/file-version` 探针：
 *   尾随去抖 800ms（旧页 `scheduleVersionProbe`），把探到的 `version` 与打开时 `/file` 页回的
 *   `version` 比；`same` 不画，`changed`/`gone` 画条，**探针失败画「无法判断」**（不许当没变）。
 * - 变更条只 announce 不 apply：下面那份正文保持原样，重载由用户点「重新载入」。
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'

import { ApiError, getJson } from '../lib/api.ts'
import { changeHit } from '../watch/hit.ts'
import {
  changeBarOf,
  probeFailureOutcome,
  probeOutcome,
  type ChangeBar,
  type ProbeFailure,
  type ProbeVerdict,
} from '../watch/probe.ts'
import { createTrailingDebounce, type TrailingDebounce } from '../watch/timers.ts'
import type { WatchSubscribe } from '../watch/types.ts'

import { failureInfo } from './errors.ts'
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

/** 探针尾随去抖窗口（旧页 `scheduleVersionProbe` 的 800ms，`page.js:7434`）。 */
const VERSION_PROBE_DELAY_MS = 800

/** 探针异常 → `ProbeFailure`（带上 HTTP 状态与稳定 code，页面才知道是不是 404）。 */
function probeFailureOf(error: unknown): ProbeFailure {
  const info = failureInfo(error)
  if (error instanceof ApiError) {
    return { status: error.status, message: info.message, code: info.code }
  }
  return { message: info.message }
}

export function PreviewPane({
  path,
  watchSubscribe,
}: {
  path: string
  watchSubscribe: WatchSubscribe | null
}): ReactElement {
  const [text, setText] = useState('')
  const [page, setPage] = useState<PreviewPageLike | null>(null)
  const [failure, setFailure] = useState<PreviewFailure | null>(null)
  const [change, setChange] = useState<ChangeBar | null>(null)
  const seq = useRef(0)
  /** 打开这份内容时服务端回的版本（`/file` 的 `version`，变更条的比对基准）。 */
  const loadedVersion = useRef(0)
  /** 探针序号：换文件/重载后，迟到的旧探针应答不许画旧文件的条。 */
  const probeToken = useRef(0)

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
          if (typeof raw.version === 'number') loadedVersion.current = raw.version
        })
        .catch((error: unknown) => {
          if (my !== seq.current) return
          setFailure(previewFailureOf(error))
        })
    },
    [path],
  )

  /** 判定 → 变更条（`same` 不画；但「无法判断」被后续的「确实没变」证伪时要撤掉假警报）。 */
  function applyVerdict(verdict: ProbeVerdict): void {
    const bar = changeBarOf(verdict)
    if (bar !== null) {
      setChange(bar)
      return
    }
    setChange((current) => (current !== null && current.verdict === 'unknown' ? null : current))
  }

  /** 探一次 `/file-version`（只读 GET，`server.ts:2407` / `files.ts:253`）。 */
  const runProbeRef = useRef<() => void>(() => undefined)
  const debounceRef = useRef<TrailingDebounce | null>(null)
  let debounce = debounceRef.current
  if (debounce === null) {
    debounce = createTrailingDebounce({
      delayMs: VERSION_PROBE_DELAY_MS,
      run: () => {
        runProbeRef.current()
      },
    })
    debounceRef.current = debounce
  }
  runProbeRef.current = (): void => {
    const version = loadedVersion.current
    // 没记到打开时的版本 ⇒ 没有比对基准（首屏就没读成/没 version）：不画条，也不谎报「没变」。
    if (!(version > 0)) return
    const token = probeToken.current + 1
    probeToken.current = token
    getJson<{ version?: unknown }>(`/file-version?path=${encodeURIComponent(path)}`)
      .then((payload) => {
        if (token !== probeToken.current) return
        applyVerdict(probeOutcome(200, payload.version, version))
      })
      .catch((error: unknown) => {
        if (token !== probeToken.current) return
        const outcome = probeFailureOutcome(probeFailureOf(error))
        setChange(changeBarOf(outcome.verdict, outcome.reason))
      })
  }

  useEffect(() => {
    seq.current += 1
    probeToken.current += 1
    loadedVersion.current = 0
    setText('')
    setPage(null)
    setFailure(null)
    setChange(null)
    if (previewModeOf(path) === 'image') return undefined
    load(1)
    return undefined
  }, [path, load])

  // 换文件/卸载时把未到点的探针取消、并让在飞的应答过期。
  useEffect(
    () => () => {
      debounce.cancel()
      probeToken.current += 1
    },
    [debounce, path],
  )

  useEffect(() => {
    if (watchSubscribe === null) return undefined
    const off = watchSubscribe((frame) => {
      if (frame.kind === 'gap') {
        // 断档：整块重取（预览没别的好重取，探一眼版本是不是同一份）。
        debounce.schedule()
        return
      }
      const hit = changeHit(frame.event, { previewPath: path, dirs: [] })
      if (hit.preview === 'gone') {
        // 就是这份 + 磁盘上没了 ⇒ 可以立刻判死（旧页 showChanged(made, 'gone')）。
        debounce.cancel()
        setChange(changeBarOf('gone'))
        return
      }
      if (hit.preview === 'change') debounce.schedule()
    })
    return () => {
      off()
      // 看不见了（切走/收栏）：未到点的探针取消——不再为看不见的页发请求。
      debounce.cancel()
    }
  }, [watchSubscribe, path, debounce])

  const mode = previewModeOf(path, failure?.code ?? null)
  // 首屏（还没拿到第一页）先显示「读取中…」——旧页一挂上就写这三个字；图片档不发请求，不写字。
  const status = failure !== null ? '' : page !== null ? previewStatusOf(page) : mode === 'image' ? '' : '读取中…'
  const hasMore = page !== null && canLoadMore(page)

  const reload = (): void => {
    debounce.cancel()
    probeToken.current += 1
    loadedVersion.current = 0
    setChange(null)
    setText('')
    setPage(null)
    setFailure(null)
    seq.current += 1
    load(1)
  }

  return (
    <PreviewView
      path={path}
      text={text}
      mode={mode}
      failure={failure?.text ?? null}
      status={status}
      canLoadMore={hasMore}
      change={change}
      onReload={reload}
      onLoadMore={() => {
        if (page !== null) load(nextOffsetOf(page))
      }}
    />
  )
}
