import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { GitFacts } from '../src/api.ts'
import { EnvironmentCardView, 分支方向, 环境摘要 } from '../src/components/dock/EnvironmentCard.tsx'
import type { WorkspaceInfo } from '../src/envApi.ts'

/**
 * **[AC-71] 右栏 Environment 卡（`D-24` 第十二刀）**：
 * 只读展示服务端两份事实（`/workspaces` + `/git`）；读不到不编路径，不是 git 仓库不编分支名，
 * 参考设计里的「Save」**不做**（环境没有可保存的草稿，摆一个就是假 affordance）。
 */
const 工作区: WorkspaceInfo = {
  root: '/Users/zhangzhi/Documents/myproject/daluo',
  name: 'daluo',
  roots: [],
  lastActive: null,
  registered: true,
}

const git = (over: Partial<GitFacts> = {}): GitFacts => ({
  isRepo: true,
  root: '/Users/zhangzhi/Documents/myproject/daluo',
  branch: 'master',
  changed: [],
  ...over,
})

const 画 = (事实: ReturnType<typeof 环境摘要>, 占位?: string): string =>
  renderToStaticMarkup(
    createElement(EnvironmentCardView, {
      事实,
      ...(占位 === undefined ? {} : { 占位 }),
      onReveal: () => undefined,
    }),
  )

describe('[AC-71] Environment 卡', () => {
  it('★ 归一：仓库态给分支/领先/落后/改动数；非仓库不编分支', () => {
    expect(环境摘要(null, git())).toBeNull()
    const 仓 = 环境摘要(工作区, git({ ahead: 8, behind: 2, changed: [{ path: 'a', index: ' ', worktree: 'M' }] }))!
    expect(仓).toMatchObject({ isRepo: true, 分支: 'master', ahead: 8, behind: 2, 改动: 1 })
    const 非仓 = 环境摘要(工作区, git({ isRepo: false, branch: undefined }))!
    expect(非仓.isRepo).toBe(false)
    expect(非仓.分支).toBeUndefined()
  })

  it('★ detached：有名字用名字，没名字如实写 detached（不编上游）', () => {
    expect(环境摘要(工作区, git({ detached: true, branch: undefined }))!.分支).toBe('detached')
    expect(环境摘要(工作区, git({ detached: true, branch: 'v1.0' }))!.分支).toBe('v1.0')
  })

  it('★ 文案：分支 + 方向 + 改动数；非仓库说清楚', () => {
    const 仓 = 环境摘要(工作区, git({ ahead: 8, changed: [{ path: 'a', index: ' ', worktree: 'M' }] }))!
    expect(分支方向(仓)).toBe('master ↑8 · 1 个改动')
    expect(分支方向(环境摘要(工作区, git({ isRepo: false, branch: undefined }))!)).toBe('不是 git 仓库')
  })

  it('★ 渲染：名称/路径/分支/改动 + 在 Finder 中显示；**没有 Save**', () => {
    const html = 画(环境摘要(工作区, git({ ahead: 3 }))!)
    expect(html).toContain('环境')
    expect(html).toContain('daluo')
    expect(html).toContain('/Users/zhangzhi/Documents/myproject/daluo')
    expect(html).toContain('master ↑3')
    expect(html).toContain('在 Finder 中显示')
    expect(html, '★ 不做假 Save：环境没有可保存的草稿').not.toContain('保存')
  })

  it('★ 读不到工作区 ⇒ 显示占位，不编造路径', () => {
    const html = 画(null, '读不到工作区信息')
    expect(html).toContain('读不到工作区信息')
    expect(html).not.toContain('/Users/')
    expect(html).not.toContain('在 Finder 中显示')
  })

  it('★ 非仓库 ⇒ 显示「不是 git 仓库」，不显示分支名', () => {
    const html = 画(环境摘要(工作区, git({ isRepo: false, branch: undefined }))!)
    expect(html).toContain('不是 git 仓库')
    expect(html).not.toContain('master')
  })
})
