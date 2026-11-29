/**
 * 工作台落点判定：**纯几何**。
 *
 * **设计参考**：判定规则照 `the-snowpear/omp-studio` v0.2.12 的
 * `apps/renderer/src/dock/gestures.ts`（`readDockTarget`）写（照设计写，未复制源码）。
 *
 * 上游把判定整套塞在 DOM 扫描里（`gestures.ts:53-146`：`elementsFromPoint`、`closest`、
 * `querySelector`），这是它最难测的部分。本仓拆成两层：DOM 层只负责采集
 * `工作台几何`（各区域/组/标签中线/卡片中线），判定全在这里，因此可以无界面单测
 * （见 `spec/web-workbench-regions.md` 决策 4 与 AC-3/AC-4/AC-5/AC-15）。
 */

import { 分屏带px, 拖动阈值px, type 面板id, type 落点, type 区域id } from './types.ts'

export interface 矩形 {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export interface 点 {
  readonly x: number
  readonly y: number
}

export const 点在矩形内 = (点: 点, 矩形: 矩形): boolean =>
  点.x >= 矩形.left && 点.x <= 矩形.right && 点.y >= 矩形.top && 点.y <= 矩形.bottom

/** 卡片（left / rail）与标签（right / bottom）都用"中线"决定插到第几个之前。 */
export interface 中线命中 {
  readonly panel: 面板id
  /** 卡片用 y 中线，标签用 x 中线。 */
  readonly 中线: number
}

export interface 组几何 {
  readonly id: string
  readonly rect: 矩形
  /** 标签条区域；指针落在其中才按标签中线算索引。 */
  readonly 标签条?: 矩形
  readonly 标签?: readonly 中线命中[]
}

export interface 区域几何 {
  readonly region: 区域id
  readonly rect: 矩形
  readonly cards?: readonly 中线命中[]
  readonly groups?: readonly 组几何[]
  /** 区域当前是空态（"添加工具"占位）。 */
  readonly 空?: boolean
}

export interface 入口几何 {
  readonly region: 区域id
  readonly rect: 矩形
}

export interface 工作台几何 {
  readonly bounds: 矩形
  readonly regions: readonly 区域几何[]
  /** 隐藏区域的入口按钮：拖到它上面等于"放进那个区域"（上游 `[data-dock-entry]`）。 */
  readonly entries?: readonly 入口几何[]
}

/** AC-15：位移不到 6px 不算拖动，抬手按点击处理。 */
export const 过拖动阈值 = (起点: 点, 当前: 点, 阈值: number = 拖动阈值px): boolean =>
  Math.hypot(当前.x - 起点.x, 当前.y - 起点.y) >= 阈值

/** 上游 `cardHit`：插到第一张"中线在指针之后"的卡之前；拖动源自身不参与比较，但索引仍按原列表算。 */
function 卡片索引(cards: readonly 中线命中[], y: number, 拖动集: ReadonlySet<面板id>): number {
  for (let 索引 = 0; 索引 < cards.length; 索引++) {
    const 卡 = cards[索引]!
    if (拖动集.has(卡.panel)) continue
    if (y < 卡.中线) return 索引
  }
  return cards.length
}

/** 标签索引（上游 gestures.ts:95-98）：按 x 与每个标签中线比较，找不到就是末尾。 */
function 标签索引(标签: readonly 中线命中[], x: number): number {
  const 索引 = 标签.findIndex((项) => x < 项.中线)
  return 索引 < 0 ? 标签.length : 索引
}

/**
 * 判定一次拖放的落点。返回 `null` 表示"没有可接的区域"（一期没有浮窗，所以就是不动）。
 *
 * 顺序与上游一致：隐藏区域入口 → 组（标签条 → 分屏带 → 组整体）→ 卡片区 → 空区域。
 */
export function 判定落点(指针: 点, 几何: 工作台几何, 拖动中: readonly 面板id[]): 落点 | null {
  if (!点在矩形内(指针, 几何.bounds)) return null
  const 拖动集 = new Set(拖动中)

  for (const 入口 of 几何.entries ?? []) {
    if (!点在矩形内(指针, 入口.rect)) continue
    const 区域 = 几何.regions.find((项) => 项.region === 入口.region)
    if ((入口.region === 'left' || 入口.region === 'rail') && 区域?.cards) {
      return { region: 入口.region, index: 卡片索引(区域.cards, 指针.y, 拖动集) }
    }
    return { region: 入口.region }
  }

  for (const 区域 of 几何.regions) {
    for (const 组 of 区域.groups ?? []) {
      if (!点在矩形内(指针, 组.rect)) continue
      if (组.标签条 && 组.标签 && 点在矩形内(指针, 组.标签条)) {
        return { region: 区域.region, groupId: 组.id, index: 标签索引(组.标签, 指针.x) }
      }
      if (区域.region === 'right' || 区域.region === 'bottom') {
        // 边缘 24px 是分屏带；已有两组时选现有组，绝不建第三组（AC-5）。
        const 坐标 = 区域.region === 'right' ? 指针.y : 指针.x
        const 起 = 区域.region === 'right' ? 区域.rect.top : 区域.rect.left
        const 止 = 区域.region === 'right' ? 区域.rect.bottom : 区域.rect.right
        if (坐标 - 起 < 分屏带px || 止 - 坐标 < 分屏带px) {
          const 靠前 = 坐标 - 起 < 分屏带px
          const 组列表 = 区域.groups ?? []
          const 现有 = 组列表.length >= 2 ? 组列表[靠前 ? 0 : 1] : undefined
          return 现有
            ? { region: 区域.region, groupId: 现有.id }
            : { region: 区域.region, split: 靠前 ? 'before' : 'after' }
        }
      }
      return { region: 区域.region, groupId: 组.id }
    }
  }

  for (const 区域 of 几何.regions) {
    if ((区域.region === 'left' || 区域.region === 'rail') && 区域.cards && 点在矩形内(指针, 区域.rect)) {
      return { region: 区域.region, index: 卡片索引(区域.cards, 指针.y, 拖动集) }
    }
  }

  for (const 区域 of 几何.regions) {
    if (区域.空 && 点在矩形内(指针, 区域.rect)) return { region: 区域.region }
  }

  return null
}
