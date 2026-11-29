/**
 * 工作台多区域停靠：数据契约。
 *
 * **设计参考**：字段与行为照 `the-snowpear/omp-studio` v0.2.12 的 dock 模型写
 * （`apps/renderer/src/dock/types.ts`；照设计写，未复制源码）。按一期范围做了**裁剪与替换**：
 * - 删除 `floats` / `pin` / `floatCoordinateVersion`（浮窗、吸附、五档 Pin 属二期，见
 *   `spec/web-workbench-regions.md` 决策 6）；
 * - 删除 `agentPanels` / `browserPages` / `fileViews` / `diagramViews` / `lastBrowserPage`
 *   （它们把布局变成业务注册表，一期不保留）；
 * - 删除 `presetId` / `DockPreset` / `DockScope` / 撤销栈（一期不做模板与撤销）；
 * - 删除受管实例 id 的 `@n` 形式（一期每个工具只有一个实例，所以不写"冲突就聚焦已有实例"的规则）；
 * - 面板 id 枚举换成大罗自己的 `面板ids`（上游是 omp 的 27 个工具）。
 *
 * 保留上游原样的部分：字段名、区域名、尺寸常量、`target.index` 的"移除前空隙"语义、
 * 组上限 2、`hidden` 回程地址表、`cards` 偏好表。
 */

/** 一期注册的面板：会话列表 + 文件 / 终端 / 变更 / 回退。 */
export const 面板ids = ['sessions', 'files', 'term', 'diff', 'rewind'] as const
export type 面板id = (typeof 面板ids)[number]

export const 是面板id = (value: unknown): value is 面板id =>
  typeof value === 'string' && (面板ids as readonly string[]).includes(value)

/** 四个停靠区域。与上游一致：left / rail 是扁平卡片列表，right / bottom 是标签组。 */
export type 区域id = 'left' | 'rail' | 'right' | 'bottom'

/** rail 的三态（上游 `RailMode`）：hidden 不渲染，expanded 是卡片列，compact 是图标列 + 单卡浮层。 */
export type rail模式 = 'hidden' | 'expanded' | 'compact'

/** 标签组：`active` 必须是 `panels` 的成员（数据契约 4）。 */
export interface 标签组 {
  id: string
  panels: 面板id[]
  active: 面板id
}

/** 一处 live 位置。left / rail 只用 index，right / bottom 用 groupId + index。 */
export interface 位置 {
  region: 区域id
  groupId?: string
  index?: number
}

/** 卡片偏好：与位置无关，隐藏时保留、关闭时删除。 */
export interface 卡片偏好 {
  collapsed: boolean
  height: number | null
  /** 左栏多卡共用剩余高度时的相对份额（上游 `leftShare`）。 */
  leftShare?: number
}

export interface 布局 {
  /** 格式门：不等于 1 时整包丢弃回默认（AC-9），不走逐字段迁移。 */
  version: 1
  left: { visible: boolean; width: number; ratio: number; panels: 面板id[] }
  rail: { mode: rail模式; lastMode: 'expanded' | 'compact'; width: number; panels: 面板id[] }
  right: { visible: boolean; size: number; ratio: number; groups: 标签组[] }
  bottom: { visible: boolean; expanded: boolean; size: number; ratio: number; groups: 标签组[] }
  /** 非 live 面板的回程地址表（AC-6：隐藏再打开要回到原位）。 */
  hidden: Partial<Record<面板id, 位置>>
  cards: Record<面板id, 卡片偏好>
}

/** 落点：`split` 只对 right / bottom 有意义；`index` 是**移除前**列表里的空隙（数据契约 6）。 */
export type 落点 = 位置 & { split?: 'before' | 'after' }

export type 布局动作 =
  | { type: 'move'; panels: 面板id[]; target: 落点 }
  | { type: 'open'; panel: 面板id }
  /** 只显形、不改位置（不进任何历史）。 */
  | { type: 'reveal'; panel: 面板id }
  | { type: 'hide'; panels: 面板id[] }
  | { type: 'activate'; groupId: string; panel: 面板id }
  | { type: 'region'; region: 区域id; visible: boolean }
  | { type: 'railMode'; mode: rail模式 }
  | { type: 'bottomExpanded'; expanded: boolean }
  | { type: 'card'; panel: 面板id; collapsed?: boolean; height?: number | null }
  | { type: 'left-card-shares'; shares: Partial<Record<面板id, number | null>> }
  | { type: 'resize'; region: 区域id; size?: number; ratio?: number }
  | { type: 'apply'; layout: 布局 }

/** 尺寸与比例规则（上游 model.ts:526-535，单点定义）。 */
export const 尺寸范围 = {
  left: { min: 200, max: 400, 缺省: 272 },
  rail: { min: 280, max: 480, 缺省: 320 },
  right: { min: 320, max: Number.POSITIVE_INFINITY, 缺省: 480 },
  bottom: { min: 120, max: Number.POSITIVE_INFINITY, 缺省: 240 },
} as const

export const 比例范围 = { min: 0.15, max: 0.85, 缺省: 0.5 } as const

/** 区域最多两组（数据契约 4；上游把 2 写死在 split / 载入合并 / ratio 重置三处）。 */
export const 每区域最多组数 = 2

/** 拖放进入拖动的位移阈值（上游 pointerDrag.ts:30）。 */
export const 拖动阈值px = 6

/** 标签组两侧多少像素内算"分屏带"（上游 gestures.ts:100-113）。 */
export const 分屏带px = 24
