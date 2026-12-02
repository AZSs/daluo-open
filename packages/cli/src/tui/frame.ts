/**
 * 整页的**根布局**（spec/tui.md 刀18 的栅格 + 刀23 的钉底；刀85 从 `app.ts` 搬出）。
 *
 * 搬出来的理由只有体积：这一块是「把已经画好的五段按次序摞起来」，不碰组件里任何 state
 * （刀80 搬 `scrollReadout` 是同一条理由——`app.ts` 顶着 800 行红线，而这一刀要往里接线）。
 *
 * 根布局（刀18 的栅格 + 刀23 的**钉底**）：左右页边距 + 三段分区（表头 / 消息区 / 输入区），
 * 段间通栏分隔线，输入区与状态栏**恒在屏幕最后两行**。
 *
 * 为什么整页 `paddingX` 而不是给每块加前缀空格：ink 的折行按**盒**的内容宽算——盒有边距，
 * 超宽行的续行就落在版心左沿；靠前缀空格凑出来的边距，折行时续行会顶回第 0 列。
 *
 * **钉底落在「消息区恒占 `height` 行」上**（不做在这里、在 `chrome.ts` 的 `bodyRows`）：ink 的
 * `calculateLayout` 只给根节点 `setWidth(终端列数)`、从不设高度 ⇒ 根盒与 `flexGrow` 都没有可分配
 * 的空间，三块的落点只能由**内容行数**决定（实帧：空会话时消息区两三行 ⇒ 整块塌在顶部，
 * 输入区离屏幕底还差二十几行）。所以下面这个盒仍是 `flexGrow`（写法与刀18 一致，别改它——见
 * `bodyRows` 里那条「给盒写死 height 会被 ink 的裁剪吃掉第一行」的记录）。
 */
import { createElement as h } from 'react'
import { Box, Text } from 'ink'

import { PAGE_MARGIN, divider } from './layout.ts'
import { displayWidth } from './text-width.ts'
import { agentLines, type AgentActivity } from './screen.ts'
import { formatTokens } from './status-bar.ts'
import type { Theme } from './theme.ts'

/** 五段的内容（都由 `chrome.ts` 的 `*View` 画好，这一层只负责次序与钉底）。 */
export interface FrameInput {
  表头: string
  body: ReturnType<typeof h>[]
  menu: ReturnType<typeof h>[]
  prompt: ReturnType<typeof h>[]
  inputRows: ReturnType<typeof h>[]
  /** 状态栏那一行文本（`statusView` 的产物）。 */
  status: string
  /** 排队读数（刀60）：`null` = 没有排队，整行不出现（不占高）。 */
  队列行: string | null
  /** 子执行体活动面板（2026-11-25）：一行一个在跑的子代理/验证者/成员/工作流节点；空数组不占高。 */
  代理活动?: readonly AgentActivity[]
  busy: boolean
  内容宽: number
  主题: Theme
  /** **mod 状态带**（`X-03`）：输入框上方那几行；空数组/缺省 = 一行都不画（零回归）。 */
  modBand?: readonly string[]
  /** **mod 面板**（`X-03`）：状态带之前的只读面板行；空数组/缺省 = 一行都不画。 */
  modPane?: readonly string[]
  /** **mod 状态行**（`$.ui.status`）：面板/带之后、输入框之前。 */
  modStatus?: readonly string[]
  /** **mod 短提示**（`$.ui.toast`）：状态行之后；过期由宿主清。 */
  modToast?: readonly string[]
  /** 右侧预览栏（TUI 文件预览，issue #89）；`null`/缺省 = 没有。body 已按 `左宽` 折行。 */
  预览?: { readonly 行s: readonly { readonly text: string; readonly 目标: boolean }[]; readonly 预览宽: number; readonly 左宽: number } | null
}

export function frameView(o: FrameInput): ReturnType<typeof h> {
  const { 主题 } = o
  return h(
    Box,
    { flexDirection: 'column', height: '100%', paddingX: PAGE_MARGIN },
    h(Text, { bold: true }, o.表头),
    h(Text, { color: 主题.色.次要 }, divider(o.内容宽)),
    o.预览 === undefined || o.预览 === null
      ? h(Box, { flexDirection: 'column', flexGrow: 1, overflowY: 'hidden' }, ...o.body)
      : h(
        Box,
        { flexDirection: 'row', flexGrow: 1, overflowY: 'hidden' },
        h(Box, { flexDirection: 'column', width: o.预览.左宽 }, ...o.body),
        h(
          Box,
          { flexDirection: 'column', width: o.预览.预览宽 },
          ...o.预览.行s.map((行, i) => h(Text, { key: `pv${String(i)}`, color: 行.目标 ? 主题.色.强调 : 主题.色.次要 }, `│ ${行.text}`)),
        ),
      ),
    h(Box, { flexDirection: 'column' }, ...o.menu),
    /**
     * **mod 状态带**（`X-03`，spec/mods.md）：落在**输入框上方**、候选表下方（与 wave 的
     * `AbovePrompt` 同位置）。空数组 ⇒ 一行都不画（没有 mod 的宿主要与改动前逐字一致）。
     */
    ...(o.modPane ?? []).map((line, i) => h(Text, { key: `mp${String(i)}`, color: 主题.色.次要 }, 裁到宽(line, o.内容宽))),
    ...(o.modBand ?? []).map((line, i) => h(Text, { key: `mb${String(i)}`, color: 主题.色.次要 }, 裁到宽(line, o.内容宽))),
    // AC-18：toast **在 status 之前**（先出现的短提示更靠近对话流）
    ...(o.modToast ?? []).map((line, i) => h(Text, { key: `mt${String(i)}`, color: 主题.色.强调 }, 裁到宽(line, o.内容宽))),
    ...(o.modStatus ?? []).map((line, i) => h(Text, { key: `ms${String(i)}`, color: 主题.色.次要 }, 裁到宽(line, o.内容宽))),
    h(Box, { flexDirection: 'column' }, ...o.prompt),
    ...agentLines(o.代理活动 ?? [], Date.now(), formatTokens).map((line, i) => h(Text, { key: `ag${String(i)}`, color: 主题.色.次要 }, line)),
    ...(o.队列行 === null ? [] : [h(Text, { color: 主题.色.次要 }, o.队列行)]),
    h(Text, { color: 主题.色.次要 }, ' '),
    h(Text, { color: 主题.色.次要 }, divider(o.内容宽)),
    h(Box, { flexDirection: 'column' }, ...o.inputRows),
    h(Text, { color: o.busy ? 主题.色.忙碌 : 主题.色.次要 }, o.status),
  )
}

/**
 * 把一行裁到 `宽`（显示列）——**状态带必须自己裁**（`X-03` 第一轮审查 P1-a）：
 * `app.ts` 的高度预算按「行数」算，而 Ink 会把超宽行**折成多行** ⇒ 实际占用 > 预算 ⇒ 消息区高度算错。
 * 裁掉的部分如实给省略号（不静默少画）。
 */
export function 裁到宽(line: string, 宽: number): string {
  if (宽 <= 0) return line
  // 一期状态带是单行短文本；按显示宽裁（`displayWidth` 与 TUI 其余部分同一把尺）
  if (displayWidth(line) <= 宽) return line
  const 限 = Math.max(1, 宽 - 1)
  let 出 = ''
  let 列 = 0
  for (const 字 of line) {
    const w = Math.max(0, displayWidth(字))
    if (列 + w > 限) break
    出 += 字
    列 += w
  }
  return `${出}…`
}
