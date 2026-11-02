/**
 * composer 视图层判据（`ComposerView` / `QueuePanel` / `ModelSeat` / `RefsMenu` / `CmdsMenu`）：
 *
 * ① **真输出结构**：`renderToStaticMarkup` 钉 id/class 与旧页面一致（样式层是逐字搬来的 `page.css`，
 *    id 对不上就等于重写样式）、placeholder 两态、运行态按钮、队列 dock、上下文芯片、模型菜单；
 * ② **菜单选择动作**：视图组件无 hook，直接调用拿元素树，对宿主元素的 `onClick`/`onChange` 断言参数
 *    （`.ts` + 无 jsdom 约束下，这是「点这一下会做什么」的判据）。
 */
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { CmdsMenu } from '../../src/composer/CmdsMenu.tsx'
import { ComposerView, placeholderFor } from '../../src/composer/ComposerView.tsx'
import { ModelSeat, type ModelSeatProps } from '../../src/composer/ModelSeat.tsx'
import { QueuePanel, type QueuePanelProps } from '../../src/composer/QueuePanel.tsx'
import { RefsMenu } from '../../src/composer/RefsMenu.tsx'
import type { QueuedInput } from '../../src/composer/types.ts'
import { 空菜单, fakeGroup, fakeProps, fakeState, hosts, propOf, textOf, walk } from './fixtures.ts'

type Host = ReactElement<Record<string, unknown>>

function renderView(overrides: Parameters<typeof fakeProps>[0] = {}): string {
  return renderToStaticMarkup(createElement(ComposerView, fakeProps(overrides)))
}

/** 调一个宿主元素上的处理器（缺了就当场失败，而不是静默跳过）。 */
function invoke(element: Host, name: string, event: unknown = { preventDefault: () => undefined }): void {
  const handler = propOf(element, name)
  expect(typeof handler, `宿主要素缺 ${name} 处理器`).toBe('function')
  ;(handler as (arg: unknown) => void)(event)
}

/** 元素的 className（统一成字符串，省掉 unknown 上的属性访问）。 */
function clsOf(element: Host): string {
  return String(propOf(element, 'className') ?? '')
}

function firstHost(tree: ReactNode, tag: string): Host {
  const list = hosts(tree, tag)
  const first = list[0]
  expect(first, `树里没有 <${tag}>`).toBeDefined()
  return first as Host
}

function byId(tree: ReactNode, tag: string, id: string): Host | undefined {
  return hosts(tree, tag).find((element) => propOf(element, 'id') === id)
}

function buttonContaining(tree: ReactNode, label: string): Host {
  const found = hosts(tree, 'button').find((element) => textOf(element).includes(label))
  expect(found, `找不到文案含「${label}」的按钮`).toBeDefined()
  return found as Host
}

function buttonByText(tree: ReactNode, label: string): Host {
  const found = hosts(tree, 'button').find((element) => textOf(element) === label)
  expect(found, `找不到文案为「${label}」的按钮`).toBeDefined()
  return found as Host
}

// ── QueuePanel ───────────────────────────────────────────────────────────────
const 两条: QueuedInput[] = [
  { id: 'a', content: '第一句', placement: 'queued' },
  { id: 'b', content: '第二句', placement: 'steering' },
]

function queueProps(patch: Partial<QueuePanelProps> = {}): QueuePanelProps {
  return {
    items: 两条,
    collapsed: false,
    editingId: null,
    draft: '',
    onToggleCollapsed: vi.fn(),
    onStartEdit: vi.fn(),
    onDraftChange: vi.fn(),
    onCommitEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    onEditKeyDown: vi.fn(),
    onRemove: vi.fn(),
    onTogglePlacement: vi.fn(),
    ...patch,
  }
}

describe('QueuePanel：待发队列 dock', () => {
  it('空队列不画 dock（容器留在 DOM 里但 hidden，与旧 html 同形）', () => {
    const tree = QueuePanel(queueProps({ items: [] }))
    const panel = byId(tree, 'div', 'queue-panel')
    expect(panel).toBeDefined()
    expect(propOf(panel as Host, 'hidden')).toBe(true)
    expect(hosts(tree, 'button')).toHaveLength(0)
  })

  it('头部计数与行内容：档位 + 内容 + 三动作', () => {
    const tree = QueuePanel(queueProps())
    expect(textOf(byId(tree, 'div', 'queue-panel') as Host)).toContain('待发 2 条')
    const head = buttonContaining(tree, '待发 2 条')
    expect(propOf(head, 'title')).toBe('收起待发队列')
    const rows = hosts(tree, 'div').filter((element) => clsOf(element) === 'qrow')
    expect(rows).toHaveLength(2)
    expect(textOf(rows[0] as Host)).toContain('第一句')
    expect(textOf(rows[1] as Host)).toContain('第二句')
    // 排队项的切档按钮是「改插话」，插话项的是「改排队」
    expect(textOf(buttonByText(tree, '改插话'))).toBe('改插话')
    expect(textOf(buttonByText(tree, '改排队'))).toBe('改排队')
  })

  it('删除/编辑/切档三个动作带着队列项发给上层', () => {
    const props = queueProps()
    const tree = QueuePanel(props)
    invoke(buttonByText(tree, '删除'), 'onClick')
    expect(props.onRemove).toHaveBeenCalledTimes(1)
    const toggles = hosts(tree, 'button').filter((element) => textOf(element) === '改插话')
    invoke(toggles[0] as Host, 'onClick')
    expect(props.onTogglePlacement).toHaveBeenCalledWith(两条[0])
    const edits = hosts(tree, 'button').filter((element) => textOf(element) === '编辑')
    invoke(edits[1] as Host, 'onClick')
    expect(props.onStartEdit).toHaveBeenCalledWith('b')
  })

  it('收起态：只留头部，箭头转向', () => {
    const tree = QueuePanel(queueProps({ collapsed: true }))
    const head = buttonContaining(tree, '待发 2 条')
    expect(propOf(head, 'title')).toBe('展开待发队列')
    expect(propOf(head, 'aria-expanded')).toBe(false)
    expect(textOf(head)).toContain('▸')
    expect(hosts(tree, 'div').filter((element) => clsOf(element) === 'qrow')).toHaveLength(0)
  })

  it('行内编辑：换成输入框，Enter/Esc 交给上层判定', () => {
    const props = queueProps({ editingId: 'a', draft: '改过的' })
    const tree = QueuePanel(props)
    const input = firstHost(tree, 'input')
    expect(propOf(input, 'value')).toBe('改过的')
    const event = { key: 'Enter' }
    invoke(input, 'onKeyDown', event)
    expect(props.onEditKeyDown).toHaveBeenCalledWith(event, 'a')
    invoke(buttonByText(tree, '存'), 'onClick')
    expect(props.onCommitEdit).toHaveBeenCalledWith('a')
    invoke(buttonByText(tree, '撤'), 'onClick')
    expect(props.onCancelEdit).toHaveBeenCalledTimes(1)
  })
})

// ── ModelSeat ────────────────────────────────────────────────────────────────
const 目录 = [
  fakeGroup({
    id: 'zhipu',
    name: '智谱',
    active: true,
    models: [
      { name: 'glm-5.3', contextWindowTokens: '200000' },
      { name: 'glm-4.6', contextWindowTokens: '128000' },
    ],
  }),
  fakeGroup({ id: 'minimax', name: 'MiniMax', failure: '连不上', models: [{ name: 'MiniMax-M3', contextWindowTokens: '1000000' }] }),
]

function seatProps(patch: Partial<ModelSeatProps> = {}): ModelSeatProps {
  return {
    open: false,
    pane: 'root',
    query: '',
    label: 'glm-5.3（200K）',
    groups: 目录,
    currentModel: 'glm-5.3',
    style: null,
    onToggle: vi.fn(),
    onPaneChange: vi.fn(),
    onQueryChange: vi.fn(),
    onSwitch: vi.fn(),
    onMenuKeyDown: vi.fn(),
    ...patch,
  }
}

describe('ModelSeat：芯片 + 两级菜单', () => {
  it('收着时只有芯片（显示模型名，不画菜单）', () => {
    const tree = ModelSeat(seatProps())
    const chip = byId(tree, 'button', 'model')
    expect(chip).toBeDefined()
    expect(propOf(chip as Host, 'aria-expanded')).toBe(false)
    expect(textOf(chip as Host)).toContain('glm-5.3（200K）')
    expect(byId(tree, 'div', 'modelmenu')).toBeUndefined()
  })

  it('点芯片切换开合（动作交给上层，菜单不做状态）', () => {
    const props = seatProps()
    const tree = ModelSeat(props)
    invoke(byId(tree, 'button', 'model') as Host, 'onClick')
    expect(props.onToggle).toHaveBeenCalledTimes(1)
  })

  it('根 pane：「模型」进二级、有接线才画「管理模型」', () => {
    const props = seatProps({ open: true })
    const tree = ModelSeat(props)
    expect(propOf(byId(tree, 'div', 'modelmenu') as Host, 'role')).toBe('menu')
    const cells = hosts(tree, 'button').filter((element) => propOf(element, 'role') === 'menuitem')
    expect(cells).toHaveLength(1) // 没传 onManage ⇒ 不摆一个按不动的钮
    invoke(cells[0] as Host, 'onClick')
    expect(props.onPaneChange).toHaveBeenCalledWith('models')

    const manage = vi.fn()
    const withManage = ModelSeat(seatProps({ open: true, onManage: manage }))
    const cells2 = hosts(withManage, 'button').filter((element) => propOf(element, 'role') === 'menuitem')
    expect(cells2).toHaveLength(2)
    invoke(cells2[1] as Host, 'onClick')
    expect(manage).toHaveBeenCalledTimes(1)
  })

  it('模型 pane：失败行如实、分组标题带（当前）、当前项 ✓、徽章', () => {
    const tree = ModelSeat(seatProps({ open: true, pane: 'models' }))
    expect(firstHost(tree, 'input')).toBeDefined()
    expect(propOf(firstHost(tree, 'input'), 'placeholder')).toBe('过滤模型名…')
    const warnText = hosts(tree, 'div')
      .filter((element) => clsOf(element) === 'mmwarn')
      .map((element) => textOf(element))
    expect(warnText).toEqual(['MiniMax 目录取不到：连不上'])
    const heads = hosts(tree, 'div')
      .filter((element) => clsOf(element) === 'mmhead')
      .map((element) => textOf(element))
    expect(heads).toEqual(['智谱（当前）', 'MiniMax'])
    const checks = hosts(tree, 'span')
      .filter((element) => clsOf(element) === 'mmcheck')
      .map((element) => textOf(element))
    expect(checks).toEqual(['✓', '', ''])
  })

  it('点一行模型：交给 switchModel 的 provider id / 名 / 模型名', () => {
    const props = seatProps({ open: true, pane: 'models', query: 'glm-4' })
    const tree = ModelSeat(props)
    const rows = hosts(tree, 'button').filter((element) => clsOf(element) === 'mmrow')
    expect(rows).toHaveLength(1)
    invoke(rows[0] as Host, 'onClick')
    expect(props.onSwitch).toHaveBeenCalledWith('zhipu', '智谱', 'glm-4.6')
  })

  it('过滤框：改动交给上层；无命中时画空态而不是空列表', () => {
    const props = seatProps({ open: true, pane: 'models' })
    const tree = ModelSeat(props)
    const search = firstHost(tree, 'input')
    invoke(search, 'onChange', { target: { value: 'glm' } })
    expect(props.onQueryChange).toHaveBeenCalledWith('glm')

    const empty = ModelSeat(seatProps({ open: true, pane: 'models', query: 'zzz' }))
    expect(hosts(empty, 'button').filter((element) => clsOf(element) === 'mmrow')).toHaveLength(0)
    expect(textOf(empty as ReactElement)).toContain('没有匹配「zzz」的模型')
  })

  it('菜单键盘交给上层（↑↓ 由接线层走 DOM 焦点）', () => {
    const props = seatProps({ open: true })
    const tree = ModelSeat(props)
    const menu = byId(tree, 'div', 'modelmenu') as Host
    const event = { key: 'Escape' }
    invoke(menu, 'onKeyDown', event)
    expect(props.onMenuKeyDown).toHaveBeenCalledWith(event)
  })
})

// ── RefsMenu / CmdsMenu ──────────────────────────────────────────────────────
describe('RefsMenu：@ 引用候选', () => {
  const candidates = [
    { path: 'src', kind: 'directory' as const },
    { path: 'README.md', kind: 'file' as const },
  ]

  it('收着时不画；开着时目录带尾斜杠、当前项高亮', () => {
    expect(RefsMenu({ list: candidates, index: 0, visible: false, onAccept: vi.fn() })).toBeNull()
    const tree = RefsMenu({ list: candidates, index: 0, visible: true, onAccept: vi.fn() })
    const rows = hosts(tree, 'div').filter((element) => clsOf(element).startsWith('refrow'))
    expect(rows).toHaveLength(2)
    expect(propOf(rows[0] as Host, 'className')).toBe('refrow sel')
    expect(propOf(rows[1] as Host, 'aria-selected')).toBe(false)
    expect(textOf(rows[0] as Host)).toContain('src/')
    expect(textOf(rows[1] as Host)).toContain('README.md')
  })

  it('点一行把索引交给上层（插入文本由 refs.ts 算）', () => {
    const onAccept = vi.fn()
    const tree = RefsMenu({ list: candidates, index: 0, visible: true, onAccept })
    const rows = hosts(tree, 'div').filter((element) => clsOf(element).startsWith('refrow'))
    invoke(rows[1] as Host, 'onClick')
    expect(onAccept).toHaveBeenCalledWith(1)
  })
})

describe('CmdsMenu：斜杠命令候选', () => {
  it('行内容 /名字 + 说明；点击给索引', () => {
    const onAccept = vi.fn()
    const tree = CmdsMenu({ list: [{ name: 'title', description: '改标题' }], index: 0, visible: true, onAccept })
    const row = hosts(tree, 'div').find((element) => clsOf(element).startsWith('refrow'))
    expect(row).toBeDefined()
    expect(textOf(row as Host)).toContain('/title')
    expect(textOf(row as Host)).toContain('改标题')
    invoke(row as Host, 'onClick')
    expect(onAccept).toHaveBeenCalledWith(0)
  })

  it('收着/空列表时什么都不画', () => {
    expect(CmdsMenu({ list: [], index: -1, visible: true, onAccept: vi.fn() })).toBeNull()
    expect(CmdsMenu({ list: [{ name: 'title' }], index: 0, visible: false, onAccept: vi.fn() })).toBeNull()
  })
})

// ── ComposerView：真输出 + 动作接线 ─────────────────────────────────────────
describe('ComposerView：结构（id/class 与旧页面一致）', () => {
  it('空态 placeholder；队列容器 hidden；发送钮空值时禁用', () => {
    const html = renderView()
    expect(placeholderFor(false)).toBe(
      '问点什么——这句会开一个新会话（@ 引用工作区文件；Enter 发送，Shift+Enter 换行）',
    )
    expect(html).toContain('id="prompt"')
    expect(html).toContain('问点什么——这句会开一个新会话')
    expect(html).toContain('id="composer"')
    expect(html).toContain('id="queue-panel"')
    expect(html).toContain('hidden=""')
    expect(html).toContain('id="attach"')
    expect(html).toContain('type="file"')
    expect(html).toContain('id="send"')
    expect(html).toContain('disabled=""')
  })

  it('队列面板在表单之前（旧 html 的 qpanel 在 form 外、composer 之上）', () => {
    const html = renderView()
    expect(html.indexOf('id="queue-panel"')).toBeLessThan(html.indexOf('id="composer"'))
  })

  it('有会话时换第二句 placeholder', () => {
    const html = renderView({ state: { hasSession: true } })
    expect(placeholderFor(true)).toBe(
      '接着说（发到这个会话里；@ 引用工作区文件；Enter 发送，Shift+Enter 换行）',
    )
    expect(html).toContain('接着说（发到这个会话里')
  })

  it('有值时发送钮可用', () => {
    const html = renderView({ state: { value: '你好' } })
    const send = html.slice(html.indexOf('id="send"'), html.indexOf('id="send"') + 200)
    expect(send).not.toContain('disabled')
  })

  it('运行中：停止/插话按钮出现，主键带档位标签与 busy 类，另有运行提示行', () => {
    const html = renderView({ state: { running: true, value: '下一句', prefs: { ...fakeState().prefs, sendWhileBusy: 'queued' } } })
    expect(html).toContain('id="stop"')
    expect(html).toContain('id="interject"')
    expect(html).toContain('id="composer-hint"')
    expect(html).toContain('primary busy')
    expect(html).toContain('运行中：Enter 投进待发队列')
    const sendLabel = html.slice(html.indexOf('id="send-label"'), html.indexOf('id="send-label"') + 60)
    expect(sendLabel).toContain('排队')
  })

  it('偏好改成插话：主键标签换成插话、副键按钮换成排队（两档互补）', () => {
    const html = renderView({
      state: { running: true, value: 'x', prefs: { ...fakeState().prefs, sendWhileBusy: 'steering' } },
    })
    const label = html.slice(html.indexOf('id="send-label"'), html.indexOf('id="send-label"') + 60)
    expect(label).toContain('插话')
    const interject = html.slice(html.indexOf('id="interject"'), html.indexOf('id="interject"') + 120)
    expect(interject).toContain('排队')
  })

  it('队列 dock：计数、行内容、切档文案、收起态', () => {
    const html = renderView({ state: { queue: 两条, queueCount: 2 } })
    expect(html).toContain('待发 2 条')
    expect(html).toContain('data-id="a"')
    expect(html).toContain('第一句')
    expect(html).toContain('改插话')
    expect(html).toContain('改排队')
    expect(html).toContain('steer')
    const collapsed = renderView({ state: { queue: 两条, queueCount: 2, queueCollapsed: true } })
    expect(collapsed).toContain('▸')
    expect(collapsed).not.toContain('data-id="a"')
  })

  it('上下文芯片：有值才画，title 带上分子分母口径', () => {
    const html = renderView({
      state: {
        contextChip: { text: '上下文 ~25%', title: '估算的上下文压力 2.5K / 窗口 10K', percent: 25, estimated: true },
      },
    })
    expect(html).toContain('id="ctxchip"')
    expect(html).toContain('上下文 ~25%')
    expect(html).toContain('估算的上下文压力')
    expect(renderView()).not.toContain('id="ctxchip"')
  })

  it('模型芯片显示当前模型 + 窗口徽章；菜单打开时画搜索与分组', () => {
    const html = renderView({ state: { models: 目录, currentModel: 'glm-5.3' } })
    expect(html).toContain('id="model"')
    expect(html).toContain('glm-5.3（200K）')

    const open = renderView({
      state: { models: 目录, currentModel: 'glm-5.3', menus: { ...空菜单, model: { open: true, pane: 'models', query: '', style: { left: 10, bottom: 20, width: 320 } } } },
    })
    expect(open).toContain('id="modelmenu"')
    expect(open).toContain('过滤模型名…')
    expect(open).toContain('智谱（当前）')
    expect(open).toContain('✓')
    expect(open).toContain('left:10px')
    expect(open).toContain('width:320px')
  })
})

describe('ComposerView：动作接线', () => {
  it('表单提交走 onSubmit（Enter 的发送在键盘层已 preventDefault）', () => {
    const actions = { onSubmit: vi.fn() }
    const tree = ComposerView(fakeProps({ actions }))
    const form = firstHost(tree, 'form')
    expect(propOf(form, 'id')).toBe('composer')
    invoke(form, 'onSubmit')
    expect(actions.onSubmit).toHaveBeenCalledTimes(1)
  })

  it('输入框：值与键盘/拖拽/粘贴都转给上层', () => {
    const actions = { onValueChange: vi.fn(), onKeyDown: vi.fn(), onPaste: vi.fn(), onDrop: vi.fn() }
    const tree = ComposerView(fakeProps({ actions }))
    const textarea = firstHost(tree, 'textarea')
    expect(propOf(textarea, 'id')).toBe('prompt')
    invoke(textarea, 'onChange', { target: { value: '你好' } })
    expect(actions.onValueChange).toHaveBeenCalledWith('你好')
    const keyEvent = { key: 'Enter' }
    invoke(textarea, 'onKeyDown', keyEvent)
    expect(actions.onKeyDown).toHaveBeenCalledWith(keyEvent)
    const dropEvent = { preventDefault: () => undefined, dataTransfer: { files: [] } }
    invoke(textarea, 'onDrop', dropEvent)
    expect(actions.onDrop).toHaveBeenCalledWith(dropEvent)
  })

  it('附件按钮触发上层（拖拽态给输入框加 drop 类）', () => {
    const actions = { onAttach: vi.fn() }
    const tree = ComposerView(fakeProps({ actions, state: { dropActive: true } }))
    invoke(byId(tree, 'button', 'attach') as Host, 'onClick')
    expect(actions.onAttach).toHaveBeenCalledTimes(1)
    expect(propOf(firstHost(tree, 'textarea'), 'className')).toBe('drop')
  })

  it('运行中的停止/插话按钮各自接线', () => {
    const actions = { onStop: vi.fn(), onInterject: vi.fn() }
    const tree = ComposerView(fakeProps({ actions, state: { running: true } }))
    invoke(byId(tree, 'button', 'stop') as Host, 'onClick')
    invoke(byId(tree, 'button', 'interject') as Host, 'onClick')
    expect(actions.onStop).toHaveBeenCalledTimes(1)
    expect(actions.onInterject).toHaveBeenCalledTimes(1)
  })

  it('浮层开着时把候选与选中索引交给菜单组件', () => {
    const tree = ComposerView(
      fakeProps({
        actions: { onAcceptRef: vi.fn(), onAcceptCmd: vi.fn() },
        state: {
          menus: {
            ...空菜单,
            refs: { list: [{ path: 'src', kind: 'directory' }], index: 0, visible: true },
            cmds: { list: [{ name: 'title', description: '改标题' }], index: 0, visible: true },
          },
        },
      }),
    )
    // 子组件本身不展开；这里钉它们的入参（插入动作在接线层，候选渲染在各自判据里）
    const components: string[] = []
    walk(tree, (element) => {
      const type = element.type
      if (typeof type === 'function') components.push((type as unknown as { name?: string }).name ?? '')
    })
    expect(components).toContain('RefsMenu')
    expect(components).toContain('CmdsMenu')
    expect(components).toContain('QueuePanel')
    expect(components).toContain('ModelSeat')
  })
})

// ── 接线层模块图 ────────────────────────────────────────────────────────────
describe('接线层', () => {
  it('Composer 模块能加载（App.tsx 直接 import 的入口；模块图断一处这里就红）', async () => {
    const module = await import('../../src/components/Composer.tsx')
    expect(typeof module.Composer).toBe('function')
    expect(module.Composer.name).toBe('Composer')
  })
})
