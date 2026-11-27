import type { 交付物 } from '../deliverables.ts'
import { 交付物摘要 } from '../deliverables.ts'

/**
 * **本轮交付物行**（`D-14`，`spec/web-desktop.md` 对齐清单 · 交付物行）。
 *
 * 只画 `send_file` 交付的文件（派生自既有工具调用，不新增真相）。
 * **没有交付就整行不画** —— 空行会让「这一轮什么都没产出」和「这一行坏了」看起来一样。
 *
 * 点文件名走**同一条**预览通道（`onOpenFile`），与「交付文件」帧即时弹预览是同一个落点：
 * 区别只是那个是即时的、这是一份**可回看**的清单。
 */
export function 交付物行({
  交付,
  onOpenFile,
}: {
  readonly 交付: readonly 交付物[]
  readonly onOpenFile?: (path: string, line: number) => void
}): React.JSX.Element | null {
  const 摘要 = 交付物摘要(交付)
  if (摘要 === '') return null
  return (
    <div className="turn-deliverables">
      <span className="td-icon" aria-hidden="true">📦</span>
      <span className="td-summary">{摘要}</span>
      <span className="td-files">
        {交付.map((d) => (
          <button
            type="button"
            className="td-file"
            key={d.路径}
            title={d.路径}
            onClick={() => { onOpenFile?.(d.路径, 1) }}
          >
            {d.路径.split('/').at(-1) ?? d.路径}
          </button>
        ))}
      </span>
    </div>
  )
}
