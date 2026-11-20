import { useEffect, useMemo, useRef, useState } from 'react'

import { 筛选条目, 移动下标, type 面板条目 } from '../commands.ts'

/**
 * 命令面板（⌘K）：一个框里同时是**动作入口**和**会话跳转**。
 *
 * 交互按桌面命令面板的惯例：输入即筛、↑↓ 选、Enter 执行、Esc 关闭、点遮罩关闭；
 * 分组顺序由条目顺序决定（动作在前、会话在后），不在这里排序——数据源在 App。
 */
export function CommandPalette({ items, onClose }: {
  readonly items: readonly 面板条目[]
  readonly onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const filtered = useMemo(() => 筛选条目(items, query), [items, query])

  useEffect(() => {
    input.current?.focus()
  }, [])

  useEffect(() => {
    setIndex(0)
  }, [query])

  const 执行 = (item: 面板条目 | undefined): void => {
    if (item === undefined) return
    onClose()
    item.run()
  }

  return (
    <div className="cmdk-mask" role="dialog" data-dsh-part="dialog" aria-modal="true" aria-label="命令面板" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div className="cmdk">
        <input
          ref={input}
          className="cmdk-input"
          value={query}
          placeholder="搜索会话，或输入动作…"
          onChange={(event) => { setQuery(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setIndex((current) => 移动下标(current, 1, filtered.length))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setIndex((current) => 移动下标(current, -1, filtered.length))
            } else if (event.key === 'Enter') {
              event.preventDefault()
              执行(filtered[index])
            } else if (event.key === 'Escape') {
              event.preventDefault()
              onClose()
            }
          }}
        />
        <div className="cmdk-list">
          {filtered.length === 0 ? (
            <div className="cmdk-empty">没有匹配的会话或动作</div>
          ) : (
            filtered.map((item, i) => {
              const 上个分组 = filtered[i - 1]?.group
              return (
                <div key={item.id}>
                  {item.group === 上个分组 ? null : <div className="cmdk-group">{item.group}</div>}
                  <button
                    className={i === index ? 'cmdk-item sel' : 'cmdk-item'}
                    onMouseMove={() => { setIndex(i) }}
                    onClick={() => { 执行(item) }}
                  >
                    <span className="cmdk-icon g" aria-hidden="true">{item.group === '会话' ? '▤' : '⌘'}</span>
                    <span className="cmdk-label">{item.label}</span>
                    {item.hint === undefined ? null : <span className="cmdk-hint">{item.hint}</span>}
                  </button>
                </div>
              )
            })
          )}
        </div>
        <div className="cmdk-foot">
          <span>↑↓ 选择</span>
          <span>↵ 执行</span>
          <span>esc 关闭</span>
        </div>
      </div>
    </div>
  )
}
