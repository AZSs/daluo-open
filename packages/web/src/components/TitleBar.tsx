import { useEffect, useState } from 'react'

import { openExternal } from '../api.ts'
import { 取桌面桥 } from '../desktopBridge.ts'
import { fetchWorkspaceInfo, switchWorkspace } from '../envApi.ts'
import { Icon } from '../icons.tsx'
import { 回到首页 } from '../workspaceNavigation.ts'

/**
 * **桌面端自绘标题栏**（模块 23 帧 11）：只在 macOS 桌面壳里渲染。
 *
 * 与 web 的差异**只放在壳层**：三栏 / 输入卡 / 图标 / 配色与 web 逐字相同，这一条 34px 的带子
 * 负责三件壳层才有的事：
 * ① 说明「这个窗口开的是哪个项目」（项目名 + 根路径）—— 多窗口时这是唯一常驻读数；
 * ② 原生目录选择（切换工作目录，走 preload 桥 → `POST /workspace` → 重载装配）；
 * ③ 在 Finder 中显示当前项目、新窗口开另一个项目。
 *
 * 为什么 web 端返回 `null`：这三条能力都来自 Electron 桥，浏览器里没有桥就没有能力；
 * 摆一排禁用按钮等于空壳。远端窗口同理——本机 Finder / 目录选择在远端项目上是错的，
 * 所以只保留通用的「新窗口」。
 *
 * 拖动：整条是 `-webkit-app-region: drag`，按钮区单独 `no-drag`（双击标题栏由系统做最大化）。
 */
export function TitleBar() {
  const 桥 = typeof window === 'undefined' ? null : 取桌面桥(window)
  const [工作区, set工作区] = useState<{ readonly name: string; readonly root: string } | null>(null)
  const [提示, set提示] = useState<string | null>(null)
  const [忙, set忙] = useState(false)

  useEffect(() => {
    if (桥 === null) return
    let 活 = true
    void fetchWorkspaceInfo()
      .then((信息) => { if (活) set工作区({ name: 信息.name, root: 信息.root }) })
      .catch(() => undefined)
    return () => { 活 = false }
  }, [桥])

  // 本地窗口才画（web / 非 macOS / 老 preload 一律 null）
  if (桥 === null || 桥.平台 !== 'darwin') return null
  const 远端 = 桥.远程 === true

  const 换目录 = async (): Promise<void> => {
    set提示(null)
    const 选中 = await 桥.pickDirectory()
    if (选中 === null) return
    set忙(true)
    try {
      await switchWorkspace(选中)
      // 装配按工作区根重建（与 `EnvBar` 的切根同一条路）；回首页清掉旧根里的 ?session=。
      回到首页()
    } catch (error) {
      set提示(error instanceof Error ? error.message : String(error))
      set忙(false)
    }
  }

  const 找Finder = async (): Promise<void> => {
    set提示(null)
    try {
      await openExternal({ target: 'finder' })
    } catch (error) {
      set提示(error instanceof Error ? error.message : String(error))
    }
  }

  const 开新窗 = async (): Promise<void> => {
    set提示(null)
    const ok = await 桥.新窗口?.()
    if (ok === false) set提示('这个版本的桌面壳不支持新窗口')
  }

  return (
    <div className="titlebar" role="presentation">
      {/* 原生红绿灯由 `hiddenInset` 内嵌在这里；留给它们的位置，页面不画假的 */}
      <span className="tb-lights" aria-hidden="true" />
      <span className="tb-title">
        <b className="tb-name">大罗</b>
        {工作区 === null ? null : <span>· {工作区.name}</span>}
        {工作区 === null ? null : <span className="tb-path" title={工作区.root}>{工作区.root}</span>}
      </span>
      <span className="grow" />
      {提示 === null ? null : <span className="tb-err" title={提示}>{提示}</span>}
      <span className="tb-actions">
        {远端 ? null : (
          <>
            <button className="tb-btn" type="button" disabled={忙} title="原生目录选择：切换这个窗口的工作目录" onClick={() => { void 换目录() }}>
              <Icon name="folder" className="sm" />打开工作目录
            </button>
            <button className="tb-btn" type="button" title="在 Finder 中显示当前项目" onClick={() => { void 找Finder() }}>
              <Icon name="external" className="sm" />Finder
            </button>
          </>
        )}
        {桥.新窗口 === undefined ? null : (
          <button className="tb-btn" type="button" title="新窗口开另一个项目" onClick={() => { void 开新窗() }}>
            <Icon name="window" className="sm" />新窗口
          </button>
        )}
      </span>
    </div>
  )
}
