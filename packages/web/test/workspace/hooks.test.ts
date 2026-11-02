/**
 * 接线 hook 的**最小判据**（SSR：`useState` 会跑、`useEffect` 不跑——所以只断「初始态」这一面）。
 *
 * 交互面不在这里判：本仓 `.ts` + 无 jsdom 的约束下点不了真 DOM。行为面在
 * `data.test.ts`（回包/失败/该不该 reload 全是纯函数）与 `views.test.ts`（回调参数）两侧夹住；
 * 这里只钉两条最容易在接线时弄错的：**挂上就收起**、**初始渲染不发请求**。
 */
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import type { WorkspaceApi } from '../../src/workspace/api.ts'
import { useWorkspaceSwitcher } from '../../src/workspace/hooks.ts'
import { WorkspaceMenu, WorkspacePicker } from '../../src/workspace/views.tsx'

/** 每条端点都记一次调用；断「初始渲染不许自己发请求」。 */
function spyApi(): WorkspaceApi & { calls: string[] } {
  const calls: string[] = []
  const mark = (name: string): void => {
    calls.push(name)
  }
  return {
    calls,
    loadWorkspace: async () => {
      mark('loadWorkspace')
      return { root: '/p', name: 'p', roots: ['/'], lastActive: null, registered: true }
    },
    loadWorkspaces: async () => {
      mark('loadWorkspaces')
      return { active: '/p', workspaces: [] }
    },
    listDirs: async () => {
      mark('listDirs')
      return { path: '/p', dirs: [], truncated: false }
    },
    switchTo: async () => {
      mark('switchTo')
      return { root: '/p', name: 'p', workspaceId: 'w', registered: true }
    },
    unregister: async () => {
      mark('unregister')
      return {}
    },
  }
}

function Harness(props: { api: WorkspaceApi; activeRoot?: string }): ReactNode {
  const ws = useWorkspaceSwitcher({ api: props.api, activeRoot: props.activeRoot })
  return createElement('div', null, createElement(WorkspaceMenu, ws.menu), createElement(WorkspacePicker, ws.picker))
}

describe('useWorkspaceSwitcher：挂上即收起、初始不取数', () => {
  it('★ 初始渲染：菜单与 picker 都 hidden，且一条请求都不发（打开才现问，旧页同款）', () => {
    const api = spyApi()
    const html = renderToStaticMarkup(createElement(Harness, { api, activeRoot: '/Users/z/daluo' }))
    expect(html.match(/hidden=""/g)).toHaveLength(2)
    expect(html).toContain('id="wsmenu"')
    expect(html).toContain('id="picker"')
    expect(api.calls).toEqual([])
  })

  it('★ trigger 摊给侧栏工作区行：role/tabIndex/aria-haspopup 齐全，aria-expanded 跟菜单走', () => {
    const api = spyApi()
    // 直接断 hook 的返回形状：SSR 里拿不到返回对象，所以用一个只吐 trigger 属性的组件把它摊出来
    function TriggerOnly(props: { api: WorkspaceApi }): ReactNode {
      const ws = useWorkspaceSwitcher({ api: props.api })
      return createElement('div', { role: ws.trigger.role, tabIndex: ws.trigger.tabIndex, 'aria-haspopup': ws.trigger['aria-haspopup'], 'aria-expanded': ws.trigger['aria-expanded'] })
    }
    const html = renderToStaticMarkup(createElement(TriggerOnly, { api }))
    expect(html).toContain('role="button"')
    expect(html).toContain('tabindex="0"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
  })
})
