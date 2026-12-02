/**
 * **TUI 的 mod 面板渲染**（`X-03`，spec/mods.md AC-10/AC-11/AC-15）：把声明式树拍成「行 + 可交互控件」。
 *
 * 为什么单独一个纯函数：焦点/Enter 需要知道「哪一行是哪个控件」；`core` 的 `树文本行` 只产文本、
 * 不带 key。这里不执行 mod 代码，只做布局（与 `frame.ts` 的零回归同理）。
 */
import type { ModTreeNode } from '@daluo/core/internal'

export type 控件类型 = 'press' | 'submit' | 'select'

export interface 面板行 {
  readonly 文本: string
  /** 可交互行才有（Button/Input/Select）；焦点/Enter 用它定位回调。 */
  readonly 键?: string
  readonly 控件?: 控件类型
  /** 控件节点本身（Input 编辑/Select 换项要读 options/value）。 */
  readonly 节点?: ModTreeNode
  /** 这一行属于哪个 pane（多 pane 时交互按它路由）。 */
  readonly 面板?: string
}

/** 行内文本（用于 `Box row` 拼接与单行渲染；编辑值优先于树里的初始值）。 */
function 内联文本(node: ModTreeNode, 值s: Readonly<Record<string, string>>): string {
  if (node.type === 'Text') return node.text
  if (node.type === 'Button') return `[${node.label}]`
  if (node.type === 'Link') return node.label ?? node.href
  if (node.type === 'Svg') return `[图：${node.alt}]`
  if (node.type === 'Markdown') return node.text
  if (node.type === 'Raster') return node.alt ?? '[矩阵]'
  if (node.type === 'Input') return `${node.label ?? '输入'}：${值s[node.key] ?? node.value ?? node.placeholder ?? ''}`
  if (node.type === 'Select') return `${node.label ?? '选择'}：${值s[node.key] ?? node.value ?? node.options[0]?.value ?? ''}`
  if (node.type === 'Progress') {
    const 最大 = node.max ?? 1
    const 比例 = 最大 <= 0 ? 0 : Math.min(1, Math.max(0, (node.value ?? 0) / 最大))
    const 格 = Math.round(比例 * 10)
    return `${node.label} ${'█'.repeat(格)}${'░'.repeat(10 - 格)} ${node.valueText ?? `${String(Math.round(比例 * 100))}%`}`
  }
  return ''
}

/**
 * 树 → 面板行（最多 `最多` 行；超了用最后一行如实说还剩几行）。
 * `值s` 是**正在编辑的本地值**（Input 草稿 / Select 当前项），渲染时覆盖树里的 value。
 */
export function 渲染面板行s(
  tree: ModTreeNode | undefined,
  宽: number,
  最多: number,
  值s: Readonly<Record<string, string>> = Object.create(null) as Record<string, string>,
): 面板行[] {
  if (tree === undefined || 最多 <= 0) return []
  const 出: 面板行[] = []
  let 总行 = 0
  const 收 = (文本: string, 键?: string, 保留空行 = false, 控件?: 控件类型, 节点?: ModTreeNode): void => {
    const 原始 = 文本.split('\n')
    // Code/Markdown 的**内部空行**是有意的（段落/代码可读性）：只裁首尾空行，不跳过中间
    while (保留空行 && 原始.length > 0 && 原始[0]!.trim() === '') 原始.shift()
    while (保留空行 && 原始.length > 0 && 原始[原始.length - 1]!.trim() === '') 原始.pop()
    let 第一行 = true
    for (const 行 of 原始) {
      if (!保留空行 && 行.trim() === '') continue
      总行 += 1
      if (出.length >= 最多) continue
      const 裁 = 行.length > 宽 ? `${行.slice(0, Math.max(0, 宽 - 1))}…` : 行
      // **key 只挂第一行**：多行 label 不能变成多个可选中项（同一 key 出现两次会让 ↑↓ 计数虚高）
      出.push(键 !== undefined && 第一行 && 控件 !== undefined
        ? { 文本: 裁, 键, 控件, ...(节点 === undefined ? {} : { 节点 }) }
        : { 文本: 裁 })
      第一行 = false
    }
  }
  const 走 = (node: ModTreeNode): void => {
    if (node.type === 'Box') {
      if (node.flexDirection === 'row') {
        // 行内控件：拼成一行后仍要保留它的 key，否则画得出来却选不中
        const 首 = node.children.find((c) => c.type === 'Button' || c.type === 'Input' || c.type === 'Select')
        const 控件: 控件类型 | undefined = 首?.type === 'Button' ? 'press' : 首?.type === 'Input' ? 'submit' : 首?.type === 'Select' ? 'select' : undefined
        收(node.children.map((c) => 内联文本(c, 值s)).join(''), 首?.key, false, 控件, 首)
      } else {
        for (const child of node.children) 走(child)
      }
      return
    }
    if (node.type === 'Button') return 收(`[${node.label}]`, node.key, false, 'press', node)
    if (node.type === 'Text') return 收(node.text)
    if (node.type === 'Link') return 收(node.label ?? node.href)
    if (node.type === 'Progress') return 收(内联文本(node, 值s))
    if (node.type === 'Svg') return 收(`[图：${node.alt}]`)
    if (node.type === 'Markdown') return 收(node.text, undefined, true)
    if (node.type === 'Raster') {
      for (let r = 0; r < node.rows; r += 1) 收(node.cells.slice(r * node.columns, (r + 1) * node.columns))
      return
    }
    if (node.type === 'Input') return 收(`[${node.label ?? '输入'}：${值s[node.key] ?? node.value ?? node.placeholder ?? ''}]`, node.key, false, 'submit', node)
    if (node.type === 'Select') return 收(`[${node.label ?? '选择'}：${值s[node.key] ?? node.value ?? node.options[0]?.value ?? ''}]`, node.key, false, 'select', node)
    if (node.type === 'Code') {
      // Code：路径单独一行，再原样展开 source
      if (node.path !== undefined) 收(node.path)
      return 收(node.source, undefined, true)
    }
  }
  走(tree)
  if (总行 <= 最多) return 出
  return [...出.slice(0, Math.max(0, 最多 - 1)), { 文本: `…另有 ${String(总行 - 最多 + 1)} 行` }]
}

/** 焦点在面板时移动选中控件：循环、夹在 0..数量-1（数量为 0 时恒 0）。 */
export function 移动选中(当前: number, 数量: number, 方向: -1 | 1): number {
  if (数量 <= 0) return 0
  return (当前 + 方向 + 数量) % 数量
}

/** Input 编辑：追加可打印文本 / 退格。 */
export function 追加输入(当前: string, 输入: string): string {
  return 输入 === '' ? 当前 : `${当前}${输入}`
}

export function 退格输入(当前: string): string {
  return 当前.slice(0, -1)
}

/** 光标夹在 `0..文本.length`（对坏输入容错）。 */
export function 夹光标(文本: string, 光标: number): number {
  if (!Number.isFinite(光标)) return 文本.length
  return Math.max(0, Math.min(文本.length, Math.trunc(光标)))
}

/** 左右移动光标（按 UTF-16 码元，与其余编辑逻辑一致）。 */
export function 移动输入光标(文本: string, 光标: number, 方向: -1 | 1): number {
  return 夹光标(文本, 夹光标(文本, 光标) + 方向)
}

/** 在光标处插入；返回新文本与新光标。 */
export function 插入输入(文本: string, 光标: number, 输入: string): { 文本: string; 光标: number } {
  const i = 夹光标(文本, 光标)
  const 新 = `${文本.slice(0, i)}${输入}${文本.slice(i)}`
  return { 文本: 新, 光标: i + 输入.length }
}

/** 退格（删光标前一个码元）；光标在 0 时不动。 */
export function 退格输入在(文本: string, 光标: number): { 文本: string; 光标: number } {
  const i = 夹光标(文本, 光标)
  if (i === 0) return { 文本, 光标: 0 }
  return { 文本: 文本.slice(0, i - 1) + 文本.slice(i), 光标: i - 1 }
}

/** Select 换项：在 options 里循环（当前值不在 options 时从第一项开始）。 */
export function 换选项(节点: ModTreeNode, 当前: string, 方向: -1 | 1): string {
  if (节点.type !== 'Select' || 节点.options.length === 0) return 当前
  const 值s = 节点.options.map((o) => o.value)
  const 位置 = 值s.indexOf(当前)
  if (位置 === -1) return 值s[0] ?? 当前
  return 值s[(位置 + 方向 + 值s.length) % 值s.length] ?? 当前
}
