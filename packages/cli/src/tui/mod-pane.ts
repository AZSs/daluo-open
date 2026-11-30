/**
 * **TUI 的 mod 面板渲染**（`X-03`，spec/mods.md AC-10/AC-11）：把声明式树拍成「行 + 按钮 key」。
 *
 * 为什么单独一个纯函数：焦点/Enter 需要知道「哪一行是哪个按钮」；`core` 的 `树文本行` 只产文本、
 * 不带 key。这里不执行 mod 代码，只做布局（与 `frame.ts` 的零回归同理）。
 */
import type { ModTreeNode } from '@daluo/core/internal'

export interface 面板行 {
  readonly 文本: string
  /** 只有 Button 行有；焦点/Enter 用它定位回调。 */
  readonly 键?: string
}

/** 行的内联文本（用于 `Box row` 拼接；Button 显示 `[label]`）。 */
function 内联文本(node: ModTreeNode): string {
  if (node.type === 'Text') return node.text
  if (node.type === 'Button') return `[${node.label}]`
  if (node.type === 'Link') return node.label ?? node.href
  if (node.type === 'Svg') return `[图：${node.alt}]`
  if (node.type === 'Markdown') return node.text
  if (node.type === 'Input') return `${node.label ?? '输入'}：${node.value ?? node.placeholder ?? ''}`
  if (node.type === 'Select') return `${node.label ?? '选择'}：${node.value ?? node.options[0]?.value ?? ''}`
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
 * 只认 `Box`/`Text`/`Button`/`Progress`/`Code`/`Link`（与 core 元素表一致）。
 */
export function 渲染面板行s(tree: ModTreeNode | undefined, 宽: number, 最多: number): 面板行[] {
  if (tree === undefined || 最多 <= 0) return []
  const 出: 面板行[] = []
  let 总行 = 0
  const 收 = (文本: string, 键?: string, 保留空行 = false): void => {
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
      出.push(键 !== undefined && 第一行 ? { 文本: 裁, 键 } : { 文本: 裁 })
      第一行 = false
    }
  }
  const 走 = (node: ModTreeNode): void => {
    if (node.type === 'Box') {
      if (node.flexDirection === 'row') {
        // 行内按钮：拼成一行后仍要保留它的 key，否则画得出来却选不中
        const 键 = node.children.find((c) => c.type === 'Button')?.key
        收(node.children.map(内联文本).join(''), 键)
      } else {
        for (const child of node.children) 走(child)
      }
      return
    }
    if (node.type === 'Button') return 收(`[${node.label}]`, node.key)
    if (node.type === 'Text') return 收(node.text)
    if (node.type === 'Link') return 收(node.label ?? node.href)
    if (node.type === 'Progress') return 收(内联文本(node))
    // TUI 暂不编辑输入/选择：只展示，不挂 key（否则 Enter 会用 press 语义误触）
    if (node.type === 'Svg') return 收(`[图：${node.alt}]`)
    if (node.type === 'Markdown') return 收(node.text, undefined, true)
    if (node.type === 'Input') return 收(`[${node.label ?? '输入'}：${node.value ?? node.placeholder ?? ''}]`)
    if (node.type === 'Select') return 收(`[${node.label ?? '选择'}：${node.value ?? node.options[0]?.value ?? ''}]`)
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

/** 焦点在面板时移动选中按钮：循环、夹在 0..数量-1（数量为 0 时恒 0）。 */
export function 移动选中(当前: number, 数量: number, 方向: -1 | 1): number {
  if (数量 <= 0) return 0
  return (当前 + 方向 + 数量) % 数量
}
