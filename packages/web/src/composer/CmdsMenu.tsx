/**
 * 斜杠命令菜单（旧 `page.js:4516-4530` 的 `renderCmds`）：候选行 = `/名字` + 说明 + `↵ 插入`。
 * 与 `@` 弹层同一套 `.refsenv/.refrow` 皮肤，差别只有行内容与插入的东西（命令名，不带参数）。
 */
import type { ReactNode } from 'react'

import type { CommandInfo } from '../lib/types.ts'

export interface CmdsMenuProps {
  list: readonly CommandInfo[]
  index: number
  visible: boolean
  onAccept: (index: number) => void
}

export function CmdsMenu({ list, index, visible, onAccept }: CmdsMenuProps): ReactNode {
  if (!visible || list.length === 0) return null
  return (
    <div className="refs" id="cmds">
      {list.map((command, at) => (
        <div
          className={`refrow${at === index ? ' sel' : ''}`}
          key={`${command.name}:${at}`}
          role="option"
          aria-selected={at === index}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onAccept(at)}
        >
          <span className="cname">{'/' + command.name}</span>
          <span className="cdesc">{command.description ?? ''}</span>
          <span className="rhint">↵ 插入</span>
        </div>
      ))}
    </div>
  )
}
