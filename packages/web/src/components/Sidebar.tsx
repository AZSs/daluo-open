/**
 * 侧栏（`spec/web-ui.md` 决策 3 / 23 / 63 的 P0 部分）：工作区分组 + 会话列表 + 新建/归档切换。
 *
 * 数据只有一条路：`GET /sessions?grouped=1`（`store.loadSessions()`；服务端 revision 没变就 `unchanged`）。
 * 平铺视图、搜索、拖拽排序是后续批次（同一份数据的另一种画法，不新增服务端能力）。
 */
import type { ReactNode } from 'react'

import { store } from '../state/store.ts'
import type { SessionGroup, SessionRow } from '../lib/types.ts'

function SessionButton({ row, group, current }: { row: SessionRow; group: SessionGroup; current: boolean }): ReactNode {
  const label = row.title ?? row.name.replace(/^s-|\.jsonl$/g, '')
  return (
    <button
      className={`sessrow${current ? ' active' : ''}`}
      title={row.name}
      onClick={() => store.openSession(group.root, row.name)}
    >
      <span className="stitle">{label}</span>
      {row.archived === true ? <span className="sbadge">已归档</span> : null}
      {row.waiting === true ? <span className="sbadge wait">等你</span> : null}
      {row.running === true ? <span className="sbadge run">跑着</span> : null}
      {row.labels !== undefined && Object.keys(row.labels).length > 0 ? (
        <span className="sbadge">{Object.values(row.labels).join(' · ')}</span>
      ) : null}
    </button>
  )
}

export function Sidebar({
  groups,
  activeRoot,
  session,
  showArchived,
}: {
  groups: SessionGroup[]
  activeRoot: string | null
  session: { root: string; name: string } | null
  showArchived: boolean
}): ReactNode {
  return (
    <aside className="sidebar">
      <div className="logoRow">
        <span className="brand" title="大罗：三十三重天外天，九霄云外有神仙">
          <b>daluo</b>
        </span>
      </div>
      <div className="navList">
        <button className="navRow" onClick={() => store.newSession()}>
          <span className="navlabel">新建会话</span>
        </button>
      </div>
      <div className="regionArea">
        <div className="viewTabs" role="tablist" aria-label="会话视图">
          <button className="viewTab" role="tab" aria-selected="true">
            项目
          </button>
          <button
            className="viewTab"
            role="tab"
            aria-selected={showArchived ? 'true' : 'false'}
            onClick={() => store.toggleArchived()}
            title="显示 / 隐藏已归档会话"
          >
            {showArchived ? '隐藏归档' : '归档'}
          </button>
        </div>
        <div className="sessions">
          {groups.length === 0 ? <div className="sesspath">没有工作区会话</div> : null}
          {groups.map((group) => (
            <div className="group" key={group.root}>
              <div className={`grouphead${group.root === activeRoot ? ' active' : ''}`} title={group.root}>
                {group.name}
                {group.exists === false ? <span className="sbadge">目录不在了</span> : null}
                {group.error !== undefined ? <span className="sbadge">读不出来</span> : null}
              </div>
              {group.sessions.map((row) => (
                <SessionButton
                  key={`${group.root}\u0000${row.name}`}
                  row={row}
                  group={group}
                  current={session !== null && session.root === group.root && session.name === row.name}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
    </aside>
  )
}
