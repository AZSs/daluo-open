/**
 * 右栏「环境」卡（`D-24` 第十二刀，参照右侧面板的 Environment 卡）。
 *
 * 只读展示**服务端两份现成事实**：`/workspaces` 的当前根 + `/git` 的分支/改动——
 * 不在前端另算一份工作区或分支（那会与 EnvBar、会话摘要各说一套）。
 *
 * 它**不做**参照设计里的「Save」：我们的环境没有可保存的草稿（切换工作区/分支在服务端立即生效，
 * 且有会话在跑时会 409），摆一个 Save 就是假 affordance。
 *
 * 与 EnvBar 的分工：EnvBar 是**输入区旁**的轻量芯片 + 切换入口（空态页）；
 * 这里是**右栏**的完整卡片（名称/路径/分支/改动 + 在 Finder 中显示）。两处信息同源。
 */
import { useEffect, useState } from 'react'

import { fetchGitFacts, openExternal, type GitFacts } from '../../api.ts'
import { fetchWorkspaceInfo, type WorkspaceInfo } from '../../envApi.ts'

/** 归一后的卡上事实（纯函数产物；判据直接喂它）。 */
export interface 环境事实 {
  readonly 路径: string
  readonly 名称: string
  readonly isRepo: boolean
  readonly 分支?: string
  readonly detached: boolean
  readonly ahead: number
  readonly behind: number
  readonly 改动: number
}

/**
 * 两份服务端事实 → 卡上事实。**读不到工作区就不编**（返回 null，卡片显示占位）；
 * 不是 git 仓库时**不编分支名**（`分支` 不出现，卡上写「不是 git 仓库」）。
 */
export function 环境摘要(info: WorkspaceInfo | null, facts: GitFacts | null): 环境事实 | null {
  if (info === null) return null
  const isRepo = facts?.isRepo === true
  const 分支 = isRepo
    ? (facts?.detached === true ? (facts?.branch !== undefined && facts?.branch !== '' ? facts.branch : 'detached') : facts?.branch)
    : undefined
  return {
    路径: info.root,
    名称: info.name,
    isRepo,
    ...(分支 === undefined || 分支 === '' ? {} : { 分支 }),
    detached: facts?.detached === true,
    ahead: facts?.ahead ?? 0,
    behind: facts?.behind ?? 0,
    改动: facts?.changed.length ?? 0,
  }
}

/** 分支 + 领先/落后（只显示非零项；`detached` 时不编 upstream 关系）。 */
export function 分支方向(事实: 环境事实): string {
  if (!事实.isRepo) return '不是 git 仓库'
  const 方向 = [事实.ahead > 0 ? `↑${String(事实.ahead)}` : '', 事实.behind > 0 ? `↓${String(事实.behind)}` : '']
    .filter((x) => x !== '')
    .join(' ')
  const 分支 = 事实.分支 ?? (事实.detached ? 'detached' : '未知分支')
  return `${分支}${方向 === '' ? '' : ` ${方向}`} · ${String(事实.改动)} 个改动`
}

export function EnvironmentCardView({
  事实,
  占位 = '读取环境…',
  onReveal,
}: {
  readonly 事实: 环境事实 | null
  /** `事实` 为空时的说明（加载中 / 读不到——不编路径）。 */
  readonly 占位?: string
  readonly onReveal?: () => void
}) {
  return (
    <section className="env-card" aria-label="环境">
      <div className="env-card-head">
        <span className="env-card-title">环境</span>
        {事实 === null ? null : <span className="env-card-chip">本机</span>}
      </div>
      {事实 === null ? (
        <div className="env-card-note">{占位}</div>
      ) : (
        <>
          <div className="env-card-row">
            <span className="env-card-name">{事实.名称}</span>
            <span className="env-card-path" title={事实.路径}>{事实.路径}</span>
          </div>
          <div className="env-card-meta">{分支方向(事实)}</div>
        </>
      )}
      {事实 === null || onReveal === undefined ? null : (
        <button type="button" className="env-card-act" onClick={onReveal}>在 Finder 中显示</button>
      )}
    </section>
  )
}

/** 接线：拉两份服务端事实（都失败也不弹错——环境卡是辅助信息）。 */
export function EnvironmentCard() {
  const [事实, set事实] = useState<环境事实 | null>(null)
  const [占位, set占位] = useState('读取环境…')
  useEffect(() => {
    let 活 = true
    void Promise.all([
      fetchWorkspaceInfo(),
      fetchGitFacts().catch(() => null),
    ])
      .then(([info, facts]) => {
        if (!活) return
        const 摘要 = 环境摘要(info, facts)
        if (摘要 === null) {
          set占位('读不到工作区信息')
          return
        }
        set事实(摘要)
      })
      .catch(() => {
        if (活) set占位('读不到工作区信息')
      })
    return () => { 活 = false }
  }, [])
  const 显示 = (): void => {
    // 工作区相对路径 `.` = 根；服务端自己挡越界（与 Preview/ContextMenu 同一个端点）
    void openExternal({ target: 'finder', path: '.', reveal: true }).catch(() => undefined)
  }
  return <EnvironmentCardView 事实={事实} 占位={占位} onReveal={显示} />
}
