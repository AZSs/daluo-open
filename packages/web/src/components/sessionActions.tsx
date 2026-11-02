/**
 * 会话动作菜单（**两处共用**：侧栏行菜单与会话头 ⋯）。
 *
 * 为什么抽成一份：旧页面（`page.js` 的 `sessionMenuButtons`）明确把「行悬停菜单」与「会话头 ⋯」
 * 用同一个构造器，理由是「两处各写一遍，改一处漏一处就会漂」。迁移沿用这条：动作语义只有这一份。
 *
 * **删除是不可逆的**（会话日志是唯一真相）⇒ 两步：第一次点只「武装」（文案改为确认），
 * 再点才真发；菜单关掉就作废（武装状态活在这个组件里，随卸载消失）。
 */
import { useState, type ReactNode } from 'react'

import { store } from '../state/store.ts'

export interface SessionMenuProps {
  /** 会话文件名（`s-<时间戳>.jsonl`）——所有动作都以它为键。 */
  name: string
  /** 当前标题（`/sessions` 的派生 title；没有就用文件名兜底）。 */
  title: string
  archived: boolean
  /** 重命名交给调用方（侧栏是行内输入框、会话头是标题行内输入框）。 */
  onRename: () => void
  /** 动作完成/取消后收起菜单。 */
  onClose: () => void
  /** 菜单的定位样式（行菜单贴在行下方、会话头菜单贴在按钮下方）。 */
  style?: React.CSSProperties
}

const ITEM: React.CSSProperties = {
  display: 'block',
  width: '100%',
  textAlign: 'left',
  padding: '6px 10px',
  background: 'transparent',
  border: '0',
  color: 'inherit',
  cursor: 'pointer',
  font: 'inherit',
}

/** 会话动作菜单（重命名 / 分支 / 归档 / 删除；导出是会话头里的一条 `<a download>`，不在这里）。 */
export function SessionMenu({ name, title, archived, onRename, onClose, style }: SessionMenuProps): ReactNode {
  const [armed, setArmed] = useState(false)

  const run = (action: () => void): void => {
    action()
    onClose()
  }

  return (
    <div
      className="sessmenu"
      role="menu"
      aria-label={`会话动作：${title}`}
      style={{
        position: 'absolute',
        zIndex: 20,
        minWidth: 200,
        padding: '4px 0',
        background: 'var(--daluo-menu-bg, Canvas)',
        border: '1px solid var(--daluo-border, #8884)',
        borderRadius: 8,
        boxShadow: '0 8px 24px #0003',
        ...style,
      }}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        style={ITEM}
        role="menuitem"
        onClick={() => run(() => onRename())}
      >
        重命名
      </button>
      <button
        type="button"
        style={ITEM}
        role="menuitem"
        title="复制这条会话到现在为止的全部内容，另开一条可以独立往下走的（源会话原样保留）"
        onClick={() => run(() => void store.fork(name))}
      >
        分支（复制成新会话）
      </button>
      <button
        type="button"
        style={ITEM}
        role="menuitem"
        onClick={() => run(() => void store.archive(name, archived !== true))}
      >
        {archived === true ? '取回归档' : '归档'}
      </button>
      <button
        type="button"
        style={{ ...ITEM, color: 'var(--daluo-danger, #d33)' }}
        role="menuitem"
        data-armed={armed ? '1' : undefined}
        onClick={() => {
          if (!armed) {
            setArmed(true)
            return
          }
          run(() => void store.remove(name))
        }}
      >
        {armed ? '确认删除？（不可恢复）' : '删除'}
      </button>
    </div>
  )
}
