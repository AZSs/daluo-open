import { useEffect, useRef, useState } from 'react'

import { fetchGitFacts } from '../api.ts'
import { 取桌面桥 } from '../desktopBridge.ts'
import { 目录选择被拒原因 } from '../remoteWindow.ts'
import { 回到首页 } from '../workspaceNavigation.ts'
import {
  checkoutBranch,
  fetchGitBranches,
  fetchWorkspaceInfo,
  fetchWorkspaces,
  switchWorkspace,
  type GitBranchesInfo,
  type WorkspaceInfo,
  type WorkspacesInfo,
} from '../envApi.ts'

interface EnvBarProps {
  readonly rightText: string
  readonly align?: 'composer'
}

type 菜单 = 'env' | 'dir' | 'branch' | null

function 错误文本(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 输入卡下方的环境条：**本地 / 工作目录 / 分支**（原型口径：目录与分支在底部）。
 *
 * 2026-11-20 用户走查：三个选择器此前是**死按钮**（硬编码文案、没有 onClick）。现在：
 * - 工作目录：`GET /workspaces` 列可切换根 → `POST /workspace` 切根 → 刷新页面（装配按根重建）；
 * - 分支：`GET /git/branches` 列本地分支 → `POST /git/branch` 切（有会话在跑时服务端 409，原话显示）；
 * - 本地：执行环境说明（大罗只在本机执行；远端环境未支持，如实标 disabled）。
 */
export function EnvBar({ rightText, align }: EnvBarProps) {
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null)
  const [branch, setBranch] = useState<string | null>(null)
  const [菜单, set菜单] = useState<菜单>(null)
  const [工作区s, set工作区s] = useState<WorkspacesInfo | null>(null)
  const [分支s, set分支s] = useState<GitBranchesInfo | null>(null)
  const [错误, set错误] = useState<string | null>(null)
  const [忙, set忙] = useState(false)
  const 容器 = useRef<HTMLDivElement>(null)
  // 桌面桥只在 Electron 壳里存在；浏览器里为 null ⇒ 菜单不出现「打开文件夹…」。
  const 桌面 = 取桌面桥(typeof window === 'undefined' ? undefined : window)

  useEffect(() => {
    let 活 = true
    void Promise.all([fetchWorkspaceInfo(), fetchGitFacts()])
      .then(([信息, facts]) => {
        if (!活) return
        setWorkspace(信息)
        setBranch(facts.branch ?? null)
      })
      .catch(() => {
        // 环境条是辅助信息：读不到就保留占位，不在页面上弹错（真正的错误在会话/设置那边有落点）
      })
    return () => { 活 = false }
  }, [])

  // 点菜单外面关掉（mousedown 比 click 早，避免"点按钮 → 菜单开 → 同一个 click 又立刻关掉"）
  useEffect(() => {
    if (菜单 === null) return
    const onDown = (event: MouseEvent): void => {
      if (容器.current?.contains(event.target as Node) === false) set菜单(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      set菜单(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [菜单])

  const 开菜单 = async (next: Exclude<菜单, null>): Promise<void> => {
    set错误(null)
    if (菜单 === next) { set菜单(null); return }
    set菜单(next)
    try {
      if (next === 'dir') set工作区s(await fetchWorkspaces())
      if (next === 'branch') set分支s(await fetchGitBranches())
    } catch (error) {
      set错误(错误文本(error))
    }
  }

  const 切到工作区 = async (root: string): Promise<void> => {
    set忙(true)
    set错误(null)
    try {
      await switchWorkspace(root)
      回到首页()
    } catch (error) {
      set错误(错误文本(error))
    } finally {
      set忙(false)
    }
  }

  /** 桌面独有：系统对话框里选/新建目录，选完直接切根（与点列表项同一条收尾）。 */
  const 打开文件夹 = async (): Promise<void> => {
    if (桌面 === null) return
    // 远端窗口（`V-09` AC-2）：本机目录选择器的结果对远端 `/workspace` 没有意义 ⇒ 拒绝并说明。
    const 拒因 = 目录选择被拒原因(桌面)
    if (拒因 !== undefined) {
      set错误(拒因)
      return
    }
    set忙(true)
    set错误(null)
    try {
      const 目录 = await 桌面.pickDirectory()
      if (目录 === null) return
      await switchWorkspace(目录)
      回到首页()
    } catch (error) {
      set错误(错误文本(error))
    } finally {
      set忙(false)
    }
  }

  const 切到分支 = async (name: string): Promise<void> => {
    set忙(true)
    set错误(null)
    try {
      await checkoutBranch(name)
      location.reload()
    } catch (error) {
      set错误(错误文本(error))
    } finally {
      set忙(false)
    }
  }

  const style = align === 'composer' ? { maxWidth: '812px', margin: '10px auto 0', padding: '0 14px' } : undefined
  const 目录名 = workspace?.name ?? '…'
  const 分支名 = branch ?? '—'

  return (
    <div className="env-bar" style={style} ref={容器}>
      <button className={菜单 === 'env' ? 'env-pill on' : 'env-pill'} title="执行环境" aria-expanded={菜单 === 'env'} onClick={() => { void 开菜单('env') }}>
        <span className="g">◻</span> 本地
        <span className="g chev">▾</span>
      </button>
      <button className={菜单 === 'dir' ? 'env-pill on' : 'env-pill'} title={`工作目录：${workspace?.root ?? ''}`} aria-expanded={菜单 === 'dir'} onClick={() => { void 开菜单('dir') }}>
        <span className="g">▤</span> {目录名}
        <span className="g chev">▾</span>
      </button>
      <button className={菜单 === 'branch' ? 'env-pill on' : 'env-pill'} title="切换分支" aria-expanded={菜单 === 'branch'} onClick={() => { void 开菜单('branch') }}>
        <span className="g">⑂</span> {分支名}
        <span className="g chev">▾</span>
      </button>
      <span className="env-right">
        <span className="g">·</span> {rightText}
      </span>

      {菜单 === null ? null : (
        <div className="env-menu" role="menu">
          {菜单 === 'env' ? (
            <>
              <div className="env-menu-head">执行环境</div>
              <div className="env-item on" role="menuitem" aria-current="true">
                <span>◻ 本地机</span><span className="check">✓</span>
              </div>
              <div className="env-item" aria-disabled="true" title="大罗只在本机执行">
                <span>☁ 远端执行</span><span className="tag">未支持</span>
              </div>
              <div className="env-note">执行环境 = `serve` 进程所在机器；切换远端/沙箱未实现。</div>
            </>
          ) : null}

          {菜单 === 'dir' ? (
            <>
              <div className="env-menu-head">切换工作目录</div>
              {错误 === null ? null : <div className="env-error">{错误}</div>}
              {工作区s === null ? <div className="env-note">读取工作区列表…</div> : null}
              {(工作区s?.workspaces ?? []).map((条目) => (
                <button
                  key={`${条目.workspaceId}-${条目.root}`}
                  className={条目.active ? 'env-item on' : 'env-item'}
                  role="menuitem"
                  disabled={忙 || !条目.exists || 条目.active}
                  title={条目.exists ? 条目.root : `${条目.root}（目录不在）`}
                  onClick={() => { void 切到工作区(条目.root) }}
                >
                  <span className="env-item-main">
                    <span>{条目.name}</span>
                    <span className="path">{条目.root}</span>
                  </span>
                  {条目.active ? <span className="check">✓</span> : !条目.exists ? <span className="tag">目录不在</span> : null}
                </button>
              ))}
              {工作区s !== null && (工作区s.workspaces ?? []).length === 0 ? <div className="env-note">还没有登记过其他工作区。</div> : null}
              {桌面 === null ? null : (
                <button
                  className="env-item"
                  role="menuitem"
                  disabled={忙}
                  title="打开系统对话框；可在里面新建文件夹"
                  onClick={() => { void 打开文件夹() }}
                >
                  <span className="env-item-main">
                    <span>打开文件夹…</span>
                    <span className="path">系统对话框里可新建目录</span>
                  </span>
                </button>
              )}
              <div className="env-note">切换会重建按根缓存的工具/索引；有会话在跑时会被拒绝。</div>
            </>
          ) : null}

          {菜单 === 'branch' ? (
            <>
              <div className="env-menu-head">切换分支</div>
              {错误 === null ? null : <div className="env-error">{错误}</div>}
              {分支s === null ? <div className="env-note">读取分支列表…</div> : null}
              {分支s !== null && !分支s.isRepo ? <div className="env-note">当前工作目录不是 git 仓库。</div> : null}
              {分支s !== null && 分支s.isRepo && 分支s.error !== undefined ? <div className="env-error">{分支s.error}</div> : null}
              {(分支s?.branches ?? []).map((条目) => (
                <button
                  key={条目.name}
                  className={条目.current ? 'env-item on' : 'env-item'}
                  role="menuitem"
                  disabled={忙 || 条目.current}
                  onClick={() => { void 切到分支(条目.name) }}
                >
                  <span>{条目.name}</span>
                  {条目.current ? <span className="check">✓</span> : null}
                </button>
              ))}
              {分支s !== null && 分支s.isRepo && 分支s.branches.length === 0 ? <div className="env-note">没有本地分支。</div> : null}
              <div className="env-note">切分支会改整棵工作树；有会话在跑时会被拒绝。</div>
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}
