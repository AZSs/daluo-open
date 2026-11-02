/**
 * 待发队列面板（旧 `page.js:4933-4994` 的 `renderQueue` + `editRow`）：
 * composer 上方的一张 dock 卡（**空队列不画**；`#queue-panel` 留在 DOM 里但 `hidden`，与旧 html 同形）。
 *
 * 行内三动作：切档（改排队 / 改插话）、编辑、删除。编辑**不弹原生 prompt**（那会挡住整页且样式不可控），
 * 就地换成输入框 + 存/撤。所有动作的载荷由 `queue-ops.ts` 的纯函数构造，本组件只负责画和转发。
 */
import type { KeyboardEvent, ReactNode } from 'react'

import { queueLabel } from '../core/queue.ts'

import { queueCountText } from './queue-ops.ts'
import type { QueuedInput } from './types.ts'

export interface QueuePanelProps {
  items: readonly QueuedInput[]
  collapsed: boolean
  /** 正在编辑的队列项 id（null = 都处于展示态）。 */
  editingId: string | null
  draft: string
  onToggleCollapsed: () => void
  onStartEdit: (id: string) => void
  onDraftChange: (text: string) => void
  onCommitEdit: (id: string) => void
  onCancelEdit: () => void
  onEditKeyDown: (event: KeyboardEvent<HTMLInputElement>, id: string) => void
  onRemove: (id: string) => void
  onTogglePlacement: (item: QueuedInput) => void
}

export function QueuePanel({
  items,
  collapsed,
  editingId,
  draft,
  onToggleCollapsed,
  onStartEdit,
  onDraftChange,
  onCommitEdit,
  onCancelEdit,
  onEditKeyDown,
  onRemove,
  onTogglePlacement,
}: QueuePanelProps): ReactNode {
  return (
    <div className="qpanel" id="queue-panel" hidden={items.length === 0}>
      {items.length === 0 ? null : (
        <div className="qdock">
          <button
            className="qhead"
            type="button"
            aria-expanded={!collapsed}
            title={collapsed ? '展开待发队列' : '收起待发队列'}
            onClick={onToggleCollapsed}
          >
            <span className="qcount">{queueCountText(items.length)}</span>
            <span className="qchev">{collapsed ? '▸' : '▾'}</span>
          </button>
          {collapsed ? null : (
            <div className="qlist">
              {items.map((item) => (
                <div className="qrow" data-id={item.id} key={item.id}>
                  <span className={`qkind${item.placement === 'steering' ? ' steer' : ''}`}>
                    {queueLabel(item.placement) as string}
                  </span>
                  {editingId === item.id ? (
                    <>
                      <input
                        value={draft}
                        aria-label="编辑待发内容"
                        autoFocus
                        onChange={(event) => onDraftChange(event.target.value)}
                        onKeyDown={(event) => onEditKeyDown(event, item.id)}
                      />
                      <span className="qact">
                        <button type="button" onClick={() => onCommitEdit(item.id)}>
                          存
                        </button>
                        <button type="button" onClick={onCancelEdit}>
                          撤
                        </button>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="qtext">{item.content}</span>
                      <span className="qact">
                        <button
                          type="button"
                          title="切到另一种投递方式"
                          onClick={() => onTogglePlacement(item)}
                        >
                          {item.placement === 'steering' ? '改排队' : '改插话'}
                        </button>
                        <button type="button" onClick={() => onStartEdit(item.id)}>
                          编辑
                        </button>
                        <button type="button" onClick={() => onRemove(item.id)}>
                          删除
                        </button>
                      </span>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
