import { useEffect, useRef, useState } from 'react'

import { 保存树宽, 夹取树宽, 读取树宽 } from '../../dock.ts'
import { relToRoot } from '../../openFile.ts'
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
  /** 三栏模式：主栏固定「树 + 预览」并排（不按宽度阈值退单栏，树宽可拖）。 */
  readonly forceSplit?: boolean
  /** 三栏模式里收起文件树（Dock 据此退回双栏）。 */
  readonly onCollapseTree?: () => void
  /** 工具卡「看文件」的一次性打开请求（issue #89；带行号时预览定位并高亮该行）。 */
  readonly openTarget?: { readonly path: string; readonly line: number; readonly rel?: string; readonly nonce: number } | null
}

const 分栏阈值 = 460

/**
 * 文件 tab：搜索 + 树（P0 保留模块 4 的有界筛选），点文件就地预览。
 * 宽了树与预览同屏，窄了预览占满一页、带返回——两种布局在原型 01/02 卡里都定过。
 */
export function FilesTab({ width, changed, refreshKey, root, forceSplit = false, onCollapseTree, openTarget = null }: FilesTabProps) {
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [目标行, set目标行] = useState<number | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  const [localRefresh, setLocalRefresh] = useState(0)
  const [menu, setMenu] = useState<{ path: string; x: number; y: number } | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const 分栏 = forceSplit || width >= 分栏阈值
  const [树宽, set树宽] = useState(() => 读取树宽())
  const treeDrag = useRef<{ startX: number; startW: number } | null>(null)

  // 外部打开请求（工具卡「看文件」/ 模型 open_file，issue #89）：选中目标文件并让预览定位到行。
  // `root` 可能晚到（工作区事实是异步取的）⇒ 相对化放在这里，root 变化时重算一次；否则绝对路径会被
  // `/file?path=` 的路径门拒掉（实测：信号先到、facts 后到，预览一开就「读不到」）。
  useEffect(() => {
    if (openTarget === null) return
    setSelected(openTarget.rel ?? relToRoot(openTarget.path, root))
    set目标行(openTarget.line > 0 ? openTarget.line : undefined)
    setNotice(null)
  }, [openTarget, root])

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

  const startTreeDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    treeDrag.current = { startX: event.clientX, startW: 树宽 }
  }

  const moveTreeDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (treeDrag.current === null) return
    set树宽(夹取树宽(treeDrag.current.startW + (event.clientX - treeDrag.current.startX)))
  }

  const endTreeDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (treeDrag.current === null) return
    treeDrag.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    保存树宽(undefined, 树宽)
  }

  const 树 = (
    <div className="tree-pane" style={forceSplit ? { flex: `0 0 ${String(树宽)}px`, width: 树宽 } : undefined}>
      {forceSplit ? (
        <div className="pane-head tree-head">
          <span>文件树</span>
          <span className="grow" />
          <button className="ib" title="收起文件树（回双栏）" aria-label="收起文件树" onClick={() => { onCollapseTree?.() }}>✕</button>
        </div>
      ) : null}
      {搜索框}
      {notice === null ? null : <div className="tree-hint err">{notice}</div>}
      <div className="tree-scroll">
        <FileTree
          selected={selected}
          onSelect={(path) => { setSelected(path); set目标行(undefined) }}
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
      targetLine={目标行}
      onBack={() => { setSelected(null); setNotice(null) }}
      onNotice={setNotice}
      onMenu={(path, x, y) => { setMenu({ path, x, y }) }}
    />
  )

  // 结构始终是「树 + 预览槽」：切到预览时**不卸载树**——否则展开的目录、筛选词全丢（来回点文件很痛）
  return (
    <div className={['files-wrap', 分栏 ? 'split' : 'single', selected === null ? 'no-pv' : 'has-pv', forceSplit ? 'force-split' : ''].join(' ')}>
      {树}
      {forceSplit ? (
        <span
          className="dock-splitter tree-splitter"
          title="拖动调整文件树宽度（双击复位 176）"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整文件树宽度"
          onPointerDown={startTreeDrag}
          onPointerMove={moveTreeDrag}
          onPointerUp={endTreeDrag}
          onPointerCancel={endTreeDrag}
          onDoubleClick={() => { set树宽(保存树宽(undefined, 176)) }}
        />
      ) : null}
      <div className="pv-slot">
        {预览 ?? (forceSplit ? (
          <div className="pv-empty">
            <span className="dim">选一个文件看预览</span>
            <span className="smaller">三栏里中间这格是预览；树宽可拖（140–240），栏头 ✕ 收起回双栏</span>
          </div>
        ) : null)}
      </div>
      {menu === null ? null : (
        <ContextMenu root={root} path={menu.path} x={menu.x} y={menu.y} onClose={() => { setMenu(null) }} onFeedback={反馈} />
      )}
      {toast === null ? null : <div className="dock-toast">{toast}</div>}
    </div>
  )
}
