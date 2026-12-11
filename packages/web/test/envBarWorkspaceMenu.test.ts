import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { WorkspaceDirMenu } from '../src/components/EnvBar.tsx'
import type { WorkspacesInfo } from '../src/envApi.ts'

const 列表: WorkspacesInfo = {
  active: '/proj/a',
  workspaces: [
    { workspaceId: 'active', name: 'a', root: '/proj/a', active: true, exists: true },
    { workspaceId: 'dead', name: 'dead', root: '/proj/dead', active: false, exists: false },
    { workspaceId: 'live', name: 'live', root: '/proj/live', active: false, exists: true },
  ],
}

function 渲染(覆盖: Partial<Parameters<typeof WorkspaceDirMenu>[0]> = {}): string {
  return renderToStaticMarkup(createElement(WorkspaceDirMenu, {
    workspaces: 列表,
    busy: false,
    removingId: null,
    error: null,
    hasDesktop: true,
    onSwitch: () => undefined,
    onRemove: () => undefined,
    onOpenFolder: () => undefined,
    ...覆盖,
  }))
}

describe('输入卡工作区菜单：滚动 + 固定底部 + 可移除死条目', () => {
  it('★ 列表区与底部操作分家：列表可滚，打开文件夹固定在 foot', () => {
    const html = 渲染()
    expect(html).toContain('env-menu-scroll')
    expect(html).toContain('env-menu-foot')
    expect(html).toContain('打开文件夹…')
    // 打开文件夹必须在 foot 内，不能跟着长列表一起滚走
    const scroll = html.slice(html.indexOf('env-menu-scroll'), html.indexOf('env-menu-foot'))
    expect(scroll).not.toContain('打开文件夹…')
    expect(html.slice(html.indexOf('env-menu-foot'))).toContain('打开文件夹…')
  })

  it('★ 目录不在：主行不可切，但「移除」按钮可用', () => {
    const html = 渲染()
    const dead = html.match(/<button[^>]*title="\/proj\/dead（目录不在）"[^>]*>/)?.[0] ?? ''
    expect(dead).toContain('disabled')
    expect(html).toContain('aria-label="移除 dead"')
    const remove = html.match(/<button[^>]*aria-label="移除 dead"[^>]*>/)?.[0] ?? ''
    expect(remove, '坏条目必须能删').not.toContain('disabled')
    expect(html).toContain('目录不在')
  })

  it('★ 移除中：按钮禁用并显示「移除中…」；其它坏条同时禁用避免并发删', () => {
    const html = 渲染({ removingId: 'dead' })
    expect(html).toContain('移除中…')
    const remove = html.match(/<button[^>]*aria-label="移除 dead"[^>]*>/)?.[0] ?? ''
    expect(remove).toContain('disabled')
  })

  it('★ 非桌面（浏览器）不出现「打开文件夹」；错误原话固定在列表外可见', () => {
    const html = 渲染({ hasDesktop: false, error: '有会话在跑：不能切工作区' })
    expect(html).not.toContain('打开文件夹…')
    expect(html).toContain('有会话在跑：不能切工作区')
  })

  it('★ 接线：移除调用 unregister 后刷新列表；CSS 真的让列表滚动、底栏固定', () => {
    const envBar = readFileSync(new URL('../src/components/EnvBar.tsx', import.meta.url), 'utf8')
    expect(envBar).toContain('unregisterWorkspace(条目.workspaceId)')
    expect(envBar).toContain('set工作区s(await fetchWorkspaces())')
    expect(envBar).toContain("菜单 === 'dir' ? (")
    const css = readFileSync(new URL('../src/styles/app-shell.css', import.meta.url), 'utf8')
    const scroll = css.slice(css.indexOf('.env-menu-scroll'), css.indexOf('.env-menu-foot'))
    expect(scroll).toContain('overflow-y: auto')
    expect(css.slice(css.indexOf('.env-menu-foot'), css.indexOf('.env-row'))).toContain('flex: 0 0 auto')
  })
})
