import { useCallback, useEffect, useRef, useState } from 'react'

import { fetchFileText, fetchFileVersion, type FilePageData } from '../../api.ts'
import { 可否文本预览, 拆分路径, 格式化字节, 文件类型, 语法着色行 } from '../../dock.ts'
import { renderMarkdown } from '../../markdown.tsx'

interface PreviewProps {
  /** 工作区相对路径。 */
  readonly path: string
  /** 窄面板（<460）时是「预览占满 + 返回」，宽时是「树 + 预览」的右半。 */
  readonly narrow: boolean
  readonly onBack: () => void
  /** 读不到/版本对不上时把状态交给上层（上层拿去标树上的点/报错条）。 */
  readonly onNotice?: (notice: string | null) => void
  /** 文件名/内容区右键：同上，交给上层弹菜单。 */
  readonly onMenu?: (path: string, x: number, y: number) => void
}

const 第一页行数 = 400
const 版本轮询毫秒 = 2500

/**
 * 文件预览（模块 10 P0）：
 * 代码/纯文本走 `/file` 分页 + `/file-version` 判「磁盘上被改了」；Markdown 渲染（P1）与图片字节（P1）
 * 在这里是**真分支**，不是空壳——图片走 `/file/raw` 直接给 `<img>`，二进制如实说不预览。
 */
export function Preview({ path, narrow, onBack, onNotice, onMenu }: PreviewProps) {
  const [page, setPage] = useState<FilePageData | null>(null)
  const [text, setText] = useState('')
  const [offset, setOffset] = useState(0)
  const [lines, setLines] = useState(0)
  const [eof, setEof] = useState(true)
  const [bytes, setBytes] = useState<number | null>(null)
  const [version, setVersion] = useState<number | null>(null)
  const [diskVersion, setDiskVersion] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const type = 文件类型(path)
  const 文本模式 = 可否文本预览(type)

  const load = useCallback(async (from: number, append: boolean): Promise<void> => {
    setBusy(true)
    try {
      const result = await fetchFileText(path, { offset: from, limit: 第一页行数 })
      setPage(result)
      setText((current) => (append ? `${current}${current === '' ? '' : '\n'}${result.text}` : result.text))
      setOffset(result.offset)
      setLines(result.lines)
      setEof(result.eof)
      setBytes(result.bytes ?? null)
      if (result.version !== undefined) setVersion(result.version)
      setError(null)
      setDiskVersion(null)
      onNotice?.(null)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      onNotice?.(`读不到 ${path}：${message}`)
    } finally {
      setBusy(false)
    }
  }, [path, onNotice])

  useEffect(() => {
    setPage(null)
    setText('')
    setOffset(0)
    setEof(true)
    setVersion(null)
    setDiskVersion(null)
    if (文本模式) void load(1, false)
  }, [path, 文本模式, load])

  // 磁盘变更：版本对不上就出条（不自动换掉读者手里那份——读者可能正在看）
  useEffect(() => {
    if (!文本模式 || version === null) return
    let cancelled = false
    const timer = setInterval(() => {
      void fetchFileVersion(path).then((next) => {
        if (!cancelled) setDiskVersion(next.version)
      }, () => {
        /* 版本读不到就不提示（不影响阅读） */
      })
    }, 版本轮询毫秒)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [path, 文本模式, version])

  useEffect(() => () => {
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
  }, [])

  const copyPath = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(path)
      setCopied(true)
      if (copyTimer.current !== null) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => { setCopied(false) }, 1600)
    } catch {
      onNotice?.('剪贴板不可用（浏览器拒了）')
    }
  }

  const { dir, name } = 拆分路径(path)
  // offset 是 1-based 起始行号；lines 是本页行数 ⇒ 已加载到 offset+lines-1 行（空文件是 0 行）
  const 总行数 = lines === 0 ? 0 : offset + lines - 1
  const changed = diskVersion !== null && version !== null && diskVersion !== version

  const 头部 = (
    <div
      className="pv-head"
      onContextMenu={(event) => {
        event.preventDefault()
        onMenu?.(path, event.clientX, event.clientY)
      }}
    >
      {narrow ? <button className="ib" title="返回文件树" aria-label="返回文件树" onClick={onBack}>←</button> : null}
      <span className="pv-path" title={path}>
        {dir === '' ? null : <span className="dim">{dir}/</span>}
        <b>{name}</b>
      </span>
      <span className="pv-actions">
        {文本模式 ? (
          <button className={wrap ? 'ib on' : 'ib'} title={wrap ? '不换行' : '自动换行'} onClick={() => { setWrap((value) => !value) }}>↵</button>
        ) : null}
        <button className={copied ? 'ib on' : 'ib'} title={copied ? '已复制' : '复制路径'} onClick={() => { void copyPath() }}>⧉</button>
        {文本模式 ? (
          <button className="ib" title="从磁盘重载" onClick={() => { void load(1, false) }}>↻</button>
        ) : null}
        <button className="ib" title="关闭预览" aria-label="关闭预览" onClick={onBack}>✕</button>
      </span>
    </div>
  )

  if (!文本模式) {
    const 是图片 = type === 'image'
    return (
      <div className="pv">
        {头部}
        {是图片 ? (
          <div className="pv-body image">
            {/* 真字节：/file/raw（服务端按扩展名给 content-type） */}
            <img src={`/file/raw?path=${encodeURIComponent(path)}`} alt={name} />
          </div>
        ) : (
          <div className="pv-empty">这个文件是二进制（{文件类型(path)}），不做文本预览。</div>
        )}
      </div>
    )
  }

  return (
    <div className="pv">
      {头部}
      {changed ? (
        <div className="pv-banner">
          <span className="bi">◈</span>
          <span>磁盘上的文件已更新（版本对不上）</span>
          <button className="link-btn" onClick={() => { void load(1, false) }}>重载</button>
          <span className="grow" />
          <button className="ib" title="先不重载" onClick={() => { setDiskVersion(null) }}>✕</button>
        </div>
      ) : null}
      {error !== null ? <div className="pv-empty err">读不到：{error}</div> : null}
      {error === null && page === null && busy ? <div className="pv-empty">读取中…</div> : null}
      {error === null && page !== null ? (
        type === 'markdown' ? (
          <div className="pv-body md">{renderMarkdown(text)}</div>
        ) : (
          <div className={wrap ? 'pv-body code wrap' : 'pv-body code'}>
            {text.split('\n').map((line, index) => (
              <div className="cl" key={index}>
                <span className="ln">{index + 1}</span>
                <span className="lc">
                  {语法着色行(line).map((segment, at) => (segment.cls === '' ? segment.text : (
                    <span key={at} className={`tok ${segment.cls}`}>{segment.text}</span>
                  )))}
                </span>
              </div>
            ))}
          </div>
        )
      ) : null}
      {page === null ? null : (
        <div className="pv-more">
          <span>
            {eof ? `已加载 ${String(总行数)} 行 · 到文件末尾` : `已加载 ${String(总行数)} 行`}
          </span>
          {bytes === null ? null : <span className="dim">· {格式化字节(bytes)}</span>}
          {eof ? null : (
            <button className="link-btn" disabled={busy} onClick={() => { void load(offset + lines, true) }}>
              {busy ? '读取中…' : '加载更多'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
