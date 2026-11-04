import { useEffect, useRef, useState } from 'react'

import { ContextMenu } from './ContextMenu.tsx'
import { FileTree } from './FileTree.tsx'
import { Preview } from './Preview.tsx'

interface FilesTabProps {
  /** 面板当前宽度（决定「树 + 预览同屏」还是「预览占满 + 返回」）。 */
  readonly width: number
  readonly changed: ReadonlyMap<string, string>
  readonly refreshKey: number
  /** 工作区根（绝对路径；右键菜单的「复制绝对路径 / 在 Finder 中显示」要用）。 */
  readonly root: string
}

const 分栏阈值 = 460

/**
 * 文件 tab：搜索 + 树（P0 保留模块 4 的有界筛选），点文件就地预览。
 * 宽了树与预览同屏，窄了预览占满一页、带返回——两种布局在原型 01/02 卡里都定过。
 */
export function FilesTab({ width, changed, refreshKey, root }: FilesTabProps) {
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [localRefresh, setLocalRefresh] = useState(0)
  const [menu, setMenu] = useState<{ path: string; x: number; y: number } | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const 分栏 = width >= 分栏阈值

  useEffect(() => () => {
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
  }, [])

  const 反馈 = (message: string): void => {
    setToast(message)
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => { setToast(null) }, 1800)
  }

  const 搜索框 = (
    <div className={q === '' ? 'dock-search' : 'dock-search searching'}>
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        value={q}
        placeholder="筛选文件…"
        aria-label="筛选文件"
        onChange={(event) => { setQ(event.target.value) }}
        onKeyDown={(event) => { if (event.key === 'Escape') setQ('') }}
      />
      {q === '' ? <kbd>⌘P</kbd> : <button className="clear" title="清空 (Esc)" onClick={() => { setQ('') }}>✕</button>}
    </div>
  )

  const 树 = (
    <div className="tree-pane">
      {搜索框}
      {notice === null ? null : <div className="tree-hint err">{notice}</div>}
      <div className="tree-scroll">
        <FileTree
          selected={selected}
          onSelect={setSelected}
          changed={changed}
          q={q.trim().toLowerCase()}
          refreshKey={refreshKey + localRefresh}
          onMenu={(path, x, y) => { setMenu({ path, x, y }) }}
        />
      </div>
      <div className="tree-foot">
        <button className="link-btn" onClick={() => { setLocalRefresh((value) => value + 1) }}>刷新目录</button>
      </div>
    </div>
  )

  const 预览 = selected === null ? null : (
    <Preview
      path={selected}
      narrow={!分栏}
      onBack={() => { setSelected(null); setNotice(null) }}
      onNotice={setNotice}
      onMenu={(path, x, y) => { setMenu({ path, x, y }) }}
    />
  )

  // 结构始终是「树 + 预览槽」：切到预览时**不卸载树**——否则展开的目录、筛选词全丢（来回点文件很痛）
  return (
    <div className={['files-wrap', 分栏 ? 'split' : 'single', selected === null ? 'no-pv' : 'has-pv'].join(' ')}>
      {树}
      <div className="pv-slot">{预览}</div>
      {menu === null ? null : (
        <ContextMenu root={root} path={menu.path} x={menu.x} y={menu.y} onClose={() => { setMenu(null) }} onFeedback={反馈} />
      )}
      {toast === null ? null : <div className="dock-toast">{toast}</div>}
    </div>
  )
}
