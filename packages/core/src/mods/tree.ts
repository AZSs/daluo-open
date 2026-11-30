/**
 * **mod 的元素树**（`X-03`，spec/mods.md）：插件交给宿主画的**纯数据**。
 *
 * 为什么是数据而不是 React 元素：插件代码跑在 `node:vm` 里（`sandbox.ts`），它的对象不能直接进
 * 本 realm 的渲染树（跨 realm 的 `instanceof` 全是假，见 `repl-session` 那次教训）；而「声明一棵树、
 * 宿主自己画」也让**校验**成为可能——元素名、限额、字段类型都能在宿主这一侧判，插件写错的报错
 * 点名到元素，不会变成一屏空白。
 *
 * 一期只收 `Box` 与 `Text` 两件（`spec/mods.md` 决策 2）：状态带是一两行文字，flex 布局与交互控件
 * 是另一笔账（要点击回传、焦点、热键）。**少而真**好过全而假。
 */

/** 一期支持的元素名（**闭集**：不认识的元素名一律拒，不静默忽略）。 */
export const MOD_ELEMENTS = ['Box', 'Text'] as const
export type 元素名 = (typeof MOD_ELEMENTS)[number]

export interface ModTextNode {
  type: 'Text'
  /** 文本内容（一期只有纯文本，不收子元素：`Text` 套 `Text` 只会把排版复杂度翻倍）。 */
  text: string
  /** 主题槽名（`强调` / `次要` / `成功` / `失败` …）或 `#rrggbb`；不认识的槽名按 `次要` 画。 */
  color?: string
  bold?: boolean
  dimColor?: boolean
}

export interface ModBoxNode {
  type: 'Box'
  /** 一期只有 `row`：状态带是一行一行摞起来的，不做换行/对齐。 */
  flexDirection?: 'row' | 'column'
  children: ModTreeNode[]
}

export type ModTreeNode = ModBoxNode | ModTextNode

/** 限额（防一棵树把屏幕吃光：状态带最多两行，树也不该无限深）。 */
export const MOD_MAX_NODES = 200
export const MOD_MAX_DEPTH = 8
export const MOD_MAX_TEXT = 400

export class ModTreeError extends Error {}

/**
 * 校验并**归一**成一棵本 realm 的树（插件那边传过来的对象只读一遍就丢——不留引用）。
 *
 * 判据（都 fail loud，报错点名）：
 * - 元素名不在闭集里 ⇒ 报「不认识的元素」+ 名字（**不静默忽略**：忽略等于画出来缺一块，最难查）；
 * - 缺 `children` / `text` 或类型不对 ⇒ 报路径；
 * - 超节点数 / 深度 / 单段文本长度 ⇒ 报是哪一条（限额要能一句话说清）。
 */
export function 校验树(input: unknown): ModTreeNode | undefined {
  if (input === null || input === undefined) return undefined
  const 计数 = { n: 0 }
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
    throw new ModTreeError(
      `mod 元素树在 ${路径} 用了不认识的元素 ${String(type)}（一期只有 ${MOD_ELEMENTS.join(' / ')}）`,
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
    // Box：row ⇒ 拼成一行；column ⇒ 各占一行
    if (node.flexDirection === 'row') {
      return [{
        text: node.children.map((c) => (c.type === 'Text' ? c.text : '')).join(''),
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
  return 渲染树(tree, 宽).map((s) => s.text)
}
