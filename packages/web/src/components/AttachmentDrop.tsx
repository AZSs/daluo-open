import { useRef, useState } from 'react'
import type { DragEvent } from 'react'

/** 没有文件（拖文字/链接）时不接管拖拽：浏览器自己的行为不动。 */
function 带文件(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

/**
 * 拖拽投递区（模块 16）：整个中列都能接文件（`spec/web-ui.md` 模块 16 帧 03），
 * 而不是只有输入卡那一小块。`dragenter` 用深度计数——子元素之间移动会连续触发 leave/enter，
 * 只减到 0 才算真的离开。
 */
export function useFileDrop(onFiles: (files: readonly File[]) => void): {
  readonly dragging: boolean
  readonly handlers: {
    readonly onDragEnter: (event: DragEvent<HTMLElement>) => void
    readonly onDragOver: (event: DragEvent<HTMLElement>) => void
    readonly onDragLeave: (event: DragEvent<HTMLElement>) => void
    readonly onDrop: (event: DragEvent<HTMLElement>) => void
  }
} {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)

  return {
    dragging,
    handlers: {
      onDragEnter: (event) => {
        if (!带文件(event)) return
        event.preventDefault()
        depth.current += 1
        setDragging(true)
      },
      onDragOver: (event) => {
        if (!带文件(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      },
      onDragLeave: (event) => {
        if (!带文件(event)) return
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setDragging(false)
      },
      onDrop: (event) => {
        event.preventDefault()
        depth.current = 0
        setDragging(false)
        const files = Array.from(event.dataTransfer.files)
        if (files.length > 0) onFiles(files)
      },
    },
  }
}

/** 拖拽悬停时盖在中列上的投递提示（松开即上传，拖拽目录不支持）。 */
export function AttachmentDropOverlay(): React.JSX.Element {
  return (
    <div className="drop-overlay">
      <div className="drop-card">
        <div className="drop-icon">＋</div>
        <div className="drop-title">
          松开上传到 <code>.daluo/uploads/</code>
        </div>
        <div className="drop-sub">文本 → 模型能 read 到 · 图片等非文本 → 只落盘（模型拿不到内容）</div>
        <div className="drop-sub dim">一次可拖多个 · 单个 ≤ 1 MB（请求体上限同源）</div>
      </div>
    </div>
  )
}
