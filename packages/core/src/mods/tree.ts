/**
 * **mod 的元素树**（`X-03`，spec/mods.md）：插件交给宿主画的**纯数据**。
 *
 * 为什么是数据而不是 React 元素：插件代码跑在 `node:vm` 里（`sandbox.ts`），它的对象不能直接进
 * 本 realm 的渲染树（跨 realm 的 `instanceof` 全是假，见 `repl-session` 那次教训）；而「声明一棵树、
 * 宿主自己画」也让**校验**成为可能——元素名、限额、字段类型都能在宿主这一侧判，插件写错的报错
 * 点名到元素，不会变成一屏空白。
 *
 * 当前收 `Box` / `Text` 与三件**非交互**元素：`Progress` / `Code` / `Link`。
 * `Button` / `Input` / `Select` / `Svg` 还没做（前三个要点击回传、焦点、热键；`Svg` 要按端分表）。
 * **少而真**好过全而假。
 */

/** 一期支持的元素名（**闭集**：不认识的元素名一律拒，不静默忽略）。 */
export const MOD_ELEMENTS = ['Box', 'Text', 'Progress', 'Code', 'Link', 'Button', 'Input', 'Select', 'Svg', 'Markdown', 'Raster'] as const
export type 元素名 = (typeof MOD_ELEMENTS)[number]

export interface ModTextNode {
  type: 'Text'
  /** 文本内容（一期只有纯文本，不收子元素：`Text` 套 `Text` 只会把排版复杂度翻倍）。 */
  text: string
  /** 主题槽名（`强调` / `次要` / `成功` / `失败` …）或 `#rrggbb`；不认识的槽名按 `次要` 画。 */
  color?: string
  bold?: boolean
  dimColor?: boolean
  /** 桌面端按 Markdown 渲染（TUI 仍按纯文本显示标记；缺省 false = 纯文本）。 */
  markdown?: boolean
}

export interface ModBoxNode {
  type: 'Box'
  /** 一期只有 `row`：状态带是一行一行摞起来的，不做换行/对齐。 */
  flexDirection?: 'row' | 'column'
  children: ModTreeNode[]
}

export interface ModProgressNode {
  type: 'Progress'
  /** 在做什么（必填——没有标签的进度条等于没说）。 */
  label: string
  value?: number
  max?: number
  /** 缺省按百分比画。 */
  valueText?: string
}

export interface ModCodeNode {
  type: 'Code'
  source: string
  language?: string
  /** 可选的一行文件路径。 */
  path?: string
  /** 一期只认 `diff`（原样展示，不做语法高亮）。 */
  format?: 'diff'
  wrap?: 'wrap' | 'truncate-end'
}

export interface ModLinkNode {
  type: 'Link'
  /** 只允许 `https:` 与本地回环 `http:`（与 wave 同口径）。 */
  href: string
  label?: string
}

export interface ModButtonNode {
  type: 'Button'
  /** 交互回调的稳定键（mod 内唯一；宿主回传时用它定位）。 */
  key: string
  label: string
  variant?: 'primary' | 'secondary'
}

export interface ModInputNode {
  type: 'Input'
  key: string
  label?: string
  placeholder?: string
  /** 初始值（受控由 mod 自己报；宿主只回传提交值）。 */
  value?: string
}

export interface ModSelectOption {
  value: string
  label?: string
}

export interface ModSelectNode {
  type: 'Select'
  key: string
  /** 1..64 项，`value` 唯一。 */
  options: ModSelectOption[]
  label?: string
  value?: string
}

export interface ModSvgNode {
  type: 'Svg'
  /** SVG 标记（≤131072 字符，与 CC 同数）。 */
  source: string
  /** 必填：没有 alt 等于没有可读文本。 */
  alt: string
  width?: number
  height?: number
}

export interface ModMarkdownNode {
  type: 'Markdown'
  text: string
}

export interface ModRasterNode {
  type: 'Raster'
  /** 行优先的字符矩阵（长度应为 columns × rows）。 */
  cells: string
  columns: number
  rows: number
  alt?: string
  /** blit 定向更新用（CC 的 Raster.key）。 */
  key?: string
}

export type ModTreeNode = ModBoxNode | ModTextNode | ModProgressNode | ModCodeNode | ModLinkNode | ModButtonNode | ModInputNode | ModSelectNode | ModSvgNode | ModMarkdownNode | ModRasterNode

/**
 * 限额（对齐 wave 的量级：树给面板用，不再只是两行状态带）。
 *
 * 显示面的 2 行封顶仍由 store / frame 管；这里是**单棵树**的规模上限，防一棵树把内存/屏吃光。
 */
export const MOD_MAX_NODES = 2000
export const MOD_MAX_DEPTH = 24
export const MOD_MAX_TEXT = 100_000
export const MOD_MAX_LINK = 2048
export const MOD_MAX_SVG = 131_072

export class ModTreeError extends Error {}

/** 孤立 UTF-16 代理（`\uD800` 这类）：`encodeURIComponent` 会抛 URIError，必须在校验层拒。 */
function 有孤立代理(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const 下 = s.charCodeAt(i + 1)
      if (下 >= 0xdc00 && 下 <= 0xdfff) i += 1
      else return true
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true
    }
  }
  return false
}

/**
 * 校验并**归一**成一棵本 realm 的树（插件那边传过来的对象只读一遍就丢——不留引用）。
 *
 * 判据（都 fail loud，报错点名）：
 * - 元素名不在闭集里 ⇒ 报「不认识的元素」+ 名字（**不静默忽略**：忽略等于画出来缺一块，最难查）；
 * - 缺 `children` / `text` 或类型不对 ⇒ 报路径；
 * - 超节点数 / 深度 / 单段文本长度 ⇒ 报是哪一条（限额要能一句话说清）。
 */
export function 校验树(input: unknown, 键s: Set<string> = new Set()): ModTreeNode | undefined {
  if (input === null || input === undefined) return undefined
  const 计数 = { n: 0 }
  // 键集合由调用方传入：band 与 pane 共用一份（回调表是整个 mod 级的命名空间）
  const 走 = (node: unknown, 深: number, 路径: string): ModTreeNode => {
    if (深 > MOD_MAX_DEPTH) throw new ModTreeError(`mod 元素树超过 ${String(MOD_MAX_DEPTH)} 层（在 ${路径}）`)
    计数.n += 1
    if (计数.n > MOD_MAX_NODES) throw new ModTreeError(`mod 元素树超过 ${String(MOD_MAX_NODES)} 个节点（在 ${路径}）`)
    if (typeof node !== 'object' || node === null) throw new ModTreeError(`mod 元素树在 ${路径} 不是对象`)
    const o = node as Record<string, unknown>
    const type = o.type
    if (type === 'Text') {
      if (typeof o.text !== 'string') throw new ModTreeError(`mod 元素树在 ${路径} 的 Text 缺 text（或不是字符串）`)
      if (o.text.length > MOD_MAX_TEXT) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Text 超过 ${String(MOD_MAX_TEXT)} 字符（状态带放不下）`)
      }
      if (typeof o.color === 'string' && o.color.length > 256) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Text.color 超过 256 字符`)
      }
      return {
        type: 'Text',
        text: o.text,
        ...(typeof o.color === 'string' ? { color: o.color } : {}),
        ...(o.bold === true ? { bold: true } : {}),
        ...(o.dimColor === true ? { dimColor: true } : {}),
      }
    }
    if (type === 'Box') {
      const 子 = o.children
      if (!Array.isArray(子)) throw new ModTreeError(`mod 元素树在 ${路径} 的 Box 缺 children（或不是数组）`)
      /**
       * **不许对 context 数组调用 `.map(宿主回调)`**（对抗审查实测的逃逸）：
       * mod 覆盖 `Array.prototype.map` 后，回调是宿主函数，`cb.constructor("return process")()` 就绕开了
       * `codeGeneration:false`。这里用下标循环——只做属性读取，不把任何宿主函数交给 mod 的数组方法。
       */
      const 子检查: ModTreeNode[] = []
      for (let i = 0; i < 子.length; i += 1) {
        子检查.push(走(子[i], 深 + 1, `${路径}.children[${String(i)}]`))
      }
      return {
        type: 'Box',
        ...(o.flexDirection === 'row' || o.flexDirection === 'column' ? { flexDirection: o.flexDirection } : {}),
        children: 子检查,
      }
    }
    if (type === 'Progress') {
      if (typeof o.label !== 'string' || o.label === '') {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Progress 缺 label（或不是非空字符串）`)
      }
      for (const [键, 值] of [['value', o.value], ['max', o.max]] as const) {
        if (值 !== undefined && (typeof 值 !== 'number' || !Number.isFinite(值))) {
          throw new ModTreeError(`mod 元素树在 ${路径} 的 Progress.${键} 不是有限数字`)
        }
      }
      if (o.label.length > MOD_MAX_TEXT) throw new ModTreeError(`mod 元素树在 ${路径} 的 Progress.label 超过 ${String(MOD_MAX_TEXT)} 字符`)
      if (typeof o.valueText === 'string' && o.valueText.length > MOD_MAX_TEXT) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Progress.valueText 超过 ${String(MOD_MAX_TEXT)} 字符`)
      }
      return {
        type: 'Progress',
        label: o.label,
        ...(typeof o.value === 'number' ? { value: o.value } : {}),
        ...(typeof o.max === 'number' ? { max: o.max } : {}),
        ...(typeof o.valueText === 'string' ? { valueText: o.valueText } : {}),
      }
    }
    if (type === 'Code') {
      if (typeof o.source !== 'string') throw new ModTreeError(`mod 元素树在 ${路径} 的 Code 缺 source（或不是字符串）`)
      if (o.source.length > MOD_MAX_TEXT) throw new ModTreeError(`mod 元素树在 ${路径} 的 Code 超过 ${String(MOD_MAX_TEXT)} 字符`)
      for (const [键, 值] of [['path', o.path], ['language', o.language]] as const) {
        if (typeof 值 === 'string' && 值.length > 1024) {
          throw new ModTreeError(`mod 元素树在 ${路径} 的 Code.${键} 超过 1024 字符`)
        }
      }
      if (o.format !== undefined && o.format !== 'diff') {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Code.format 只认 diff`)
      }
      if (o.wrap !== undefined && o.wrap !== 'wrap' && o.wrap !== 'truncate-end') {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Code.wrap 只认 wrap / truncate-end`)
      }
      return {
        type: 'Code',
        source: o.source,
        ...(typeof o.language === 'string' ? { language: o.language } : {}),
        ...(typeof o.path === 'string' ? { path: o.path } : {}),
        ...(o.format === 'diff' ? { format: 'diff' as const } : {}),
        ...(o.wrap === 'wrap' || o.wrap === 'truncate-end' ? { wrap: o.wrap } : {}),
      }
    }
    if (type === 'Link') {
      if (typeof o.href !== 'string') throw new ModTreeError(`mod 元素树在 ${路径} 的 Link 缺 href（或不是字符串）`)
      if (o.href.length > MOD_MAX_LINK) throw new ModTreeError(`mod 元素树在 ${路径} 的 Link.href 超过 ${String(MOD_MAX_LINK)} 字符`)
      if (typeof o.label === 'string' && o.label.length > MOD_MAX_TEXT) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Link.label 超过 ${String(MOD_MAX_TEXT)} 字符`)
      }
      /**
       * **按 URL 解析后判 host，不用 `startsWith`**（对抗复核实测）：
       * `http://127.0.0.1.evil.com` / `http://localhost@evil.com` / `http://localhost.evil.com`
       * 都能骗过前缀判断。只允许 https（任意 host）与 http 的**精确回环 host**。
       */
      let 解析: URL
      try {
        解析 = new URL(o.href)
      } catch {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Link.href 不是合法 URL`)
      }
      const 回环 = 解析.hostname === '127.0.0.1' || 解析.hostname === 'localhost' || 解析.hostname === '[::1]'
      if (解析.protocol !== 'https:' && !(解析.protocol === 'http:' && 回环)) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Link.href 只允许 https 或本地回环 http`)
      }
      return {
        type: 'Link',
        href: o.href,
        ...(typeof o.label === 'string' ? { label: o.label } : {}),
      }
    }
    if (type === 'Button') {
      if (typeof o.key !== 'string' || o.key === '' || o.key.length > 128) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Button 缺 key（或不是 1..128 字符的字符串）`)
      }
      if (typeof o.label !== 'string' || o.label === '') {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Button 缺 label（或为空）`)
      }
      if (o.label.length > MOD_MAX_TEXT) throw new ModTreeError(`mod 元素树在 ${路径} 的 Button.label 超过 ${String(MOD_MAX_TEXT)} 字符`)
      if (键s.has(o.key)) throw new ModTreeError(`mod 元素树里 Button key 重复：${o.key}（在 ${路径}）`)
      键s.add(o.key)
      if (o.variant !== undefined && o.variant !== 'primary' && o.variant !== 'secondary') {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Button.variant 只认 primary / secondary`)
      }
      return {
        type: 'Button',
        key: o.key,
        label: o.label,
        ...(o.variant === 'primary' || o.variant === 'secondary' ? { variant: o.variant } : {}),
      }
    }
    if (type === 'Input') {
      if (typeof o.key !== 'string' || o.key === '' || o.key.length > 128) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Input 缺 key（或不是 1..128 字符的字符串）`)
      }
      if (键s.has(o.key)) throw new ModTreeError(`mod 元素树里交互 key 重复：${o.key}（在 ${路径}）`)
      键s.add(o.key)
      for (const [键, 值] of [['label', o.label], ['placeholder', o.placeholder], ['value', o.value]] as const) {
        if (值 !== undefined && (typeof 值 !== 'string' || 值.length > MOD_MAX_TEXT)) {
          throw new ModTreeError(`mod 元素树在 ${路径} 的 Input.${键} 不是字符串或超过 ${String(MOD_MAX_TEXT)} 字符`)
        }
      }
      return {
        type: 'Input',
        key: o.key,
        ...(typeof o.label === 'string' ? { label: o.label } : {}),
        ...(typeof o.placeholder === 'string' ? { placeholder: o.placeholder } : {}),
        ...(typeof o.value === 'string' ? { value: o.value } : {}),
      }
    }
    if (type === 'Select') {
      if (typeof o.key !== 'string' || o.key === '' || o.key.length > 128) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Select 缺 key（或不是 1..128 字符的字符串）`)
      }
      if (键s.has(o.key)) throw new ModTreeError(`mod 元素树里交互 key 重复：${o.key}（在 ${路径}）`)
      键s.add(o.key)
      if (!Array.isArray(o.options) || o.options.length < 1 || o.options.length > 64) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Select.options 必须是 1..64 项`)
      }
      const 值s = new Set<string>()
      const options: ModSelectOption[] = []
      for (let i = 0; i < o.options.length; i += 1) {
        const 项 = o.options[i]
        if (typeof 项 !== 'object' || 项 === null) throw new ModTreeError(`mod 元素树在 ${路径} 的 Select.options[${String(i)}] 不是对象`)
        const r = 项 as Record<string, unknown>
        if (typeof r.value !== 'string' || r.value === '') throw new ModTreeError(`mod 元素树在 ${路径} 的 Select.options[${String(i)}] 缺 value`)
        if (值s.has(r.value)) throw new ModTreeError(`mod 元素树在 ${路径} 的 Select.options value 重复：${r.value}`)
        值s.add(r.value)
        options.push({ value: r.value, ...(typeof r.label === 'string' ? { label: r.label } : {}) })
      }
      if (o.value !== undefined && typeof o.value !== 'string') {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Select.value 不是字符串`)
      }
      if (typeof o.value === 'string' && !值s.has(o.value)) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Select.value 不在 options 里：${o.value}`)
      }
      return {
        type: 'Select',
        key: o.key,
        options,
        ...(typeof o.label === 'string' ? { label: o.label } : {}),
        ...(typeof o.value === 'string' ? { value: o.value } : {}),
      }
    }
    if (type === 'Svg') {
      if (typeof o.source !== 'string' || o.source.trim() === '' || o.source.length > MOD_MAX_SVG) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Svg.source 不是非空白字符串或超过 ${String(MOD_MAX_SVG)} 字符`)
      }
      if (有孤立代理(o.source)) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Svg.source 含孤立 UTF-16 代理（无法编码成 data URL）`)
      }
      if (o.alt === undefined) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Svg 缺 alt（没有 alt 等于没有可读文本）`)
      }
      if (typeof o.alt !== 'string') {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Svg.alt 不是字符串`)
      }
      if (o.alt.trim() === '') {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Svg 缺 alt（没有 alt 等于没有可读文本）`)
      }
      if (有孤立代理(o.alt)) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Svg.alt 含孤立 UTF-16 代理`)
      }
      if (o.alt.length > MOD_MAX_TEXT) throw new ModTreeError(`mod 元素树在 ${路径} 的 Svg.alt 超过 ${String(MOD_MAX_TEXT)} 字符`)
      for (const [键, 值] of [['width', o.width], ['height', o.height]] as const) {
        if (值 !== undefined && (typeof 值 !== 'number' || !Number.isFinite(值) || 值 <= 0 || 值 > 4096)) {
          throw new ModTreeError(`mod 元素树在 ${路径} 的 Svg.${键} 必须是 1..4096 的数字`)
        }
      }
      return {
        type: 'Svg',
        source: o.source,
        alt: o.alt,
        ...(typeof o.width === 'number' ? { width: o.width } : {}),
        ...(typeof o.height === 'number' ? { height: o.height } : {}),
      }
    }
    if (type === 'Raster') {
      if (typeof o.cells !== 'string') throw new ModTreeError(`mod 元素树在 ${路径} 的 Raster.cells 不是字符串`)
      if (typeof o.columns !== 'number' || !Number.isInteger(o.columns) || o.columns < 1 || o.columns > 200) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Raster.columns 必须是 1..200 的整数`)
      }
      if (typeof o.rows !== 'number' || !Number.isInteger(o.rows) || o.rows < 1 || o.rows > 100) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Raster.rows 必须是 1..100 的整数`)
      }
      if (o.cells.length !== o.columns * o.rows) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Raster.cells 长度必须等于 columns×rows`)
      }
      if (o.alt !== undefined && typeof o.alt !== 'string') throw new ModTreeError(`mod 元素树在 ${路径} 的 Raster.alt 不是字符串`)
      return { type: 'Raster', cells: o.cells, columns: o.columns, rows: o.rows, ...(typeof o.alt === 'string' ? { alt: o.alt } : {}) }
    }
    if (type === 'Markdown') {
      if (typeof o.text !== 'string' || o.text.length > MOD_MAX_TEXT) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Markdown.text 不是字符串或超过 ${String(MOD_MAX_TEXT)} 字符`)
      }
      if (有孤立代理(o.text)) {
        throw new ModTreeError(`mod 元素树在 ${路径} 的 Markdown.text 含孤立 UTF-16 代理`)
      }
      return { type: 'Markdown', text: o.text }
    }
    throw new ModTreeError(
      `mod 元素树在 ${路径} 用了不认识的元素 ${String(type)}（当前只有 ${MOD_ELEMENTS.join(' / ')}）`,
    )
  }
  return 走(input, 0, 'root')
}

/**
 * 树 → **渲染行**（纯函数；`宽` 给了就按显示宽折行）。
 *
 * 一期把 `Box` 拍平：`flexDirection:'row'` 的子节点**拼在同一行**，`column` 的各占一行。
 * 这就是状态带需要的全部布局能力（一行字、或左边标签右边数值）。
 */
export function 渲染树(tree: ModTreeNode | undefined, 宽?: number): { text: string; 样式: ModTextNode }[] {
  if (tree === undefined) return []
  const 出: { text: string; 样式: ModTextNode }[] = []
  const 拼 = (node: ModTreeNode): { text: string; 样式: ModTextNode }[] => {
    if (node.type === 'Text') {
      const 段s: { text: string; 样式: ModTextNode }[] = []
      const 原文 = node.text
      if (宽 === undefined || 宽 <= 0) return [{ text: 原文, 样式: node }]
      // 简单按字符数折（状态带是单行短文本；不做 CJK 宽度计算——那属于渲染层，见 spec 边界）
      for (let i = 0; i < 原文.length; i += 宽) 段s.push({ text: 原文.slice(i, i + 宽), 样式: node })
      return 段s.length === 0 ? [{ text: '', 样式: node }] : 段s
    }
    if (node.type === 'Progress') {
      const 最大 = node.max ?? 1
      const 比例 = 最大 <= 0 ? 0 : Math.min(1, Math.max(0, (node.value ?? 0) / 最大))
      const 格 = Math.round(比例 * 10)
      const 文本 = `${node.label} ${'█'.repeat(格)}${'░'.repeat(10 - 格)} ${node.valueText ?? `${String(Math.round(比例 * 100))}%`}`
      return [{ text: 文本, 样式: { type: 'Text', text: 文本 } }]
    }
    if (node.type === 'Code') {
      const 文本 = node.path === undefined ? node.source : `${node.path}\n${node.source}`
      return [{ text: 文本, 样式: { type: 'Text', text: 文本 } }]
    }
    if (node.type === 'Link') {
      const 文本 = node.label ?? node.href
      return [{ text: 文本, 样式: { type: 'Text', text: 文本 } }]
    }
    if (node.type === 'Button') {
      const 文本 = `[${node.label}]`
      return [{ text: 文本, 样式: { type: 'Text', text: 文本 } }]
    }
    if (node.type === 'Input') {
      const 文本 = `${node.label ?? '输入'}：${node.value ?? node.placeholder ?? ''}`
      return [{ text: 文本, 样式: { type: 'Text', text: 文本 } }]
    }
    if (node.type === 'Select') {
      const 文本 = `${node.label ?? '选择'}：${node.value ?? node.options[0]?.value ?? ''}`
      return [{ text: 文本, 样式: { type: 'Text', text: 文本 } }]
    }
    if (node.type === 'Svg') {
      // 终端没有矢量画布：给一行可读文本，不假装画出来
      const 文本 = `[图：${node.alt}]`
      return [{ text: 文本, 样式: { type: 'Text', text: 文本 } }]
    }
    if (node.type === 'Markdown') {
      return [{ text: node.text, 样式: { type: 'Text', text: node.text } }]
    }
    if (node.type === 'Raster') {
      const 行s: string[] = []
      for (let r = 0; r < node.rows; r += 1) 行s.push(node.cells.slice(r * node.columns, (r + 1) * node.columns))
      const 文本 = 行s.join('\n')
      return [{ text: 文本, 样式: { type: 'Text', text: 文本 } }]
    }
    // Box：row ⇒ 拼成一行；column ⇒ 各占一行
    if (node.flexDirection === 'row') {
      return [{
        text: node.children.map((c) => (c.type === 'Text' ? c.text : (c.type === 'Link' ? (c.label ?? c.href) : ''))).join(''),
        样式: { type: 'Text', text: '' },
      }]
    }
    return node.children.flatMap(拼)
  }
  for (const 段 of 拼(tree)) 出.push(段)
  return 出
}

/** 树 → 纯文本行（测试与「没有主题的宿主」用它）。 */
export function 树文本行(tree: ModTreeNode | undefined, 宽?: number): string[] {
  // **按 `\n` 展开成多行**：`Code` 的 source 自带换行，若不拆，store 的 2 行封顶会被一条字符串绕过
  return 渲染树(tree, 宽).flatMap((s) => s.text.split('\n'))
}

/** 树里所有可交互控件的 key（Button/Input/Select），按出现顺序去重。 */
export function 交互键s(tree: ModTreeNode | undefined): string[] {
  const 出: string[] = []
  const 走 = (node: ModTreeNode): void => {
    if (node.type === 'Button' || node.type === 'Input' || node.type === 'Select') {
      if (!出.includes(node.key)) 出.push(node.key)
      return
    }
    if (node.type === 'Box') for (const child of node.children) 走(child)
  }
  if (tree !== undefined) 走(tree)
  return 出
}
