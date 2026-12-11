import { useEffect, useRef, useState, type RefObject } from 'react'

import {
  fetchWorkspaces,
  switchWorkspace as 请求切工作区,
  unregisterWorkspace,
  type WorkspaceEntry,
  type WorkspacesInfo,
} from '../envApi.ts'
import { Icon } from '../icons.tsx'
import { 回到首页 } from '../workspaceNavigation.ts'

/**
 * 切工作区并回首页：成功才调用 `回到首页()`；失败返回服务端原话，绝不假装成功。
 * 只注入服务端切换本身（判据可造 409）；成功去向固定，避免有人再传回 `location.reload()`。
 */
export async function 切换并回首页(
  root: string,
  doSwitch: (path: string) => Promise<unknown> = 请求切工作区,
): Promise<string | null> {
  try {
    await doSwitch(root)
    回到首页()
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** 这一项此刻能否点击：忙碌 / 当前项 / 目录不存在都不可点。 */
export function 可选工作区(entry: WorkspaceEntry, busy: boolean): boolean {
  return !busy && !entry.active && entry.exists
}

/** 切换失败的常驻提示：菜单关掉也必须还能看见服务端原话。 */
export function WorkspaceError({ message }: { readonly message: string | null }) {
  return message === null ? null : <div className="ws-error" role="alert">{message}</div>
}

export interface 载入工作区结果 {
  readonly workspaces: WorkspacesInfo | null
  readonly error: string | null
  /** 失败时菜单必须收起，否则绝对定位菜单会盖住按钮下方的 alert。 */
  readonly closeMenu: boolean
}

/** 加载工作区候选：失败清旧列表、返回原话并要求收菜单（纯动作，判据可注入失败）。 */
export async function 载入工作区(
  fetchList: () => Promise<WorkspacesInfo> = fetchWorkspaces,
): Promise<载入工作区结果> {
  try {
    return { workspaces: await fetchList(), error: null, closeMenu: false }
  } catch (error) {
    return {
      workspaces: null,
      error: error instanceof Error ? error.message : String(error),
      closeMenu: true,
    }
  }
}

export interface WorkspaceMenuProps {
  readonly workspaces: WorkspacesInfo | null
  readonly busy: boolean
  readonly removingId?: string | null
  readonly onSwitch: (entry: WorkspaceEntry) => void
  readonly onRemove?: (entry: WorkspaceEntry) => void
}

/** 工作区候选菜单（纯展示）：当前/目录不存在/忙碌时不可点；坏条目可移除。 */
export function WorkspaceMenu({ workspaces, busy, removingId = null, onSwitch, onRemove }: WorkspaceMenuProps) {
  const 条目 = workspaces?.workspaces ?? []
  return (
    <div className="env-menu ws-menu" role="menu" aria-label="工作区列表">
      <div className="env-menu-head">切换工作区</div>
      <div className="env-menu-scroll">
        {workspaces === null ? <div className="env-note">读取工作区列表…</div> : null}
        {条目.map((entry) => (
          <div className="env-row" key={`${entry.workspaceId}-${entry.root}`}>
            <button
              type="button"
              data-workspace={entry.workspaceId}
              className={entry.active ? 'env-item on' : 'env-item'}
              role="menuitem"
              disabled={!可选工作区(entry, busy)}
              aria-current={entry.active ? 'true' : undefined}
              title={entry.exists ? entry.root : `${entry.root}（目录不在）`}
              onClick={() => { if (可选工作区(entry, busy)) onSwitch(entry) }}
            >
              <span className="env-item-main">
                <span>{entry.name}</span>
                <span className="path">{entry.root}</span>
              </span>
              {entry.active ? <span className="check">✓</span> : !entry.exists ? <span className="tag">目录不在</span> : null}
            </button>
            {!entry.exists && !entry.active && onRemove !== undefined ? (
              <button
                type="button"
                className="env-remove"
                role="menuitem"
                disabled={busy || removingId !== null}
                title="从列表移除这条失效登记（不会删目录）"
                aria-label={`移除 ${entry.name}`}
                onClick={() => onRemove(entry)}
              >
                {removingId === entry.workspaceId ? '移除中…' : '移除'}
              </button>
            ) : null}
          </div>
        ))}
        {workspaces !== null && 条目.length === 0 ? <div className="env-note">还没有登记过其他工作区。</div> : null}
      </div>
      <div className="env-menu-foot">
        <div className="env-note">切换会重建按根缓存的工具/索引；有会话在跑时会被拒绝。</div>
      </div>
    </div>
  )
}

export interface WorkspacePickerViewProps {
  readonly activeName: string
  readonly open: boolean
  readonly workspaces: WorkspacesInfo | null
  readonly error: string | null
  readonly busy: boolean
  readonly removingId?: string | null
  readonly containerRef: RefObject<HTMLDivElement | null>
  readonly onToggle: () => void
  readonly onSwitch: (entry: WorkspaceEntry) => void
  readonly onRemove?: (entry: WorkspaceEntry) => void
}

/** 纯展示层：错误始终在菜单外渲染（菜单关掉也可见），菜单只在 open 时出现。 */
export function WorkspacePickerView({ activeName, open, workspaces, error, busy, removingId = null, containerRef, onToggle, onSwitch, onRemove }: WorkspacePickerViewProps) {
  return (
    <div className="ws-picker" ref={containerRef}>
      <button
        type="button"
        className={open ? 'ws-current on' : 'ws-current'}
        title="切换工作区"
        aria-label="切换工作区"
        aria-expanded={open}
        onClick={onToggle}
      >
        <Icon name="folder" className="sm" />
        <span className="ws-name">{activeName}</span>
        <Icon name="chevronDown" className="sm ws-chev" />
      </button>
      <WorkspaceError message={error} />
      {open ? <WorkspaceMenu workspaces={workspaces} busy={busy} removingId={removingId} onSwitch={onSwitch} {...(onRemove !== undefined ? { onRemove } : {})} /> : null}
    </div>
  )
}

/** 侧栏工作区入口：浏览器与桌面共用；列表来自服务端登记表，不另存第二份真相。 */
export function WorkspacePicker({ activeName }: { readonly activeName: string }) {
  const [open, setOpen] = useState(false)
  const [workspaces, setWorkspaces] = useState<WorkspacesInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [删除中, set删除中] = useState<string | null>(null)
  const 容器 = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (容器.current?.contains(event.target as Node) === false) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const 开菜单 = async (): Promise<void> => {
    if (open) { setOpen(false); return }
    setOpen(true)
    setError(null)
    const result = await 载入工作区()
    setWorkspaces(result.workspaces)
    setError(result.error)
    if (result.closeMenu) setOpen(false)
  }

  const 选择 = async (entry: WorkspaceEntry): Promise<void> => {
    if (busy || entry.active || !entry.exists) return
    setBusy(true)
    setError(null)
    const failure = await 切换并回首页(entry.root)
    // 失败原话必须看得见：菜单是绝对定位且会盖住下方错误，先收起菜单再显示。
    if (failure !== null) { setError(failure); setOpen(false) } else setError(null)
    setBusy(false)
  }

  const 移除 = async (entry: WorkspaceEntry): Promise<void> => {
    if (busy || 删除中 !== null || entry.active) return
    set删除中(entry.workspaceId)
    setError(null)
    try {
      await unregisterWorkspace(entry.workspaceId)
      const result = await 载入工作区()
      setWorkspaces(result.workspaces)
      if (result.error !== null) setError(result.error)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      set删除中(null)
    }
  }

  return (
    <WorkspacePickerView
      activeName={activeName}
      open={open}
      workspaces={workspaces}
      error={error}
      busy={busy}
      removingId={删除中}
      containerRef={容器}
      onToggle={() => { void 开菜单() }}
      onSwitch={(entry) => { void 选择(entry) }}
      onRemove={(entry) => { void 移除(entry) }}
    />
  )
}
