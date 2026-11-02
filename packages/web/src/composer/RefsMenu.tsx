/**
 * `@` 引用弹层（旧 `page.js:4447-4464` 的 `renderRefs`）：**与斜杠命令菜单同族**的浮层
 *（同一套 `.refs/.refrow` 尺寸与键盘约定，差别只有行内容与插的东西）。
 *
 * 行内容：图标 + 名字（目录带尾斜杠）+ 父路径 + `↵ 插入`；
 * 当前项加 `.sel`（键盘 ↑↓ 移动的就是它）。点击/回车/Tab 的判定在 `Composer` 一侧（`keyboard.ts`）。
 */
import type { ReactNode } from 'react'

import { FileIcon } from './FileIcon.tsx'
import type { RefCandidate } from './refs.ts'

export interface RefsMenuProps {
  list: readonly RefCandidate[]
  index: number
  visible: boolean
  onAccept: (index: number) => void
}

export function RefsMenu({ list, index, visible, onAccept }: RefsMenuProps): ReactNode {
  if (!visible || list.length === 0) return null
  return (
    <div className="refs" id="refs">
      {list.map((candidate, at) => {
        const base = candidate.path.split('/').pop() ?? candidate.path
        const parent = candidate.path.split('/').slice(0, -1).join('/')
        return (
          <div
            className={`refrow${at === index ? ' sel' : ''}`}
            key={`${candidate.path}:${at}`}
            role="option"
            aria-selected={at === index}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onAccept(at)}
          >
            <span className="ricon">
              <FileIcon path={candidate.path} directory={candidate.kind === 'directory'} />
            </span>
            <span className="rname">{base + (candidate.kind === 'directory' ? '/' : '')}</span>
            <span className="rpath">{parent}</span>
            <span className="rhint">↵ 插入</span>
          </div>
        )
      })}
    </div>
  )
}
