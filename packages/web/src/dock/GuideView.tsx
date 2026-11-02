/**
 * 引导页（旧页 `makeGuidePage` + `tpl-guide`）：一枚灰罗盘 + 注册表里每个类型一枚入口胶囊，
 * 居中、无标题；至多四条入口时带描述（`guideShowsDesc`）。点入口 = **占这一格**开新页
 * （`replaceGuideTab`），不是两枚并存。
 */
import type { ReactElement } from 'react'

import { KindGlyph } from './FileIcon.tsx'
import type { GuideEntry } from './model.ts'
import type { DockKind } from './types.ts'

export function GuideView({
  entries,
  described,
  onOpen,
}: {
  entries: readonly GuideEntry[]
  described: boolean
  onOpen: (kind: DockKind) => void
}): ReactElement {
  return (
    <div className="guide" data-guide="">
      <span className="guidehero">
        <KindGlyph kind="guide" size={56} />
      </span>
      {entries.map((entry) => (
        <button key={entry.kind} type="button" className="guideentry" data-kind={entry.kind} onClick={() => onOpen(entry.kind)}>
          <span className="guideicon">
            <KindGlyph kind={entry.kind} size={described ? 26 : 22} />
          </span>
          <span className="guidetext">
            <span className="guidetitle">{entry.title}</span>
            {described ? <span className="guidedesc">{entry.desc}</span> : null}
          </span>
        </button>
      ))}
    </div>
  )
}
