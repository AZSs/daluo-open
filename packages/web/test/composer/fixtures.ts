/**
 * composer 判据的共用夹具：偏好、模型分组、`ComposerView` 的 state/actions/refs 默认值，
 * 以及一棵 React 元素树的遍历器（`.ts` + 无 jsdom 约束下，交互判据靠**直接调用组件函数**
 * 拿到元素树，再对宿主的 `onClick`/`onSubmit` 断言参数）。
 */
import { createRef, type ReactElement, type ReactNode } from 'react'

import type {
  ComposerMenusState,
  ComposerViewActions,
  ComposerViewProps,
  ComposerViewState,
} from '../../src/composer/ComposerView.tsx'
import type { Ev, ModelGroup, Prefs } from '../../src/lib/types.ts'

export const 偏好: Prefs = {
  theme: 'system',
  fontSize: 14,
  scale: 'auto',
  sendWhileBusy: 'queued',
  processDisplay: 'fold',
  goalMode: false,
}

export function fakeGroup(patch: {
  id: string
  name: string
  active?: boolean
  failure?: string
  models?: { name: string; contextWindowTokens: string }[]
}): ModelGroup {
  const models = patch.models ?? []
  return {
    id: patch.id,
    name: patch.name,
    baseUrl: `https://${patch.id}.example/v1`,
    active: patch.active === true,
    models,
    declaredCount: models.length,
    probedCount: models.length,
    ...(patch.failure === undefined ? {} : { failure: patch.failure }),
  }
}

export const 空菜单: ComposerMenusState = {
  refs: { list: [], index: -1, visible: false },
  cmds: { list: [], index: -1, visible: false },
  model: { open: false, pane: 'root', query: '', style: null },
}

export function fakeState(patch: Partial<ComposerViewState> = {}): ComposerViewState {
  return {
    value: '',
    hasSession: false,
    running: false,
    prefs: 偏好,
    queue: [],
    queueCount: 0,
    contextChip: null,
    models: [],
    currentModel: null,
    menus: 空菜单,
    queueCollapsed: false,
    editingId: null,
    editDraft: '',
    dropActive: false,
    attaching: false,
    ...patch,
  }
}

export function fakeActions(patch: Partial<ComposerViewActions> = {}): ComposerViewActions {
  const noop = (): void => undefined
  return {
    onValueChange: noop,
    onKeyDown: noop,
    onCompositionEnd: noop,
    onCaretChange: noop,
    onBlur: noop,
    onSubmit: noop,
    onStop: noop,
    onInterject: noop,
    onAttach: noop,
    onFiles: noop,
    onPaste: noop,
    onDragOver: noop,
    onDragLeave: noop,
    onDrop: noop,
    onToggleQueue: noop,
    onStartQueueEdit: noop,
    onDraftChange: noop,
    onCommitQueueEdit: noop,
    onCancelQueueEdit: noop,
    onQueueEditKeyDown: noop,
    onRemoveQueueItem: noop,
    onToggleQueuePlacement: noop,
    onToggleModelMenu: noop,
    onModelPaneChange: noop,
    onModelQueryChange: noop,
    onSwitchModel: noop,
    onModelMenuKeyDown: noop,
    onAcceptRef: noop,
    onAcceptCmd: noop,
    ...patch,
  }
}

export function fakeProps(input: { state?: Partial<ComposerViewState>; actions?: Partial<ComposerViewActions> } = {}): ComposerViewProps {
  return {
    state: fakeState(input.state),
    actions: fakeActions(input.actions),
    refs: {
      textarea: createRef<HTMLTextAreaElement>(),
      fileInput: createRef<HTMLInputElement>(),
      modelButton: createRef<HTMLButtonElement>(),
      modelMenu: createRef<HTMLDivElement>(),
      modelSearch: createRef<HTMLInputElement>(),
    },
  }
}

/** 遍历元素树（fragment / 数组 / 单个元素都走；字符串与 null 跳过）。 */
export function walk(node: ReactNode, visit: (element: ReactElement) => void): void {
  if (node === null || node === undefined) return
  if (typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) walk(child, visit)
    return
  }
  if (typeof node !== 'object') return
  const element = node as ReactElement<{ children?: ReactNode }>
  if (!('props' in element)) return
  visit(element)
  walk(element.props.children, visit)
}

/** 树里的**宿主**元素（`type` 是字符串；函数组件本身不展开，交互判据应直接调用该组件函数）。 */
export function hosts(tree: ReactNode, tag: string): ReactElement<Record<string, unknown>>[] {
  const out: ReactElement<Record<string, unknown>>[] = []
  walk(tree, (element) => {
    if (element.type === tag) out.push(element as unknown as ReactElement<Record<string, unknown>>)
  })
  return out
}

/** 元素上某个 props（不存在返回 undefined）。 */
export function propOf(element: ReactElement, name: string): unknown {
  return (element as unknown as { props: Record<string, unknown> }).props[name]
}

/** 元素的文本内容（只拼字符串子节点；用于按文案找按钮）。 */
export function textOf(element: ReactElement): string {
  let text = ''
  walk(element, (child) => {
    const children = (child as unknown as { props: { children?: ReactNode } }).props.children
    if (typeof children === 'string') text += children
  })
  return text
}

/** 组装一条最小 `Ev`（ctx 芯片判据只用 type/usage）。 */
export function fakeEvent(patch: Partial<Ev> & { type: string; seq: number }): Ev {
  return { ts: '2026-11-02T00:00:00.000Z', ...patch } as Ev
}
