import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import {
  TERM_CLEAR_TITLE,
  TERM_OPENING_TEXT,
  TERM_PIPE_PLACEHOLDER,
  TERM_PTY_PLACEHOLDER,
  TERM_SIGNAL_TITLE,
  TERM_TITLE,
} from '../../src/terminal/labels.ts'
import { parseScreenView } from '../../src/terminal/screen.ts'
import { TerminalPane } from '../../src/terminal/TerminalPane.tsx'
import { TerminalView } from '../../src/terminal/TerminalView.tsx'
import type { TerminalViewActions, TerminalViewState } from '../../src/terminal/TerminalView.tsx'
import type { TerminalScreenView } from '../../src/terminal/types.ts'

import { fakeEvent, firstHost, hosts, invoke, propOf, textOf, type Host } from './fixtures.ts'

/**
 * 终端页呈现层的结构/交互判据（无 jsdom：`renderToStaticMarkup` + 直接调组件拿到 handler）。
 *
 * 钉的是**旧页 DOM 契约**（`html.ts` 的 `tpl-terminal`：`.termwrap/.thead/.ftitle/.tstatus/.trestart/
 * .tclear/.tsig/.tout/.trow/.tcur/.tdone/.tline-live/.tcursor/.tform/.tprompt/.tline`）与两条渲染路
 * 的分流：屏幕档按格画、管道档按文本流画。**管道档不许装成真终端**（提示语与状态行都要明说）。
 */

const noop = (): void => undefined

function actions(over: Partial<TerminalViewActions> = {}): TerminalViewActions {
  return {
    onClear: noop,
    onSignal: noop,
    onRestart: noop,
    onLineSubmit: noop,
    onValueChange: noop,
    onKeyDown: noop,
    onCompositionStart: noop,
    onCompositionEnd: noop,
    onPaste: noop,
    onScroll: noop,
    onMouseDown: noop,
    onMouseUp: noop,
    onMouseMove: noop,
    onWheel: noop,
    ...over,
  }
}

function pipeState(over: Partial<TerminalViewState> = {}): TerminalViewState {
  return {
    phase: 'live',
    statusText: '会话 term-1 · pid 9（管道档：无行编辑）',
    title: '终端（工作区级：在这个工作区里跑命令，与聊天会话无关）',
    screen: null,
    text: { lines: [], live: '' },
    inputValue: '',
    inputPlaceholder: TERM_PIPE_PLACEHOLDER,
    disabled: false,
    busy: false,
    pty: false,
    restartVisible: false,
    ...over,
  }
}

function screenView(): TerminalScreenView {
  const parsed = parseScreenView({
    cols: 20,
    rows: 2,
    cursorX: 1,
    cursorY: 0,
    lines: [[{ text: 'ok' }], [{ text: '$ ' }]],
    modes: { mouseTracking: 'none', applicationCursorKeys: false, bracketedPaste: false },
  })
  if (parsed === null) throw new Error('屏幕造错了')
  return parsed
}

function screenState(over: Partial<TerminalViewState> = {}): TerminalViewState {
  return {
    ...pipeState(),
    pty: true,
    inputPlaceholder: TERM_PTY_PLACEHOLDER,
    screen: screenView(),
    ...over,
  }
}

function markup(state: TerminalViewState, acts: TerminalViewActions = actions()): string {
  return renderToStaticMarkup(createElement(TerminalView, { state, actions: acts }))
}

describe('TerminalView：容器结构与状态行（旧页 tpl-terminal 逐字）', () => {
  it('★ 活着的管道档：termwrap / thead / 状态行 / 清屏+中断两颗钮 / 无重启钮；提示语明说「敲命令」', () => {
    const html = markup(pipeState())
    expect(html).toContain('class="termwrap"')
    expect(html).toContain('class="thead"')
    expect(html).toContain(`class="ftitle" title="终端（工作区级：在这个工作区里跑命令，与聊天会话无关）"`)
    expect(html).toContain(TERM_TITLE)
    expect(html).toContain('role="status"')
    expect(html).toContain('会话 term-1 · pid 9（管道档：无行编辑）')
    expect(html).toContain(`title="${TERM_CLEAR_TITLE}"`)
    expect(html).toContain(`title="${TERM_SIGNAL_TITLE}"`)
    expect(html).toContain('>清屏</button>')
    expect(html).toContain('>中断</button>')
    expect(html).not.toContain('class="btn trestart"')
    expect(html).toContain('class="tout"')
    expect(html).not.toContain('tscreen')
    expect(html).toContain('class="tform"')
    expect(html).toContain('class="tprompt">$</span>')
    expect(html).toContain('class="tline"')
    expect(html).toContain(`placeholder="${TERM_PIPE_PLACEHOLDER}"`)
    expect(html).toContain('aria-label="终端输入"')
  })

  it('★ 打开中/失败/退出：状态行与重启钮；失败与退出输入禁掉', () => {
    const opening = markup(pipeState({ phase: 'opening', statusText: TERM_OPENING_TEXT, disabled: true }))
    expect(opening).toContain(TERM_OPENING_TEXT)
    expect(opening).not.toContain('trestart')

    const failed = markup(pipeState({ phase: 'failed', statusText: '开不起来（spawn 不了）', disabled: true, restartVisible: true }))
    expect(failed).toContain('开不起来（spawn 不了）')
    expect(failed).toContain('class="btn trestart"')
    expect(failed).toContain(' disabled=""') // 输入禁掉（没壳可敲）

    const exited = markup(pipeState({ phase: 'exited', statusText: '已退出（exit 0）', disabled: true, restartVisible: true }))
    expect(exited).toContain('已退出（exit 0）')
    expect(exited).toContain('class="btn trestart"')
  })
})

describe('TerminalView：两条渲染路（屏幕档按格 / 管道档按文本流）', () => {
  it('★ 管道档：已完成行是 .tdone（带换行），活行是 .tline-live + .tcursor；busy 时收掉光标', () => {
    const state = pipeState({ text: { lines: ['第一行', '第二行'], live: '正在写' } })
    const html = markup(state)
    expect(html.match(/class="tdone"/g)).toHaveLength(2)
    expect(html).toContain('第一行')
    expect(html).toContain('第二行')
    expect(html).toContain('class="tline-live"')
    expect(html).toContain('正在写')
    expect(html).toContain('class="tcursor"')

    const busy = markup(pipeState({ text: { lines: [], live: '跑着' }, busy: true }))
    expect(busy).toContain('跑着')
    expect(busy).not.toContain('class="tcursor"')
    // 还没来任何输出：不画空活行（旧页只在第一次 append 时建活行）
    expect(markup(pipeState())).not.toContain('tline-live')
  })

  it('★ 屏幕档：.tout.tscreen + 每行 .trow，光标格 .tcur；不走 .tdone/.tcursor 那条路', () => {
    const html = markup(screenState())
    expect(html).toContain('class="tout tscreen"')
    expect(html.match(/class="trow"/g)).toHaveLength(2)
    expect(html).toContain('class="tcur"')
    // 光标在 (1,0) ⇒ 「ok」的第二个字符被切成光标格
    expect(html).toContain('<span>o</span><span class="tcur">k</span>')
    expect(html).not.toContain('class="tdone"')
    expect(html).not.toContain('class="tcursor"')
    expect(html).toContain(`placeholder="${TERM_PTY_PLACEHOLDER}"`)
  })
})

describe('TerminalView：交互接线（直接调 handler，钉参数与 preventDefault）', () => {
  it('★ 管道档整行提交：form submit 调 onLineSubmit(当前输入) 并 preventDefault；PTY 档不走这条路', () => {
    const onLineSubmit = vi.fn()
    const pipeNode = TerminalView({ state: pipeState({ inputValue: 'ls -la' }), actions: actions({ onLineSubmit }) })
    const form = firstHost(pipeNode, 'form')
    const event = fakeEvent()
    invoke(form, 'onSubmit', event)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(onLineSubmit).toHaveBeenCalledWith('ls -la')

    const ptySubmit = vi.fn()
    const ptyNode = TerminalView({ state: screenState({ inputValue: '' }), actions: actions({ onLineSubmit: ptySubmit }) })
    const ptyEvent = fakeEvent()
    invoke(firstHost(ptyNode, 'form'), 'onSubmit', ptyEvent)
    expect(ptyEvent.preventDefault).toHaveBeenCalled()
    expect(ptySubmit).not.toHaveBeenCalled()
  })

  it('★ 三颗钮与滚动/输入事件都接到 handler 上；鼠标只挂给真 PTY', () => {
    const onClear = vi.fn()
    const onSignal = vi.fn()
    const onRestart = vi.fn()
    const onScroll = vi.fn()
    const onValueChange = vi.fn()
    const acts = actions({ onClear, onSignal, onRestart, onScroll, onValueChange })

    const state = pipeState({ restartVisible: true })
    const node = TerminalView({ state, actions: acts })
    const buttons = hosts(node, 'button')
    invoke(firstHost(node, 'button'), 'onClick') // 第一颗钮是「重启」
    expect(onRestart).toHaveBeenCalledTimes(1)
    const clear = buttons.find((button) => textOf(button) === '清屏')
    const signal = buttons.find((button) => textOf(button) === '中断')
    if (clear === undefined || signal === undefined) throw new Error('清屏/中断钮缺了')
    invoke(clear, 'onClick')
    invoke(signal, 'onClick')
    expect(onClear).toHaveBeenCalledTimes(1)
    expect(onSignal).toHaveBeenCalledTimes(1)

    const input = firstHost(node, 'input')
    invoke(input, 'onChange', { target: { value: 'abc' } })
    expect(onValueChange).toHaveBeenCalledWith('abc')

    const ptyMouse: string[] = ['onMouseDown', 'onMouseUp', 'onMouseMove', 'onWheel']
    const pipeOut = firstHost(node, 'div') // 树的第一个 div 是 .termwrap，不是 .tout
    expect(propOf(pipeOut, 'className')).toBe('termwrap')
    const outOf = (element: ReactNode): Host =>
      hosts(element, 'div').find((host) => String(propOf(host, 'className')).startsWith('tout')) as Host
    const pipeOutEl = outOf(node)
    for (const name of ptyMouse) expect(propOf(pipeOutEl, name)).toBeUndefined()
    invoke(pipeOutEl, 'onScroll')
    expect(onScroll).toHaveBeenCalled()

    const ptyNode = TerminalView({ state: screenState(), actions: acts })
    const ptyOutEl = outOf(ptyNode)
    for (const name of ptyMouse) expect(typeof propOf(ptyOutEl, name)).toBe('function')
  })
})

describe('TerminalPane：接线层的初始态（SSR 里 effects 不跑，只判「打开中」的静态形态）', () => {
  function paneMarkup(session: string | null, active?: boolean): string {
    return renderToStaticMarkup(createElement(TerminalPane, { session, ...(active === undefined ? {} : { active }) }))
  }

  it('★ 首屏就是「连接中…」+ 管道档提示（还没拿到 pty 之前不许装成真终端）', () => {
    const html = paneMarkup(null)
    expect(html).toContain('class="termwrap"')
    expect(html).toContain(TERM_OPENING_TEXT)
    expect(html).toContain(TERM_PIPE_PLACEHOLDER)
    expect(html).toContain('aria-label="终端输入"')
    // 标题里写明「工作区级」，并带上当前会话名（终端不随会话切换重建）
    expect(html).toContain('工作区级')
    expect(paneMarkup('s-1.jsonl')).toContain('当前会话 s-1.jsonl')
    // 隐藏挂载时不改形态（active 只影响「要不要去开 shell」这个副作用）
    expect(paneMarkup('s-1.jsonl', false)).toContain(TERM_OPENING_TEXT)
  })
})
