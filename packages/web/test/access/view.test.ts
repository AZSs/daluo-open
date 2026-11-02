import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { ACCESS_MENU_NOTE, ACCESS_NO_SESSION_NOTE, accessChipTitle } from '../../src/access/access.ts'
import { AccessChip } from '../../src/access/AccessChip.tsx'
import { AccessChipView } from '../../src/access/AccessChipView.tsx'
import type { AccessChipViewActions, AccessChipViewState } from '../../src/access/AccessChipView.tsx'

import { fakeEvent, firstHost, hosts, invoke, propOf, textOf } from '../terminal/fixtures.ts'

/**
 * 权限档芯片的 DOM/交互判据（旧页 `renderAccess` / `renderAccessMenu` 逐字）：
 * 芯片文案与 title/aria、菜单三档 + `.amnote`、当前档的 `aria-current`、点外面收起由容器负责（这里钉呈现层）。
 */

function actions(over: Partial<AccessChipViewActions> = {}): AccessChipViewActions {
  return { onToggle: () => undefined, onSelect: () => undefined, ...over }
}

function state(over: Partial<AccessChipViewState> = {}): AccessChipViewState {
  return { profile: 'workspace', inherited: true, open: false, ...over }
}

function viewMarkup(view: AccessChipViewState, acts: AccessChipViewActions = actions()): string {
  return renderToStaticMarkup(createElement(AccessChipView, { state: view, actions: acts }))
}

describe('AccessChipView：芯片与菜单结构（旧页 DOM/属性逐字）', () => {
  it('★ 启动环境档：芯片正文、title 注明「启动环境」、aria-label/aria-expanded、菜单收起', () => {
    const html = viewMarkup(state())
    expect(html).toContain('class="accesschip" id="accesschip"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-label="权限档，当前：工作区"')
    expect(html).toContain(`title="${accessChipTitle('workspace', true)}"`)
    expect(html).toContain('title="权限档：workspace（启动环境） · 点一下切档（下一次请求生效）"')
    expect(html).toContain('>工作区</button>')
    expect(html).toContain('class="accessmenu" id="accessmenu" role="menu"')
    expect(html).toContain('hidden=""')
  })

  it('★ 会话里改过的档：title 换「这个会话改过」；两边都没有档 ⇒ 芯片也藏起来（不假装知道缺省）', () => {
    const sessionChanged = viewMarkup(state({ inherited: false }))
    expect(sessionChanged).toContain('（这个会话改过）')
    expect(sessionChanged).not.toContain('（启动环境）')

    const unknown = viewMarkup(state({ profile: null }))
    expect(unknown).toContain('class="accesschip" id="accesschip" type="button" hidden')
    expect(unknown).not.toContain('工作区')
    expect(unknown).toContain('class="accessmenu" id="accessmenu" role="menu" hidden')
  })

  it('★ 开着的菜单：三档按钮（英文档名便于排错）+ 当前档 aria-current=true + 底部说明', () => {
    const html = viewMarkup(state({ profile: 'danger-full', inherited: false, open: true }))
    expect(html).not.toContain('hidden=""')
    const items = html.match(/role="menuitem"/g) ?? []
    expect(items).toHaveLength(3)
    expect(html).toContain('aria-current="true">完全权限（danger-full）</button>')
    expect(html).toContain('aria-current="false">只读（read-only）</button>')
    expect(html).toContain(`<div class="amnote">${ACCESS_MENU_NOTE}</div>`)
    expect(html).toContain('aria-expanded="true"')
  })

  it('菜单的 fixed 落点写进 style（向上开：left/bottom/top:auto）', () => {
    const html = viewMarkup(state({ open: true, style: { left: 100, bottom: 606, top: 'auto' } }))
    expect(html).toContain('left:100px')
    expect(html).toContain('bottom:606px')
    expect(html).toContain('top:auto')
  })
})

describe('AccessChipView：交互接线', () => {
  it('★ 点芯片把事件交给 onToggle（容器负责 stopPropagation）；点档位调 onSelect 带对档位', () => {
    const onToggle = vi.fn()
    const onSelect = vi.fn()
    const node = AccessChipView({ state: state(), actions: actions({ onToggle, onSelect }) })
    const chip = firstHost(node, 'button')
    const event = fakeEvent({ stopPropagation: vi.fn() })
    invoke(chip, 'onClick', event)
    // 呈现层不改事件：原样交给容器（容器里的 stopPropagation 是旧页 chip.onclick 的语义）
    expect(onToggle).toHaveBeenCalledWith(event)
    expect(event.stopPropagation).not.toHaveBeenCalled()

    const menuButtons = hosts(node, 'button').filter((host) => propOf(host, 'role') === 'menuitem')
    expect(menuButtons).toHaveLength(3)
    invoke(menuButtons[1] as (typeof menuButtons)[number], 'onClick')
    expect(onSelect).toHaveBeenCalledWith('workspace')
    expect(textOf(menuButtons[1] as (typeof menuButtons)[number])).toBe('工作区（workspace）')
  })
})

describe('AccessChip：容器（读 store 之外的一切由 props 给）', () => {
  function markup(props: { session: string | null; envProfile?: string | null }): string {
    return renderToStaticMarkup(createElement(AccessChip, { session: props.session, events: [], envProfile: props.envProfile ?? null, onNote: () => undefined }))
  }

  it('★ 只有启动环境档：芯片就显示它（首帧即可）；没有档位就不画芯片', () => {
    expect(markup({ session: null, envProfile: 'read-only' })).toContain('>只读</button>')
    const none = markup({ session: null, envProfile: null })
    expect(none).toContain('class="accesschip" id="accesschip" type="button" hidden')
    // 没会话也不会在首帧自动弹菜单（点开时才提示「先选一个会话」）
    expect(none).not.toContain('accessmenu" role="menu">')
    expect(ACCESS_NO_SESSION_NOTE).toContain('档位是会话级的')
  })
})
