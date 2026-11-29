/**
 * 面板数据层：把旧 `Dock.tsx` 里"与布局无关"的那部分搬出来（git facts、变更文件、终端统计）。
 *
 * 为什么单独抽：`Dock.tsx` 不只是外壳，它还自己轮询 git facts、算改动字母、收终端统计。
 * 换壳时如果直接删 `Dock`，这些数据加载会一起消失；所以先把数据与外壳分开，
 * 外壳交给 `components/workbench/Regions.tsx`，数据由这里供。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'

import { fetchGitFacts, type GitFacts } from '../../api.ts'
import { ChangesTab } from '../dock/ChangesTab.tsx'
import { FilesTab } from '../dock/FilesTab.tsx'
import { RewindPanel } from '../dock/RewindPanel.tsx'
import { TerminalTab } from '../dock/TerminalTab.tsx'
import { 改动字母 } from '../../dock.ts'
import type { 面板摘要输入 } from '../../workbench/regions/registry.ts'
import type { 面板id } from '../../workbench/regions/types.ts'

export interface 面板数据选项 {
  readonly workspaceRoot: string
  readonly session: string | null
  readonly openFileSignal: { readonly path: string; readonly line: number; readonly rel?: string; readonly nonce: number } | null
  readonly onOpenSession?: ((name: string) => void) | undefined
}

export interface 面板数据 {
  readonly 面板内容: Readonly<Record<Exclude<面板id, 'sessions'>, React.ReactNode>>
  readonly 面板摘要数据: Readonly<Partial<Record<面板id, 面板摘要输入>>>
}

const 轮询间隔ms = 10_000

export function useDockPanels(选项: 面板数据选项): 面板数据 {
  const { workspaceRoot, session, openFileSignal, onOpenSession } = 选项
  const [facts, setFacts] = useState<GitFacts | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [termStats, setTermStats] = useState({ running: 0, total: 0 })

  const loadGit = useCallback(async (): Promise<void> => {
    try {
      const 结果 = await fetchGitFacts()
      setFacts(结果)
      setGitError(null)
    } catch (cause) {
      setGitError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void loadGit()
    const 定时 = setInterval(() => {
      void loadGit()
    }, 轮询间隔ms)
    return () => {
      clearInterval(定时)
    }
  }, [loadGit])

  const changed = useMemo(() => {
    const 映射 = new Map<string, string>()
    for (const 文件 of facts?.changed ?? []) 映射.set(文件.path, 改动字母(文件))
    return 映射
  }, [facts])

  // `openFileSignal` 变化时把终端/文件面板"叫醒"的逻辑已上移到 App 的区域派发里；
  // 这里只保留把信号透传给文件树（它自己管滚动到行）。
  const 面板内容 = useMemo<面板数据['面板内容']>(
    () => ({
      files: (
        <div className="dock-body files">
          <FilesTab
            width={0}
            changed={changed}
            refreshKey={refreshKey}
            root={workspaceRoot || facts?.root || ''}
            openTarget={openFileSignal === null ? null : { path: openFileSignal.path, line: openFileSignal.line, ...(openFileSignal.rel === undefined ? {} : { rel: openFileSignal.rel }), nonce: openFileSignal.nonce }}
          />
        </div>
      ),
      term: (
        <div className="dock-body term">
          {/* 新建 PTY 由终端面板自己的「＋ / 新建终端」发起；这里不再用挂载自增信号冒充用户点击。 */}
          <TerminalTab onStats={setTermStats} createSignal={0} />
        </div>
      ),
      diff: (
        <div className="dock-body diff">
          <ChangesTab
            facts={facts}
            factsError={gitError}
            refreshKey={refreshKey}
            onRefresh={() => {
              setRefreshKey((值) => 值 + 1)
              void loadGit()
            }}
          />
        </div>
      ),
      rewind: <RewindPanel session={session} {...(onOpenSession === undefined ? {} : { onReverted: onOpenSession })} />,
    }),
    [changed, refreshKey, workspaceRoot, facts, openFileSignal, gitError, loadGit, session, onOpenSession],
  )

  const 面板摘要数据 = useMemo<面板数据['面板摘要数据']>(
    () => ({
      files: facts === null ? {} : { 变更文件数: facts.changed.length },
      term: { 终端运行中: termStats.running > 0 },
    }),
    [facts, termStats],
  )

  return { 面板内容, 面板摘要数据 }
}
