import { useEffect } from 'react'

import { openExternal } from '../../api.ts'
import { 文件菜单项, 拆分路径 } from '../../dock.ts'

interface ContextMenuProps {
  readonly root: string
  readonly path: string
  readonly x: number
  readonly y: number
  readonly onClose: () => void
  readonly onFeedback: (message: string) => void
}

/** 文件右键菜单（P1）：复制相对/绝对路径、在 Finder 里显示——都走真系统动作。 */
export function ContextMenu({ root, path, x, y, onClose, onFeedback }: ContextMenuProps) {
  useEffect(() => {
    const close = (): void => { onClose() }
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    window.addEventListener('pointerdown', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', key)
    }
  }, [onClose])

  const run = async (id: 'copy-rel' | 'copy-abs' | 'reveal'): Promise<void> => {
    if (id === 'copy-rel' || id === 'copy-abs') {
      try {
        await navigator.clipboard.writeText(id === 'copy-rel' ? path : 文件菜单项(root, path)[1]?.hint ?? path)
        onFeedback(`已复制${id === 'copy-rel' ? '相对' : '绝对'}路径`)
      } catch {
        onFeedback('剪贴板不可用（浏览器拒了）')
      }
      onClose()
      return
    }
    try {
      await openExternal({ target: 'finder', path, reveal: true })
      onFeedback(`已在 Finder 中选中 ${拆分路径(path).name}`)
    } catch (cause) {
      onFeedback(`Finder 打不开：${cause instanceof Error ? cause.message : String(cause)}`)
    }
    onClose()
  }

  const items = 文件菜单项(root, path)
  return (
    <div
      className="ctx-menu"
      style={{ left: Math.min(x, window.innerWidth - 230), top: Math.min(y, window.innerHeight - 140) }}
      onPointerDown={(event) => { event.stopPropagation() }}
    >
      <div className="ctx-head" title={path}>{path}</div>
      {items.map((item) => (
        <button className="ctx-item" key={item.id} onClick={() => { void run(item.id) }}>
          <span className="ctx-label">{item.label}</span>
          <span className="ctx-hint" title={item.hint}>{item.hint}</span>
        </button>
      ))}
    </div>
  )
}
