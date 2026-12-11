import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Sidebar } from '../src/components/Sidebar.tsx'
import { WorkspaceError, WorkspaceMenu, WorkspacePicker, WorkspacePickerView, 可选工作区, 载入工作区, 切换并回首页 } from '../src/components/WorkspacePicker.tsx'
import type { WorkspacesInfo } from '../src/envApi.ts'

const 列表: WorkspacesInfo = {
  active: '/proj/a',
  workspaces: [
    { workspaceId: 'active', name: 'a', root: '/proj/a', active: true, exists: true },
    { workspaceId: 'b', name: 'b', root: '/proj/b', active: false, exists: true },
    { workspaceId: 'dead', name: 'dead', root: '/proj/dead', active: false, exists: false },
  ],
}

describe('侧栏工作区入口（GitHub #122）', () => {
  it('★ 浏览器渲染就有可发现的切换按钮（不依赖桌面桥），显示当前工作区名', () => {
    const html = renderToStaticMarkup(createElement(WorkspacePicker, { activeName: 'a' }))
    expect(html).toContain('aria-label="切换工作区"')
    expect(html).toContain('>a<')
    expect(html).toContain('title="切换工作区"')
    expect(html, '未点开时不渲染菜单').not.toContain('工作区列表')
  })

  it('★ 菜单列出登记工作区：当前项标记、目录不存在/当前/忙碌禁用', () => {
    const html = renderToStaticMarkup(
      createElement(WorkspaceMenu, {
        workspaces: 列表,
        busy: false,
        onSwitch: () => undefined,
      }),
    )
    expect(html).toContain('aria-label="工作区列表"')
    expect(html).toContain('aria-current="true"')
    expect(html).toContain('/proj/b')
    expect(html).toContain('目录不在')
    expect(html).toContain('切换会重建按根缓存的工具/索引')
    const 按钮 = (id: string): string => html.match(new RegExp(`<button[^>]*data-workspace="${id}"[^>]*>`))?.[0] ?? ''
    expect(按钮('active'), '当前项不能点').toContain('disabled')
    expect(按钮('dead'), '目录不存在不能点').toContain('disabled')
    expect(按钮('b'), '可切换项必须可点').not.toContain('disabled')
  })

  it('★ 侧栏菜单也能移除坏条目：主行禁用、移除按钮可用', () => {
    const html = renderToStaticMarkup(
      createElement(WorkspaceMenu, {
        workspaces: 列表,
        busy: false,
        removingId: null,
        onSwitch: () => undefined,
        onRemove: () => undefined,
      }),
    )
    expect(html).toContain('aria-label="移除 dead"')
    const dead = html.match(/<button[^>]*data-workspace="dead"[^>]*>/)?.[0] ?? ''
    expect(dead).toContain('disabled')
    const remove = html.match(/<button[^>]*aria-label="移除 dead"[^>]*>/)?.[0] ?? ''
    expect(remove).not.toContain('disabled')
    expect(html).toContain('env-menu-scroll')
    expect(html).toContain('env-menu-foot')
  })

  it('★ 错误提示在菜单外常驻：菜单被外点/Escape 关掉后原话仍可见', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceError, { message: '有会话在跑：不能切工作区' }))
    expect(html).toContain('role="alert"')
    expect(html).toContain('有会话在跑：不能切工作区')
    expect(renderToStaticMarkup(createElement(WorkspaceError, { message: null }))).toBe('')
  })

  it('★ 真实 Picker 视图：菜单关闭时错误仍渲染为 alert（不靠菜单子树）', () => {
    const html = renderToStaticMarkup(createElement(WorkspacePickerView, {
      activeName: 'a',
      open: false,
      workspaces: null,
      error: '有会话在跑：不能切工作区',
      busy: false,
      containerRef: { current: null },
      onToggle: () => undefined,
      onSwitch: () => undefined,
    }))
    expect(html).toContain('role="alert"')
    expect(html).toContain('有会话在跑：不能切工作区')
    expect(html).not.toContain('工作区列表')
  })

  it('★ Sidebar 无条件挂载工作区入口（浏览器路径，不依赖桌面桥）', () => {
    const 原document = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { value: { querySelector: () => null }, configurable: true })
    try {
      const html = renderToStaticMarkup(createElement(Sidebar, {
        groups: [{ root: '/proj/a', name: 'a', active: true, exists: true, sessions: [] }],
        activeName: null,
        loading: false,
        loadError: null,
        onNewChat: () => undefined,
        onSelect: () => undefined,
        onRename: async () => undefined,
        onDelete: async () => undefined,
        onPin: async () => undefined,
        onArchive: async () => undefined,
        onLabels: async () => undefined,
        onReload: () => undefined,
        onOpenSettings: () => undefined,
      }))
      expect(html).toContain('aria-label="切换工作区"')
      expect(html).toContain('>a<')
    } finally {
      if (原document === undefined) delete (globalThis as { document?: unknown }).document
      else Object.defineProperty(globalThis, 'document', 原document)
    }
  })

  it('★ 交互接线闸：按钮 onClick / 外点 / Escape / 禁用守卫都在源码里', () => {
    const sidebar = readFileSync(new URL('../src/components/Sidebar.tsx', import.meta.url), 'utf8')
    const picker = readFileSync(new URL('../src/components/WorkspacePicker.tsx', import.meta.url), 'utf8')
    expect(sidebar).toContain('import { WorkspacePicker }')
    expect(sidebar).toContain('<WorkspacePicker activeName=')
    expect(picker).toContain('onClick={onToggle}')
    expect(picker).toContain("document.addEventListener('mousedown'")
    expect(picker).toContain("document.addEventListener('keydown'")
    expect(picker).toContain("if (容器.current?.contains(event.target as Node) === false) setOpen(false)")
    expect(picker).toContain("if (event.key !== 'Escape') return")
    expect(picker).toContain('setOpen(false)')
    expect(picker).toContain('if (failure !== null) { setError(failure); setOpen(false) }')
    expect(picker).toContain('if (可选工作区(entry, busy)) onSwitch(entry)')
    expect(picker).toContain('const result = await 载入工作区()')
    expect(picker).toContain('unregisterWorkspace(entry.workspaceId)')
    expect(picker).toContain('set删除中(entry.workspaceId)')
    expect(picker).toContain('setWorkspaces(result.workspaces)')
    expect(picker).toContain('setError(result.error)')
    expect(picker).toContain('if (result.closeMenu) setOpen(false)')
    expect(picker).toContain("import { 回到首页 } from '../workspaceNavigation.ts'")
    expect(picker).toContain('await 切换并回首页(entry.root)')
    expect(picker.match(/^\s*回到首页\(\)$/gm)?.length, '主入口成功去向固定为共享回首页').toBe(1)
    const envBar = readFileSync(new URL('../src/components/EnvBar.tsx', import.meta.url), 'utf8')
    const titleBar = readFileSync(new URL('../src/components/TitleBar.tsx', import.meta.url), 'utf8')
    const dock = readFileSync(new URL('../src/components/Dock.tsx', import.meta.url), 'utf8')
    for (const [name, source, count] of [['EnvBar', envBar, 2], ['TitleBar', titleBar, 1], ['Dock', dock, 1]] as const) {
      expect(source, `${name} 必须导入共享导航`).toMatch(/import \{ 回到首页 \} from '\.\.?\/workspaceNavigation\.ts'/)
      expect(source.match(/回到首页\(\)/g)?.length, `${name} 的切根收尾必须回首页`).toBe(count)
    }
  })

  it('★ 加载工作区失败：清旧列表、收菜单、返回服务端原话', async () => {
    const 成功 = await 载入工作区(async () => 列表)
    expect(成功).toEqual({ workspaces: 列表, error: null, closeMenu: false })
    for (const message of ['有会话在跑：不能切工作区', '读取工作区失败']) {
      const 失败 = await 载入工作区(async () => { throw new Error(message) })
      expect(失败).toEqual({ workspaces: null, error: message, closeMenu: true })
    }
  })

  it('★ 可选工作区：忙碌 / 当前 / 目录不存在一律不可点', () => {
    expect(可选工作区(列表.workspaces[0]!, false), '当前项').toBe(false)
    expect(可选工作区(列表.workspaces[2]!, false), '目录不存在').toBe(false)
    expect(可选工作区(列表.workspaces[1]!, true), '切换中').toBe(false)
    expect(可选工作区(列表.workspaces[1]!, false), '正常项').toBe(true)
  })

  it('★ 切换成功才回首页清旧 session；409/越界失败返回原话且不跳转', async () => {
    const 原location = Object.getOwnPropertyDescriptor(globalThis, 'location')
    Object.defineProperty(globalThis, 'location', { value: { href: '/?session=old.jsonl' }, configurable: true })
    try {
      const 成功: string[] = []
      await expect(切换并回首页('/proj/b', async (path) => { 成功.push(`switch:${path}`) })).resolves.toBeNull()
      expect(成功).toEqual(['switch:/proj/b'])
      expect((globalThis as unknown as { location: { href: string } }).location.href).toBe('/')

      for (const message of ['有会话在跑：不能切工作区', '路径不在工作区内']) {
        ;(globalThis as unknown as { location: { href: string } }).location.href = '/?session=old.jsonl'
        const failure = await 切换并回首页('/etc', async () => { throw new Error(message) })
        expect(failure).toBe(message)
        expect((globalThis as unknown as { location: { href: string } }).location.href, `${message} 时不能假装切成功并跳转`).toBe('/?session=old.jsonl')
      }
    } finally {
      if (原location === undefined) delete (globalThis as { location?: unknown }).location
      else Object.defineProperty(globalThis, 'location', 原location)
    }
  })
})
