/**
 * **CC mods 元素构造器 → 大罗声明式树**（吸收层，spec/mods-cc.md）。
 *
 * CC 的元素是「函数 + props.children」；我们的是纯数据树。这里只做形状转换：
 * 不认识的 props 一律忽略（不因第三方多写一个字段就拒整棵树），颜色/粗细按我们的槽位表达。
 */
import type { ModTreeNode } from '../tree.ts'

type Props = Record<string, unknown>

const 扁平 = (x: unknown): unknown[] => Array.isArray(x) ? x.flat(Infinity) : [x]

const 子s = (p: Props): ModTreeNode[] =>
  p.children === undefined ? [] : (扁平(p.children).filter((v) => v !== null && v !== undefined && v !== false && v !== true) as ModTreeNode[])

const 取文本 = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  // CC 允许 Text 套 Text；我们声明式树是叶子：递归取内层文本（样式合并留给后续）
  if (typeof v === 'object' && v !== null && (v as { type?: unknown }).type === 'Text') return String((v as { text?: unknown }).text ?? '')
  return ''
}

const 文本s = (p: Props): string =>
  p.children === undefined ? '' : 扁平(p.children).filter((v) => v !== null && v !== undefined && v !== false && v !== true).map(取文本).join('')

export function Box(p: Props = {}): ModTreeNode {
  const 方向 = p.flexDirection === 'column' || p.flexDirection === 'column-reverse' ? 'column' : 'row'
  return { type: 'Box', flexDirection: 方向, children: 子s(p) }
}

export function Text(p: Props = {}): ModTreeNode {
  return {
    type: 'Text',
    text: 文本s(p),
    ...(typeof p.color === 'string' ? { color: p.color } : {}),
    ...(p.bold === true ? { bold: true } : {}),
    ...(p.dimColor === true ? { dimColor: true } : {}),
  }
}

export function Button(p: Props = {}): ModTreeNode {
  return {
    type: 'Button',
    key: String(p.key ?? ''),
    label: String(p.label ?? p.children ?? ''),
    ...(typeof p.hotkey === 'string' ? { hotkey: p.hotkey } : {}),
  }
}

export function Input(p: Props = {}): ModTreeNode {
  return {
    type: 'Input',
    key: String(p.key ?? ''),
    ...(typeof p.label === 'string' ? { label: p.label } : {}),
    ...(typeof p.placeholder === 'string' ? { placeholder: p.placeholder } : {}),
    ...(typeof p.value === 'string' ? { value: p.value } : {}),
  }
}

export function Select(p: Props = {}): ModTreeNode {
  const options = Array.isArray(p.options)
    ? p.options.map((o) => {
        const r = (o ?? {}) as Record<string, unknown>
        return { value: String(r.value ?? ''), ...(typeof r.label === 'string' ? { label: r.label } : {}) }
      })
    : []
  return { type: 'Select', key: String(p.key ?? ''), options, ...(typeof p.value === 'string' ? { value: p.value } : {}) }
}

export function Code(p: Props = {}): ModTreeNode {
  return {
    type: 'Code',
    source: String(p.source ?? p.children ?? ''),
    ...(typeof p.language === 'string' ? { language: p.language } : {}),
    ...(typeof p.path === 'string' ? { path: p.path } : {}),
    ...(p.format === 'diff' ? { format: 'diff' as const } : {}),
  }
}

export function Progress(p: Props = {}): ModTreeNode {
  const value = typeof p.value === 'number' ? p.value : 0
  const max = typeof p.max === 'number' ? p.max : 1
  return { type: 'Progress', label: String(p.label ?? ''), value, max }
}

export function Link(p: Props = {}): ModTreeNode {
  return { type: 'Link', href: String(p.href ?? ''), label: String(p.label ?? p.children ?? '') }
}

export function Svg(p: Props = {}): ModTreeNode {
  return {
    type: 'Svg',
    source: String(p.source ?? ''),
    alt: String(p.alt ?? ''),
    ...(typeof p.width === 'number' ? { width: p.width } : {}),
    ...(typeof p.height === 'number' ? { height: p.height } : {}),
  }
}

export function Raster(p: Props = {}): ModTreeNode {
  return {
    type: 'Raster',
    ...(typeof p.key === 'string' ? { key: p.key } : {}),
    cells: String(p.cells ?? ''),
    columns: typeof p.columns === 'number' ? p.columns : 0,
    rows: typeof p.rows === 'number' ? p.rows : 0,
    ...(typeof p.alt === 'string' ? { alt: p.alt } : {}),
  }
}

export function Markdown(p: Props = {}): ModTreeNode {
  return { type: 'Markdown', text: String(p.text ?? p.children ?? '') }
}

/** `$.ui.resolve(e)` 返回的元素表（按端分表是后续；当前两端共用这一份）。 */
export const 元素表 = { Box, Text, Button, Input, Select, Link, Svg, Code, Progress, Markdown, Raster } as const
export type 元素表 = typeof 元素表
