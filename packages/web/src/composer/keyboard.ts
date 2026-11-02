/**
 * composer 键盘路由（旧 `page.js:5040-5070` 的 `$('prompt').onkeydown`）的纯逻辑。
 *
 * 优先级（旧页同一顺序，一个字都没换）：
 * ① **IME 组合期一个键都不吃**（`core/ime.ts` 的 `enterAction` 三重判据：isComposing /
 *    keyCode 229 / compositionend 之后 10ms）——中文用户打「你好」按回车选词，此前会直接发出去；
 * ② 斜杠命令菜单开着：↑↓ 移动、Enter/Tab 选中、Esc 收起；
 * ③ `@` 引用弹层开着：同上；
 * ④ Enter = 发送（Shift+Enter 换行、按住不连发）。
 */
import { enterAction } from '../core/ime.ts'

/** 按键的最小形状（React 的 `KeyboardEvent` 与原生事件都满足；测试不用造 DOM 事件）。 */
export interface ComposerKeyEvent {
  key: string
  shiftKey?: boolean
  repeat?: boolean
  isComposing?: boolean
  keyCode?: number
}

export interface ComposerKeyState {
  /** compositionend 之后的保护窗口终点（ms）。 */
  composingUntil: number
  now: number
  cmdsOpen: boolean
  cmdsLength: number
  refsOpen: boolean
  refsLength: number
}

export type KeyIntent =
  | { kind: 'ime' }
  | { kind: 'cmd-move'; delta: 1 | -1 }
  | { kind: 'cmd-accept' }
  | { kind: 'cmd-close' }
  | { kind: 'ref-move'; delta: 1 | -1 }
  | { kind: 'ref-accept' }
  | { kind: 'ref-close' }
  | { kind: 'send' }
  | { kind: 'ignore' }
  | { kind: 'pass' }

/** 这一下按键归谁。调用方按返回值决定 preventDefault 与动作，不再自己判 IME。 */
export function composerKeyIntent(event: ComposerKeyEvent, state: ComposerKeyState): KeyIntent {
  const action = enterAction(event, state.composingUntil, state.now) as 'ime' | 'pass' | 'ignore' | 'send'
  if (action === 'ime') return { kind: 'ime' }

  if (state.cmdsOpen && state.cmdsLength > 0) {
    if (event.key === 'ArrowDown') return { kind: 'cmd-move', delta: 1 }
    if (event.key === 'ArrowUp') return { kind: 'cmd-move', delta: -1 }
    if (event.key === 'Escape') return { kind: 'cmd-close' }
    if (event.key === 'Tab' || event.key === 'Enter') return { kind: 'cmd-accept' }
  }

  if (state.refsOpen && state.refsLength > 0) {
    if (event.key === 'ArrowDown') return { kind: 'ref-move', delta: 1 }
    if (event.key === 'ArrowUp') return { kind: 'ref-move', delta: -1 }
    if (event.key === 'Escape') return { kind: 'ref-close' }
    if (event.key === 'Tab' || event.key === 'Enter') return { kind: 'ref-accept' } // Tab 也选中（旧页同款）
  }

  if (action === 'send') return { kind: 'send' }
  if (action === 'ignore') return { kind: 'ignore' }
  return { kind: 'pass' }
}

/** 行内编辑（队列项）的 Enter/Esc：组合期同样不接管那一 Enter（它属于输入法）。 */
export function editKeyIntent(event: ComposerKeyEvent, composingUntil: number, now: number): 'commit' | 'cancel' | 'ignore' {
  if (event.isComposing === true || event.keyCode === 229 || now < composingUntil) return 'ignore'
  if (event.key === 'Enter') return 'commit'
  if (event.key === 'Escape') return 'cancel'
  return 'ignore'
}
