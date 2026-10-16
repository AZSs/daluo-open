/**
 * 壳的**外框三块**（spec/tui.md 刀18）：模态面板 / 补全与搜索行 / 输入区。
 *
 * 为什么单独一支：`app.ts` 是「接线 + 键位」那个文件，它已经贴着源码预算红线；而这三块的形状
 * 只取决于**各自的入参**（对话框状态、候选表、编辑器窗口），不碰组件里那一堆 state
 * ⇒ 拿出去既压住了 `app.ts`，也让这三块能被单独量（对齐、光标切分不必起 pty）。
 *
 * 版式数字全部来自 `layout.ts`（页边距 / 标记字形 / 续行缩进），这里不再写第二份。
 */
import { createElement as h } from 'react'
import { Box, Text } from 'ink'
import { CONTINUATION, GLYPH, mark } from './layout.ts'
import { dialogRows, type DialogState } from './dialog.ts'
import type { EditorState } from './editor.ts'

/** 光标所在行的三段切分：`[光标前, 光标下字符(可能为空格), 光标后]`。 */
export function caretSegments(line: string, col: number): [string, string, string] {
  const at = Math.max(0, Math.min(col, line.length))
  return [line.slice(0, at), line.charAt(at) || ' ', line.slice(at + 1)]
}

/**
 * 模态面板（刀16 的 `/model` 与 `/status`）：**圆角框**。
 * 它是「另一层」的东西——框把它与对话分开（此前只靠缩进，看着像消息的一部分）。
 * 宽度给**内容宽**（框自己占 2 列）、盒内左右各留 1 列，故候选表可用宽是 `内容宽 - 4`；
 * 行数按消息区可用高度夹住（框的上下边各占 1 行），免得长候选表把面板顶出屏幕。
 */
export function modalPanel(dialog: DialogState, 内容宽: number, 高度: number): ReturnType<typeof h> {
  const 行 = dialogRows(dialog, 内容宽 - 4).slice(0, Math.max(1, 高度 - 2))
  return h(
    Box,
    { key: 'dialog', flexDirection: 'column', borderStyle: 'round', borderColor: 'gray', paddingX: 1, width: 内容宽 },
    ...行.map((r, i) => h(Text, { key: `d${i}`, ...(r.selected ? { inverse: true } : { color: 'gray' }) }, r.text)),
  )
}

/** 候选表的一行（命令名 + 说明）；`describe` 缺失就不画说明。 */
export interface MenuItemView { label: string; describe?: string }

/**
 * 输入区上方那一行块（刀9/刀10/刀12）：**补全候选表**、索引中的提示、`Ctrl+R` 的搜索行。
 * 三者**互斥**（候选表的闸门在 `app.ts`：搜索态下它是关的），故用一份入参把优先级写在一处：
 * 面板开着 → 什么都不画（位置让给面板）；候选表 > 索引提示 > 搜索行。
 * 高亮行用 `▸` + 青色、说明文字灰色（同 `wave-agent` `CommandMenu`）。
 */
export function menuView(o: {
  让位: boolean
  候选中: boolean
  items: readonly MenuItemView[]
  cur: number
  hasMore: boolean
  索引中: boolean
  搜索行: string | null
}): ReturnType<typeof h>[] {
  if (o.让位) return []
  if (o.候选中) {
    return [
      ...o.items.map((it, i) => {
        const sel = i === o.cur
        return h(
          Text,
          { key: `m${i}`, ...(sel ? { color: 'cyan' } : {}) },
          sel ? '▸ ' : '  ',
          it.label,
          it.describe ? h(Text, { color: 'gray' }, `  ${it.describe}`) : null,
        )
      }),
      ...(o.hasMore ? [h(Text, { key: 'm-more', color: 'gray' }, `  …还有更多（继续打字收窄）`)] : []),
    ]
  }
  if (o.索引中) return [h(Text, { key: 'm-loading', color: 'gray' }, '  正在索引工作区文件…')]
  if (o.搜索行 === null) return []
  return [h(
    Text,
    { key: 'search' },
    h(Text, { color: 'yellow' }, '反向搜索'),
    h(Text, { color: 'gray' }, ` ${o.搜索行}`),
  )]
}

/**
 * 输入区（刀8）：首行 `❯ `——与消息区里用户那行的标记**同一字形**（你说的那句和它落地的那行长一样）、
 * 续行缩进到正文列（`CONTINUATION`）；光标处反色（同类一致的「反色块」光标）。
 * 模态层开着时**连输入区一起顶掉**（模态就是「别的都不能动」）——由 `让位` 表达。
 */
export function inputView(
  win: { start: number; rows: readonly string[] },
  editor: EditorState,
  让位: boolean,
): ReturnType<typeof h>[] {
  if (让位) return []
  return win.rows.map((line, i) => {
    const gutter = i === 0 ? mark(GLYPH.user) : CONTINUATION
    if (win.start + i !== editor.row) return h(Text, { key: `e${i}` }, h(Text, { color: 'green' }, gutter), line)
    const [pre, at, post] = caretSegments(line, editor.col)
    return h(
      Text,
      { key: `e${i}` },
      h(Text, { color: 'green' }, gutter),
      pre,
      h(Text, { inverse: true }, at),
      post,
    )
  })
}
