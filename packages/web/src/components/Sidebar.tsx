/**
 * 侧栏（旧 `html.ts` 的 `<aside>` 形态）：logo 行 → 新会话条 → 会话树区（视图页签 / 搜索 / 归档开关 /
 * 工作区行 / 分组列表）→ 底部设置。
 *
 * 数据只有一条路：`GET /sessions?grouped=1`（`store.loadSessions()`；服务端 revision 没变就 `unchanged`）。
 * 搜索是**同一份数据的客户端过滤**（标题 / 文件名 / 标签）：服务端检索是另一条通道（正文命中），
 * 不在这条 P0 里冒充。
 *
 * 行动作（重命名 / 分支 / 归档 / 删除）与会话头共用 `SessionMenu`——两处各写一遍就会漂。
 */
import { useState, type ReactNode } from 'react'

import { brandMarkSvg } from '../brand.ts'
import { store } from '../state/store.ts'
import type { SessionGroup, SessionRow } from '../lib/types.ts'
import { SessionMenu } from './sessionActions.tsx'
import { TasksSection } from '../tasks/Tasks.tsx'
import { SessionSearch } from '../search/SessionSearch.tsx'
import { fileGlyph } from '../dock/icon-model.ts'
import { useWorkspaceSwitcher } from '../workspace/hooks.ts'
import { WorkspaceMenu, WorkspacePicker } from '../workspace/views.tsx'

function rowLabel(row: SessionRow): string {
  return row.title ?? row.name.replace(/^s-|\.jsonl$/g, '')
}

/** 一条会话行：点击打开、⋯ 开动作菜单、双击标题改名（行内输入框）。 */
function SessionRowView({
  row,
  group,
  current,
}: {
  row: SessionRow
  group: SessionGroup
  current: boolean
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const label = rowLabel(row)

  const commit = (next: string): void => {
    setRenaming(false)
    const trimmed = next.trim()
    if (trimmed === '' || trimmed === label) return
    void store.rename(row.name, trimmed)
  }

  return (
    <div className="sessitem" style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      {renaming ? (
        <input
          className="sessname"
          aria-label="新名字"
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commit(draft)
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              setRenaming(false)
            }
          }}
          onBlur={() => commit(draft)}
        />
      ) : (
        <button
          className={`sess sessrow${current ? ' active' : ''}`}
          title={`${row.name}${row.title === undefined ? '' : `\n${row.title}`}`}
          onClick={() => store.openSession(group.root, row.name)}
          onDoubleClick={() => {
            setDraft(label)
            setRenaming(true)
          }}
        >
          <span className="stitle">{label}</span>
          {row.archived === true ? <span className="sbadge">已归档</span> : null}
          {row.waiting === true ? <span className="sbadge wait">等你</span> : null}
          {row.running === true ? <span className="sbadge run">跑着</span> : null}
          {row.labels !== undefined && Object.keys(row.labels).length > 0 ? (
            <span className="sbadge">{Object.values(row.labels).join(' · ')}</span>
          ) : null}
        </button>
      )}
      <button
        className="sessmore"
        title="会话操作（重命名 / 分支 / 归档 / 删除）"
        aria-haspopup="menu"
        aria-expanded={menuOpen ? 'true' : 'false'}
        aria-label={`会话操作：${label}`}
        onClick={(event) => {
          event.stopPropagation()
          setMenuOpen((open) => !open)
        }}
      >
        ⋯
      </button>
      {menuOpen ? (
        <SessionMenu
          name={row.name}
          title={label}
          archived={row.archived === true}
          style={{ top: 28, right: 6 }}
          onRename={() => {
            setDraft(label)
            setRenaming(true)
          }}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
    </div>
  )
}

export function Sidebar({
  groups,
  activeRoot,
  session,
  showArchived,
  onOpenSettings,
  onOpenHit,
}: {
  groups: SessionGroup[]
  activeRoot: string | null
  session: { root: string; name: string } | null
  showArchived: boolean
  /** 底部「设置」入口；接线方传入后面板才出现（未接线时不画一个点不动的入口）。 */
  onOpenSettings?: () => void
  /** 正文检索命中被点：旧页 `subscribe(hit.file, hit.seq)`（`page.js:1286`），跳到那一条。 */
  onOpenHit?: (hit: { file: string; seq: number }) => void
}): ReactNode {
  const [filter, setFilter] = useState('')
  // 工作区菜单 / 项目选择器：状态与事件全在 hook 里（旧页 page.js:1424-1496 / 3498-3549 / 3750-3790）。
  // `onChanged` = 旧页移除登记后补的那次 `loadSessions()`（page.js:1459），否则刚移除的组还挂在侧栏。
  const ws = useWorkspaceSwitcher({ activeRoot, onChanged: () => void store.loadSessions() })
  const needle = filter.trim().toLowerCase()
  const groupsForView =
    needle === ''
      ? groups
      : groups
          .map((group) => ({
            ...group,
            sessions: group.sessions.filter((row) => {
              const label = rowLabel(row).toLowerCase()
              const labels = row.labels === undefined ? '' : Object.values(row.labels).join(' ').toLowerCase()
              return label.includes(needle) || row.name.toLowerCase().includes(needle) || labels.includes(needle)
            }),
          }))
          .filter((group) => group.sessions.length > 0)
  const totalVisible = groupsForView.reduce((n, group) => n + group.sessions.length, 0)
  const activeGroup = groups.find((group) => group.root === activeRoot)

  return (
    <aside>
      <div className="logoRow">
        <span className="brand" title="大罗：三十三重天外天，九霄云外有神仙">
          {/* 品牌标记（祥云）：几何在 `src/brand.ts`（与服务端遗留副本逐字同源，判据在
              `packages/server/test/brand-mark.test.ts`）；尺寸 20 与旧页侧栏 `${brandMarkSvg(20)}`
              的调用字面量一致，颜色走 CSS `.brandMark{color:var(--daluo-alias-brand-primary)}`。 */}
          <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: brandMarkSvg(20) }} />
          <b>daluo</b>
        </span>
      </div>
      <div className="navList">
        <button className="navRow" id="new-session" onClick={() => store.newSession()}>
          <span className="navglyph">＋</span>
          <span className="navlabel">新建会话</span>
          <span className="navkey">Ctrl+N</span>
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
            title="显示 / 隐藏已归档会话（归档只是从列表里收起来，文件不动）"
          >
            {showArchived ? '隐藏归档' : '归档'}
          </button>
        </div>
        <div className="wsSection">
          <span className="wsSectionLabel">项目</span>
          <div className="searchSlot">
            <input
              className="filter"
              id="filter"
              type="search"
              value={filter}
              placeholder="搜索会话（标题 / 标签）…"
              aria-label="搜索会话：标题与标签"
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>
        </div>
        <WorkspaceMenu {...ws.menu} />
        {activeGroup === undefined ? null : (
          <div className="wsgroup" id="wsgroup" title={activeGroup.root} {...ws.trigger}>
            <span className="wslead">
              <span className="caret">▾</span>
              {/* 工作区行前的目录字形（旧 html.ts:49 的 `#ws-glyph` 由 page.js:7656 填 dir 图标） */}
              <span className="wsrglyph" aria-hidden="true">
                <svg width={14} height={14} viewBox="0 0 28 28" aria-hidden="true" focusable="false">
                  <path d={fileGlyph().folder} fill="currentColor" />
                </svg>
              </span>
              <span className="wstitle">{activeGroup.name}</span>
            </span>
            <span className="wscount">{activeGroup.sessions.length}</span>
          </div>
        )}
        <div id="sessions">
          {groupsForView.length === 0 ? (
            <div className="sesspath">{needle === '' ? '没有工作区会话' : '没有匹配的会话'}</div>
          ) : null}
          {groupsForView.map((group) => (
            <div className="group" key={group.root}>
              <div className={`grouphead${group.root === activeRoot ? ' active' : ''}`} title={group.root}>
                {group.name}
                {group.exists === false ? <span className="sbadge">目录不在了</span> : null}
                {group.error !== undefined ? <span className="sbadge">读不出来</span> : null}
              </div>
              {group.sessions.map((row) => (
                <SessionRowView
                  key={`${group.root}\u0000${row.name}`}
                  row={row}
                  group={group}
                  current={session !== null && session.root === group.root && session.name === row.name}
                />
              ))}
            </div>
          ))}
          {onOpenHit === undefined ? null : (
            <SessionSearch
              query={filter}
              root={activeRoot ?? ''}
              onOpenHit={(hit) => {
                onOpenHit(hit)
              }}
            />
          )}
        </div>
      </div>
      <TasksSection />
      {onOpenSettings === undefined ? null : (
        <div className="footArea">
          <button className="panelRow" id="settings" title="设置（外观 / 对话 / 模型 / 配置文件）" onClick={onOpenSettings}>
            <span>设置</span>
          </button>
        </div>
      )}
      <WorkspacePicker {...ws.picker} />
    </aside>
  )
}
