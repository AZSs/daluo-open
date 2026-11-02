/**
 * 工作区菜单 / 项目选择器的**呈现骨架判据**（`.ts` + `createElement` + `renderToStaticMarkup`，无 jsdom）：
 *   · class/id 与旧页 DOM 对齐（`#wsmenu.wsmenu` 行 `.wsmrow` / `#picker.modal` 骨架）；
 *   · 行文案（当前 / 目录不在 / 末段）、`aria-current`、`gone`、移除入口只在真登记项上；
 *   · 回调参数（切根 / 移除 / 浏览 / 进入目录 / 上一层 / 选中 / 关闭）；
 *   · ★ 违规样本：失败态不许被画成「空列表 / 空目录」（那正是把故障说成事实）。
 *
 * 交互用 `test/terminal/fixtures.ts` 的宿主树工具（组件无 hooks，可以直接调函数拿树、调 handler）。
 */
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { menuRows, parseWorkspaces, type WorkspaceMenuRow } from '../../src/workspace/model.ts'
import { WorkspaceMenu, WorkspacePicker, type WorkspaceMenuProps, type WorkspacePickerProps } from '../../src/workspace/views.tsx'

import { fakeEvent, hosts, invoke, propOf, textOf, type Host } from '../terminal/fixtures.ts'

function 菜单行(): WorkspaceMenuRow[] {
  const entries = parseWorkspaces({
    workspaces: [
      { workspaceId: 'active', name: 'daluo', root: '/Users/z/daluo', active: true, exists: true },
      { workspaceId: 'w-1', name: 'other', root: '/Users/z/other', active: false, exists: true },
      { workspaceId: 'w-2', name: 'gone', root: '/Users/z/gone', active: false, exists: false },
    ],
  })
  if (entries === null) throw new Error('样本回包必须能被解析')
  return menuRows(entries)
}

function menuProps(patch: Partial<WorkspaceMenuProps> = {}): WorkspaceMenuProps {
  return {
    open: true,
    rows: 菜单行(),
    note: '',
    loading: false,
    onSwitch: () => undefined,
    onUnregister: () => undefined,
    onBrowse: () => undefined,
    onClose: () => undefined,
    ...patch,
  }
}

function 按钮(node: ReactNode, 文案: string): Host {
  const found = hosts(node, 'button').find((button) => textOf(button).includes(文案))
  if (found === undefined) throw new Error(`没有文案含「${文案}」的按钮`)
  return found
}

function 全部按钮(node: ReactNode): Host[] {
  return hosts(node, 'button')
}

describe('WorkspaceMenu：骨架与旧页 class/id', () => {
  it('★ 收起时 hidden、展开时去掉 hidden；id/class 与旧页一致', () => {
    const closed = renderToStaticMarkup(createElement(WorkspaceMenu, menuProps({ open: false })))
    expect(closed).toContain('id="wsmenu"')
    expect(closed).toContain('class="wsmenu"')
    expect(closed).toContain('hidden=""')

    const open = renderToStaticMarkup(createElement(WorkspaceMenu, menuProps()))
    expect(open).not.toContain('hidden=""')
    expect(open).toContain('class="wsmenu"')
  })

  it('★ 三行：当前项 aria-current=true，目录不在项带 gone，小字逐字（当前 / 目录不在 / 末段）', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceMenu, menuProps()))
    expect(html.match(/class="wsmrow"/g)).toHaveLength(3)
    expect(html).toMatch(/aria-current="true"[^>]*>daluo<span class="wsm-sub">当前<\/span>/)
    expect(html).toMatch(/class="gone"[^>]*>gone<span class="wsm-sub">目录不在<\/span>/)
    expect(html).toContain('other<span class="wsm-sub">other</span>')
    // 最后一项才是「浏览目录…」（旧页 page.js:1464）
    expect(html.indexOf('other<span')).toBeLessThan(html.indexOf('浏览目录…'))
  })

  it('★ 移除入口只给真登记项：活动根/当前项没有 wsmdel（假 affordance 不许摆）', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceMenu, menuProps()))
    expect(html.match(/class="wsmdel"/g)).toHaveLength(2) // w-1 / w-2
    expect(html).toContain('aria-label="移除登记：other"')
    expect(html).toContain('title="移除这条工作区登记（目录里的会话文件不动，只是不再出现在菜单里）"')
    expect(html).not.toContain('移除登记：daluo')
  })

  it('★ 「浏览目录…」带「登记新项目」小字', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceMenu, menuProps()))
    expect(html).toMatch(/浏览目录…<span class="wsm-sub">登记新项目<\/span>/)
  })
})

describe('WorkspaceMenu：交互（回调参数）', () => {
  it('★ 点非当前行 ⇒ 先收菜单再 onSwitch(root)；点当前行 ⇒ 只收菜单，不重复切', () => {
    const onSwitch = vi.fn()
    const onClose = vi.fn()
    const node = WorkspaceMenu(menuProps({ onSwitch, onClose }))

    invoke(按钮(node, 'other'), 'onClick')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onSwitch).toHaveBeenCalledWith('/Users/z/other')

    invoke(按钮(node, 'daluo'), 'onClick')
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onSwitch).toHaveBeenCalledTimes(1) // 当前项不再 POST 一次
  })

  it('★ 点「移除」⇒ onUnregister(整行)、stopPropagation、且不触发切根', () => {
    const onSwitch = vi.fn()
    const onUnregister = vi.fn()
    const node = WorkspaceMenu(menuProps({ onSwitch, onUnregister }))
    const del = 全部按钮(node).find((button) => textOf(button) === '移除')
    if (del === undefined) throw new Error('没有「移除」按钮')
    const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() }
    invoke(del, 'onClick', event)
    expect(event.stopPropagation).toHaveBeenCalledTimes(1)
    expect(onUnregister).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w-1' }))
    expect(onSwitch).not.toHaveBeenCalled()
  })

  it('★ 点「浏览目录…」⇒ onBrowse + 先收菜单', () => {
    const onBrowse = vi.fn()
    const onClose = vi.fn()
    const node = WorkspaceMenu(menuProps({ onBrowse, onClose }))
    invoke(按钮(node, '浏览目录…'), 'onClick')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onBrowse).toHaveBeenCalledTimes(1)
  })
})

describe('WorkspaceMenu：加载/失败态（★ 违规样本）', () => {
  it('★ 违规样本：读不到工作区列表 ⇒ 画提示行（不许把失败画成空菜单/「没有工作区」）', () => {
    const note = '读不到工作区列表：回执不认'
    const html = renderToStaticMarkup(createElement(WorkspaceMenu, menuProps({ rows: [], note })))
    expect(html).toContain(note)
    // 浏览目录… 仍在（它不是数据，失败时也不能丢——否则用户连改走目录浏览的路都没了）
    expect(html).toContain('浏览目录…')
    // 不撒没有服务端依据的空态话术
    expect(html).not.toContain('没有已登记的工作区')
    expect(html).not.toContain('（这里没有')
  })

  it('★ 加载中画「读取中…」，且不和失败提示混在一起', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceMenu, menuProps({ rows: [], loading: true })))
    expect(html).toContain('读取中…')
    const failed = renderToStaticMarkup(
      createElement(WorkspaceMenu, menuProps({ rows: [], loading: false, note: '切不过去：回执不认（HTTP 200）' })),
    )
    expect(failed).toContain('切不过去：回执不认（HTTP 200）')
  })
})

function pickerProps(patch: Partial<WorkspacePickerProps> = {}): WorkspacePickerProps {
  return {
    open: true,
    listing: {
      path: '/Users/z',
      parent: '/Users',
      dirs: [
        { name: 'projects', path: '/Users/z/projects' },
        { name: 'tmp', path: '/Users/z/tmp' },
      ],
      truncated: false,
    },
    note: '',
    busy: false,
    onEnter: () => undefined,
    onUp: () => undefined,
    onChoose: () => undefined,
    onClose: () => undefined,
    ...patch,
  }
}

describe('WorkspacePicker：骨架与旧页 class/id', () => {
  it('★ 收起 hidden；展开是对话框语义 + 旧页骨架（phead/ppath/plist/pfoot）', () => {
    const closed = renderToStaticMarkup(createElement(WorkspacePicker, pickerProps({ open: false })))
    expect(closed).toContain('id="picker"')
    expect(closed).toContain('class="modal"')
    expect(closed).toContain('hidden=""')

    const html = renderToStaticMarkup(createElement(WorkspacePicker, pickerProps()))
    expect(html).not.toContain('hidden=""')
    expect(html).toContain('role="dialog" aria-label="选择项目目录"')
    expect(html).toContain('class="phead"')
    expect(html).toContain('id="picker-path"')
    expect(html).toContain('/Users/z')
    expect(html).toContain('id="picker-list"')
    expect(html).toContain('id="picker-note"')
    expect(html).toContain('id="picker-choose"')
    expect(html).toContain('选中此目录')
  })

  it('★ 列表：上一层 + 子目录（名字带 /）；有 parent 才画「↑ 上一层」', () => {
    const html = renderToStaticMarkup(createElement(WorkspacePicker, pickerProps()))
    expect(html).toContain('↑ 上一层')
    expect(html).toContain('projects/')
    expect(html).toContain('tmp/')
    // 根那层：服务端省略 parent ⇒ 不画上一层
    const root = renderToStaticMarkup(createElement(WorkspacePicker, pickerProps({ listing: { path: '/', parent: null, dirs: [], truncated: false } })))
    expect(root).not.toContain('↑ 上一层')
    expect(root).toContain('（这里没有子目录）')
  })

  it('★ 截断如实提示（不假装列全了）', () => {
    const html = renderToStaticMarkup(createElement(WorkspacePicker, pickerProps({ listing: { path: '/p', parent: null, dirs: [{ name: 'a', path: '/p/a' }], truncated: true } })))
    expect(html).toContain('（目录太多，只显示了一部分）')
  })
})

describe('WorkspacePicker：交互（回调参数）', () => {
  it('★ 点子目录 ⇒ onEnter(该目录 path)；点上一层 ⇒ onUp(parent)', () => {
    const onEnter = vi.fn()
    const onUp = vi.fn()
    const node = WorkspacePicker(pickerProps({ onEnter, onUp }))
    invoke(按钮(node, 'projects/'), 'onClick')
    expect(onEnter).toHaveBeenCalledWith('/Users/z/projects')
    invoke(按钮(node, '↑ 上一层'), 'onClick')
    expect(onUp).toHaveBeenCalledWith('/Users')
  })

  it('★ 「选中此目录」⇒ onChoose()；× ⇒ onClose()', () => {
    const onChoose = vi.fn()
    const onClose = vi.fn()
    const node = WorkspacePicker(pickerProps({ onChoose, onClose }))
    invoke(按钮(node, '选中此目录'), 'onClick')
    expect(onChoose).toHaveBeenCalledTimes(1)
    invoke(按钮(node, '×'), 'onClick')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('★ busy 只标 aria-busy（不禁按钮：旧页也没禁，行为不发明差异）', () => {
    const html = renderToStaticMarkup(createElement(WorkspacePicker, pickerProps({ busy: true })))
    expect(html).toContain('aria-busy="true"')
    const idle = renderToStaticMarkup(createElement(WorkspacePicker, pickerProps()))
    expect(idle).not.toContain('aria-busy')
  })
})

describe('WorkspacePicker：失败态（★ 违规样本）', () => {
  it('★ 违规样本：读不到这一层 ⇒ 页脚画服务端原话，**绝不许**画成「这里没有子目录」', () => {
    const html = renderToStaticMarkup(
      createElement(
        WorkspacePicker,
        pickerProps({ listing: null, note: '读不到：没有这个目录：/Users/z/nope（not-found）' }),
      ),
    )
    expect(html).toContain('读不到：没有这个目录：/Users/z/nope（not-found）')
    expect(html).not.toContain('（这里没有子目录）')
    // 路径行不编内容（还没读到就别显示个假路径）
    expect(html).toMatch(/id="picker-path" class="ppath"><\/div>/)
  })

  it('★ 违规样本：回执不认也是失败（200 不等于读到了）', () => {
    const html = renderToStaticMarkup(
      createElement(WorkspacePicker, pickerProps({ listing: null, note: '读不到：回执不认（HTTP 200）' })),
    )
    expect(html).toContain('读不到：回执不认（HTTP 200）')
    expect(html).not.toContain('（这里没有子目录）')
  })

  it('★ 真·空目录与假·没读到是两件事：空目录才画「（这里没有子目录）」', () => {
    const empty = renderToStaticMarkup(
      createElement(WorkspacePicker, pickerProps({ listing: { path: '/p', parent: null, dirs: [], truncated: false } })),
    )
    expect(empty).toContain('（这里没有子目录）')
    expect(empty).toContain('/p')
  })
})
