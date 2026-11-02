/**
 * 判据共用的小工具：把组件树当数据走（无 jsdom）。
 *
 * 与 `packages/web/test/composer/fixtures.ts` 同一套做法：组件是**无 hooks 的纯呈现**，所以可以直接
 * 调用它拿到 React 元素树、找到宿主元素、取 props、调 handler；HTML 断言走 `renderToStaticMarkup`。
 */

import { vi } from 'vitest'
import type { ReactElement, ReactNode } from 'react'

export type Host = ReactElement<Record<string, unknown>>

function isElement(node: ReactNode): node is ReactElement<Record<string, unknown>> {
  return typeof node === 'object' && node !== null && 'type' in node && 'props' in node
}

/** 先序遍历整棵树（跳过 null/false/字符串）。 */
export function walk(node: ReactNode, visit: (element: Host) => void): void {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child as ReactNode, visit)
    return
  }
  if (!isElement(node)) return
  visit(node)
  const children = (node.props as { children?: ReactNode }).children
  walk(children, visit)
}

/** 某一类宿主元素（`'div'` / `'button'` / `'input'` / `'span'` / `'form'`）。 */
export function hosts(node: ReactNode, type: string): Host[] {
  const out: Host[] = []
  walk(node, (element) => {
    if (element.type === type) out.push(element)
  })
  return out
}

/** 第一个宿主元素；没有就抛（判据里直接当「结构缺了」）。 */
export function firstHost(node: ReactNode, type: string): Host {
  const found = hosts(node, type)[0]
  if (found === undefined) throw new Error(`树里没有 <${type}>`)
  return found
}

/** 取宿主元素的某个 prop。 */
export function propOf(element: Host, name: string): unknown {
  return element.props[name]
}

/** 取一个元素的文本内容（拼接字符串子节点；用来判「状态行/标题/按钮文案」）。 */
export function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => textOf(child as ReactNode)).join('')
  if (!isElement(node)) return ''
  return textOf((node.props as { children?: ReactNode }).children)
}

/** 调元素的 handler prop（不存在就抛——判据要钉「这个监听真的接上了」）。 */
export function invoke(element: Host, name: string, ...args: unknown[]): unknown {
  const handler = element.props[name]
  if (typeof handler !== 'function') throw new Error(`元素上没有 ${name} 处理器`)
  return (handler as (...params: unknown[]) => unknown)(...args)
}

/** 假事件：只带被测代码真正会读的字段 + 一个**可断言的** `preventDefault`（vi.fn）。 */
export function fakeEvent(patch: Record<string, unknown> = {}): Record<string, unknown> & {
  preventDefault: ReturnType<typeof vi.fn>
} {
  return { preventDefault: vi.fn(), ...patch } as Record<string, unknown> & {
    preventDefault: ReturnType<typeof vi.fn>
  }
}
