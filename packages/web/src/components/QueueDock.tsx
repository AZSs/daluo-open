import { useState } from 'react'

import { Icon } from '../icons.tsx'
import type { ThreadInboxData } from '../api.ts'

interface QueueDockProps {
  /** 待发项（`thread.inbox.pending`，fold 投影出来的真相；空数组 = 整张卡不渲染）。 */
  readonly pending: readonly ThreadInboxData[]
  /** 保存编辑（服务端 `op:'edit'`；失败原话由 `error` 传回）。 */
  readonly onEdit: (id: string, content: string) => Promise<void>
  /** 移出队列（`op:'remove'`）。 */
  readonly onRemove: (id: string) => Promise<void>
  /** 插话发送这一条（`op:'steer'`，改档 `steering`）。 */
  readonly onSteer: (id: string) => Promise<void>
}

/**
 * 输入队列卡片（模块 15）：运行中把话排到的待发项。
 *
 * 结构按用户定的 dsh 样式：头部「N 条排队消息」+ 折叠箭头；行 = 编号 + 内容 + 编辑/删除/↑；
 * 底部 `⌘/Ctrl+Enter 插话发送全部排队消息`。队列不在这里维护影子状态——改完都靠 `thread.reload()`
 * 重取 fold 投影（`spec/input-queue.md` 决策 1：队列是日志里的事实）。
 */
export function QueueDock({ pending, onEdit, onRemove, onSteer }: QueueDockProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  if (pending.length === 0) return null

  const 执行 = (run: () => Promise<void>): void => {
    setBusy(true)
    void run().finally(() => { setBusy(false) })
  }

  const 开始编辑 = (item: ThreadInboxData): void => {
    setEditing(item.id)
    setDraft(item.content)
  }

  return (
    <div className="qdock" data-dsh-part="queue-dock">
      <button className="qdock-head" onClick={() => { setCollapsed((value) => !value) }} aria-expanded={!collapsed}>
        <Icon name="trajectory" className="sm" />
        <b>{String(pending.length)}</b> 条排队消息
        <Icon name="chevronDown" className={collapsed ? 'sm qchev' : 'sm qchev open'} />
      </button>
      {collapsed ? null : (
        <>
          <div className="qitems">
            {pending.map((item, index) => (
              <div className={editing === item.id ? 'qrow editing' : 'qrow'} key={item.id}>
                <span className="qno">{String(index + 1)}</span>
                {item.placement === 'steering' ? <span className="qtag">插话</span> : null}
                {editing === item.id ? (
                  <span className="qedit">
                    <textarea
                      value={draft}
                      onChange={(event) => { setDraft(event.target.value) }}
                      rows={2}
                      autoFocus
                    />
                    <span className="qedit-act">
                      <button
                        className="mini primary"
                        disabled={busy || draft.trim() === ''}
                        onClick={() => {
                          执行(async () => {
                            await onEdit(item.id, draft.trim())
                            setEditing(null)
                          })
                        }}
                      >
                        保存
                      </button>
                      <button className="mini" onClick={() => { setEditing(null) }}>取消</button>
                    </span>
                  </span>
                ) : (
                  <>
                    <span className="qtext" title={item.content}>{item.content}</span>
                    <span className="qact">
                      <button title="编辑" onClick={() => { 开始编辑(item) }}><Icon name="edit" className="sm" /></button>
                      <button title="删除" onClick={() => { 执行(async () => { await onRemove(item.id) }) }}><Icon name="close" className="sm" /></button>
                      <button title="插话发送这一条" onClick={() => { 执行(async () => { await onSteer(item.id) }) }}><Icon name="send" className="sm" /></button>
                    </span>
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="qfoot">⌘/Ctrl+Enter 插话发送全部排队消息</div>
        </>
      )}
    </div>
  )
}
