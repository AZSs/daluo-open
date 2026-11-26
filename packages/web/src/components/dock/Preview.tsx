import { useCallback, useEffect, useRef, useState } from 'react'

import { fetchFileText, fetchFileVersion, openExternal, type FilePageData } from '../../api.ts'
import { 可否文本预览, 拆分路径, 格式化字节, 文件类型, 语法着色行, 办公文档标签 } from '../../dock.ts'
import { renderMarkdown } from '../../markdown.tsx'
import { 首个加载窗口 } from '../../openFile.ts'
import { 下载链接 } from '../../downloadLink.ts'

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
  /** 工具卡「看文件」带来的目标行（1-based；issue #89）：首屏从它附近加载并高亮/滚到该行。 */
  readonly targetLine?: number
}

const 第一页行数 = 400
const 版本轮询毫秒 = 2500

/**
 * 文件预览（模块 10 P0）：
 * 代码/纯文本走 `/file` 分页 + `/file-version` 判「磁盘上被改了」；Markdown 渲染（P1）与图片字节（P1）
 * 在这里是**真分支**，不是空壳——图片走 `/file/raw` 直接给 `<img>`，二进制如实说不预览。
 */
export function Preview({ path, narrow, onBack, onNotice, onMenu, targetLine }: PreviewProps) {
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
  const [提示, set提示] = useState<string | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const 目标行元素 = useRef<HTMLDivElement | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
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
    // 有目标行就从它附近开页（不从第 1 行翻 400 行）；没有就是常规首屏。
    if (文本模式) void load(首个加载窗口(targetLine ?? 1, 第一页行数), false)
  }, [path, 文本模式, load, targetLine])

  // 目标行滚到看得见的位置（每次正文变化后试一次；页加载完才有元素）。
  useEffect(() => {
    if (targetLine === undefined) return
    const el = 目标行元素.current
    if (el !== null) el.scrollIntoView({ block: 'center' })
  }, [text, targetLine, offset])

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
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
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

  const 反馈 = (message: string): void => {
    set提示(message)
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => { set提示(null) }, 2200)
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
        {/* **下载**（`T-02` 交付文件要能「拿走」）：字节走 `/file/raw`，`download` 让浏览器存盘而不是导航 */}
        <a className="ib" title="下载" aria-label="下载" {...下载链接(path)}>↓</a>
        {文本模式 ? (
          <button className="ib" title="从磁盘重载" onClick={() => { void load(1, false) }}>↻</button>
        ) : null}
        <button className="ib" title="关闭预览" aria-label="关闭预览" onClick={onBack}>✕</button>
      </span>
    </div>
  )

  if (!文本模式) {
    const 是图片 = type === 'image'
    const 是PDF = type === 'pdf'
    const 办公标签 = 办公文档标签(path)
    const 后缀 = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toUpperCase() : 'BIN'
    const 打开 = async (reveal: boolean): Promise<void> => {
      try {
        await openExternal(reveal ? { target: 'finder', path, reveal: true } : { target: 'finder', path })
        反馈(reveal ? '已在 Finder 中显示' : '已交给系统默认应用打开')
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        onNotice?.(`打开失败：${message}`)
        反馈(`打开失败：${message}`)
      }
    }
    const 动作 = (
      <>
        <button className="ib" title="复制路径" onClick={() => { void copyPath() }}>⧉</button>
        <a className="ib" title="下载" aria-label="下载" {...下载链接(path)}>↓</a>
        <button className="ib" title="用系统应用打开" onClick={() => { void 打开(false) }}>↗</button>
        <button className="ib" title="关闭预览" aria-label="关闭预览" onClick={onBack}>✕</button>
      </>
    )
    return (
      <div className="pv">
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
          <span className="pv-actions">{动作}</span>
        </div>
        {是图片 ? (
          <div className="pv-body image">
            {/* 真字节：/file/raw（服务端按扩展名给 content-type） */}
            <img src={`/file/raw?path=${encodeURIComponent(path)}`} alt={name} />
          </div>
        ) : null}
        {是PDF ? (
          <>
            <div className="pv-body pdf">
              {/* 浏览器原生 PDF 查看器：字节走 /file/raw（.pdf → application/pdf，CSP frame-src 'self'） */}
              <iframe className="pv-pdf" title={name} src={`/file/raw?path=${encodeURIComponent(path)}`} />
            </div>
            <div className="pv-more">
              <span>浏览器原生 PDF 查看器</span>
              <span className="dim">· 字节走 /file/raw（application/pdf）</span>
            </div>
          </>
        ) : null}
        {是图片 || 是PDF ? null : (
          <div className="pv-boundary">
            <span className="doc-badge">{办公标签 ?? 后缀}</span>
            <h3>{办公标签 === null ? '这个文件不做内嵌预览' : 'Office 文档不内嵌预览'}</h3>
            <p>
              {办公标签 === null
                ? `二进制（${type}）不内嵌、也不当文本读——不装作能看，给真动作：`
                : '要渲染 .docx / .xlsx / .pptx 得引一套文档内核（解析 + 排版），与「UI 复刻、功能自研」的取舍不一致。不装作能看，给真动作：'}
            </p>
            <div className="pv-boundary-actions">
              <button className="btn primary" onClick={() => { void 打开(false) }}>用系统应用打开</button>
              <button className="btn" onClick={() => { void 打开(true) }}>在 Finder 中显示</button>
              <button className="btn" onClick={() => { void copyPath() }}>复制路径</button>
            </div>
            <p className="dim small">「用系统应用打开」= POST /open-external 的 open &lt;文件&gt;（系统默认应用）；「Finder 显示」= reveal 选中。</p>
            {提示 === null ? null : <p className="pv-note">{提示}</p>}
          </div>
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
            {text.split('\n').map((line, index) => {
              // 行号按**当前页起始行**算（此前用 index+1：从 offset 载入时会全错位——本刀顺手修掉）。
              const 行号 = offset + index
              const 是目标 = targetLine !== undefined && 行号 === targetLine
              return (
                <div className={是目标 ? 'cl target' : 'cl'} key={index} ref={是目标 ? 目标行元素 : undefined}>
                  <span className="ln">{行号}</span>
                  <span className="lc">
                    {语法着色行(line).map((segment, at) => (segment.cls === '' ? segment.text : (
                      <span key={at} className={`tok ${segment.cls}`}>{segment.text}</span>
                    )))}
                  </span>
                </div>
              )
            })}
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
