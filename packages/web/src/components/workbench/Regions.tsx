/**
 * 工作台四区域停靠壳（受控）。
 *
 * 设计参考：`the-snowpear/omp-studio` v0.2.12 的 `apps/renderer/src/dock/DockRegions.tsx`
 * 与 `dock.css`（照结构与观感写，未复制源码）。大罗只保留四区域、标签组、卡片列、
 * 隐藏入口与简易拖放；浮窗 / 吸附 / Pin / 撤销属二期。
 *
 * 这里是**受控组件**：布局只从 props 读，所有变更经 `派发` 提交。拖动过程只改本地
 * 预览态（浮标、落点高亮、宽度/比例预览），`pointerup` 时才派发一次。
 */

import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type * as React from 'react'

import {
  判定落点,
  过拖动阈值,
  type 入口几何,
  type 工作台几何,
  type 矩形,
  type 区域几何,
  type 组几何,
  type 中线命中,
  type 点,
} from '../../workbench/regions/drop.ts'
import { 取面板定义, type 面板摘要输入 } from '../../workbench/regions/registry.ts'
import { 用外点与Esc关闭 } from '../../useDismissPopover.ts'
import {
  面板ids,
  尺寸范围,
  比例范围,
  是面板id,
  type 卡片偏好,
  type 布局,
  type 布局动作,
  type 标签组,
  type 区域id,
  type 面板id,
  type 落点,
} from '../../workbench/regions/types.ts'
import '../../styles/workbench-regions.css'

export interface RegionsProps {
  readonly 布局: 布局
  readonly 派发: (动作: 布局动作) => void
  readonly 面板内容: Readonly<Record<面板id, React.ReactNode>>
  readonly 面板摘要数据?: Readonly<Partial<Record<面板id, 面板摘要输入>>>
  /** 中间列（网格第 3 列）：对话正文等主体内容由调用方传入，壳不管它是什么。 */
  readonly 对话?: React.ReactNode
}

const 是区域id = (值: string | undefined): 值 is 区域id =>
  值 === 'left' || 值 === 'rail' || 值 === 'right' || 值 === 'bottom'

const 夹取 = (值: number, 最小: number, 最大: number): number => Math.min(最大, Math.max(最小, 值))

const 取标题 = (id: 面板id): string => 取面板定义(id)?.标题 ?? id

const 读矩形 = (元素: Element): 矩形 => {
  const r = 元素.getBoundingClientRect()
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
}

/**
 * DOM 层：把 markup 上的 data-* 读成纯几何，判定交给 `判定落点`（`drop.ts`）。
 *
 * 只读当前可见的 `[data-region]`。隐藏区域由 `[data-entry]` 入口条表示，
 * 所以这里不需要（也不该）猜隐藏区域的位置。
 */
export function 采集几何(root: HTMLElement): 工作台几何 {
  const bounds = 读矩形(root)
  const regions: 区域几何[] = []

  for (const 区域节点 of root.querySelectorAll<HTMLElement>('[data-region]')) {
    const region = 区域节点.dataset.region
    if (!是区域id(region)) continue

    const cards: 中线命中[] = []
    const 卡片列表 = 区域节点.querySelector<HTMLElement>('[data-cards]')
    if (卡片列表) {
      for (const 卡片节点 of 卡片列表.querySelectorAll<HTMLElement>('[data-card]')) {
        const panel = 卡片节点.dataset.card
        if (!是面板id(panel)) continue
        const r = 卡片节点.getBoundingClientRect()
        cards.push({ panel, 中线: r.top + r.height / 2 })
      }
    }

    const groups: 组几何[] = []
    for (const 组节点 of 区域节点.querySelectorAll<HTMLElement>('[data-group]')) {
      const id = 组节点.dataset.group
      if (id === undefined) continue
      const 标签条节点 = 组节点.querySelector<HTMLElement>('[data-tabs]')
      const 标签: 中线命中[] = []
      if (标签条节点) {
        for (const 标签节点 of 标签条节点.querySelectorAll<HTMLElement>('[data-tab]')) {
          const panel = 标签节点.dataset.tab
          if (!是面板id(panel)) continue
          const r = 标签节点.getBoundingClientRect()
          标签.push({ panel, 中线: r.left + r.width / 2 })
        }
      }
      groups.push({
        id,
        rect: 读矩形(组节点),
        ...(标签条节点 ? { 标签条: 读矩形(标签条节点) } : {}),
        ...(标签.length > 0 ? { 标签 } : {}),
      })
    }

    const 空 = 区域节点.querySelector('[data-empty]') !== null
    regions.push({
      region,
      rect: 读矩形(区域节点),
      ...(cards.length > 0 ? { cards } : {}),
      ...(groups.length > 0 ? { groups } : {}),
      ...(空 ? { 空: true } : {}),
    })
  }

  const entries: 入口几何[] = []
  for (const 入口节点 of root.querySelectorAll<HTMLElement>('[data-entry]')) {
    const region = 入口节点.dataset.entry
    if (是区域id(region)) entries.push({ region, rect: 读矩形(入口节点) })
  }

  return { bounds, regions, ...(entries.length > 0 ? { entries } : {}) }
}

/** 拖动中的落点提示（相对 root 的坐标），只用于画高亮，不参与判定。 */
interface 落点提示 {
  readonly 类别: 'line' | 'zone'
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

interface 拖动状态 {
  readonly panels: readonly 面板id[]
  readonly x: number
  readonly y: number
  readonly 落点: 落点 | null
  readonly 提示: 落点提示 | null
}

interface 比例预览 {
  readonly region: 'right' | 'bottom'
  readonly ratio: number
}

const 转提示 = (几何: 工作台几何, 矩形: 矩形, 类别: 'line' | 'zone'): 落点提示 => ({
  类别,
  left: 矩形.left - 几何.bounds.left,
  top: 矩形.top - 几何.bounds.top,
  width: 矩形.right - 矩形.left,
  height: 矩形.bottom - 矩形.top,
})

/**
 * 把判定结果翻译成一根插入线或一块落区。规则与 `判定落点` 的分支一一对应：
 * 入口 → 标签条 → 分屏带 → 卡片中线 → 区域整体。
 */
function 计算落点提示(几何: 工作台几何, 落点: 落点): 落点提示 | null {
  const 区域 = 几何.regions.find((项) => 项.region === 落点.region)
  const 入口 = 几何.entries?.find((项) => 项.region === 落点.region)
  if (入口) return 转提示(几何, 入口.rect, 'zone')

  if (区域 && 落点.groupId !== undefined) {
    const 组 = 区域.groups?.find((项) => 项.id === 落点.groupId)
    if (组) {
      if (落点.index !== undefined && 组.标签条 && 组.标签 && 组.标签.length > 0) {
        const 索引 = Math.min(落点.index, 组.标签.length)
        const x =
          索引 === 0
            ? 组.标签条.left
            : 索引 >= 组.标签.length
              ? 组.标签条.right
              : (组.标签[索引 - 1]!.中线 + 组.标签[索引]!.中线) / 2
        return 转提示(
          几何,
          { left: x - 1, top: 组.标签条.top, right: x + 1, bottom: 组.标签条.bottom },
          'line',
        )
      }
      return 转提示(几何, 组.rect, 'zone')
    }
  }

  if (区域 && 落点.split) {
    const { left, top, right, bottom } = 区域.rect
    if (落点.region === 'right') {
      const 中点 = top + (bottom - top) / 2
      return 转提示(
        几何,
        落点.split === 'before' ? { left, top, right, bottom: 中点 } : { left, top: 中点, right, bottom },
        'zone',
      )
    }
    const 中点 = left + (right - left) / 2
    return 转提示(
      几何,
      落点.split === 'before' ? { left, top, right: 中点, bottom } : { left: 中点, top, right, bottom },
      'zone',
    )
  }

  if (区域) {
    if (区域.cards && 落点.index !== undefined && 区域.cards.length > 0) {
      const 索引 = Math.min(落点.index, 区域.cards.length)
      const y =
        索引 === 0
          ? 区域.rect.top
          : 索引 >= 区域.cards.length
            ? 区域.rect.bottom
            : (区域.cards[索引 - 1]!.中线 + 区域.cards[索引]!.中线) / 2
      return 转提示(几何, { left: 区域.rect.left, top: y - 1, right: 区域.rect.right, bottom: y + 1 }, 'line')
    }
    return 转提示(几何, 区域.rect, 'zone')
  }

  return null
}

interface 卡片视图Props {
  readonly id: 面板id
  readonly 偏好: 卡片偏好
  readonly 摘要数据: 面板摘要输入 | undefined
  readonly 内容: React.ReactNode
  readonly 派发: (动作: 布局动作) => void
  readonly 开始拖动: (event: React.PointerEvent<HTMLElement>, panels: readonly 面板id[]) => void
  readonly 点击被抑制: () => boolean
}

/** 单张卡片：标题行可折叠/拖动，右下角关闭，正文按偏好高度渲染。 */
function 卡片视图(props: 卡片视图Props): React.ReactElement {
  const { id, 偏好, 摘要数据, 内容, 派发, 开始拖动, 点击被抑制 } = props
  const 正文id = useId()
  const 标题 = 取标题(id)
  const 摘要 = 偏好.collapsed && 摘要数据 ? (取面板定义(id)?.摘要?.(摘要数据) ?? null) : null

  const 切换折叠 = (): void => {
    if (点击被抑制()) return
    派发({ type: 'card', panel: id, collapsed: !偏好.collapsed })
  }

  const 键盘 = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      切换折叠()
    } else if (event.key === 'Delete') {
      event.preventDefault()
      派发({ type: 'hide', panels: [id] })
    }
  }

  return (
    <section className={`dock-card${偏好.collapsed ? ' is-collapsed' : ''}`} data-card={id} data-dock-card={id}>
      <div
        className="dock-card-header"
        role="button"
        tabIndex={0}
        aria-expanded={!偏好.collapsed}
        aria-controls={正文id}
        title={标题}
        onPointerDown={(event) => 开始拖动(event, [id])}
        onClick={切换折叠}
        onKeyDown={键盘}
      >
        <span className="dock-card-chevron" aria-hidden="true">
          {偏好.collapsed ? '▸' : '▾'}
        </span>
        <span className="dock-card-title">{标题}</span>
        {摘要 ? (
          <span className={`dock-card-summary tone-${摘要.tone ?? 'normal'}`} title={摘要.text}>
            {摘要.text}
          </span>
        ) : null}
      </div>
      {!偏好.collapsed ? (
        <div
          className="dock-card-body"
          id={正文id}
          style={偏好.height === null ? undefined : { height: 偏好.height }}
        >
          <div className="dock-panel">{内容}</div>
        </div>
      ) : null}
      <button
        type="button"
        className="dock-card-close"
        aria-label={`隐藏${标题}`}
        title="隐藏工具"
        onPointerDown={(event) => {
          event.stopPropagation()
        }}
        onClick={(event) => {
          event.stopPropagation()
          if (点击被抑制()) return
          派发({ type: 'hide', panels: [id] })
        }}
      >
        ×
      </button>
    </section>
  )
}

interface 分组视图Props {
  readonly 组: 标签组
  readonly 区域: 'right' | 'bottom'
  readonly 展开: boolean
  readonly 比例: number
  readonly 目标: boolean
  readonly 内容: Readonly<Record<面板id, React.ReactNode>>
  readonly 派发: (动作: 布局动作) => void
  readonly 开始拖动: (event: React.PointerEvent<HTMLElement>, panels: readonly 面板id[]) => void
  readonly 点击被抑制: () => boolean
}

/** 一个标签组：顶部标签条 + 激活面板正文。底栏折叠时只留标签条。 */
function 分组视图(props: 分组视图Props): React.ReactElement {
  const { 组, 区域, 展开, 比例, 目标, 内容, 派发, 开始拖动, 点击被抑制 } = props
  const 正文id = useId()
  const 激活 = 组.panels.includes(组.active) ? 组.active : (组.panels[0] ?? 组.active)

  const 激活标签 = (id: 面板id): void => {
    if (点击被抑制()) return
    派发({ type: 'activate', groupId: 组.id, panel: id })
    if (区域 === 'bottom' && !展开) 派发({ type: 'bottomExpanded', expanded: true })
  }

  const 条点击 = (): void => {
    if (点击被抑制()) return
    if (区域 === 'bottom' && !展开) 派发({ type: 'bottomExpanded', expanded: true })
  }

  const 标签键盘 = (event: React.KeyboardEvent<HTMLElement>, id: 面板id): void => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      激活标签(id)
    } else if (event.key === 'Delete') {
      event.preventDefault()
      派发({ type: 'hide', panels: [id] })
    }
  }

  return (
    <div className={`dock-group${目标 ? ' is-drop-target' : ''}`} data-group={组.id} style={{ flex: `${String(比例)} 1 0` }}>
      <div
        className="dock-tabs"
        data-tabs=""
        data-dock-tabs={区域}
        role="tablist"
        aria-label={区域 === 'right' ? '右侧工具标签' : '底栏工具标签'}
        onClick={条点击}
      >
        {组.panels.map((id) => {
          const 标题 = 取标题(id)
          return (
            <div
              key={id}
              className={`dock-tab${id === 激活 ? ' is-active' : ''}`}
              data-tab={id}
              data-dock-tab={id}
              role="tab"
              tabIndex={0}
              aria-selected={id === 激活}
              aria-controls={正文id}
              title={标题}
              onPointerDown={(event) => 开始拖动(event, [id])}
              onClick={(event) => {
                event.stopPropagation()
                激活标签(id)
              }}
              onKeyDown={(event) => 标签键盘(event, id)}
            >
              <span className="dock-tab-glyph" aria-hidden="true">
                {标题.slice(0, 1)}
              </span>
              <span>{标题}</span>
            </div>
          )
        })}
      </div>
      {展开 ? (
        <div className="dock-group-body" id={正文id} role="tabpanel">
          <div className="dock-panel">{内容[激活]}</div>
        </div>
      ) : null}
    </div>
  )
}

export function Regions(props: RegionsProps): React.ReactElement | null {
  const { 布局, 派发, 面板内容, 面板摘要数据, 对话 } = props
  const 根 = useRef<HTMLDivElement>(null)
  const [拖动, set拖动] = useState<拖动状态 | null>(null)
  const [左宽预览, set左宽预览] = useState<number | null>(null)
  const [比例预览, set比例预览] = useState<比例预览 | null>(null)
  const [紧凑聚焦, set紧凑聚焦] = useState<面板id | null>(null)
  const 点击抑制参考 = useRef(false)
  const 清理参考 = useRef<(() => void) | null>(null)
  /** 「添加 / 取回工具」菜单：隐藏面板唯一的回收入口（否则 hide 是不可逆的）。 */
  const [工具菜单, set工具菜单] = useState<string | null>(null)
  const 工具菜单容器 = useRef<HTMLDivElement>(null)
  用外点与Esc关闭({ 打开: 工具菜单 !== null, 关闭: () => { set工具菜单(null) }, 容器: 工具菜单容器 })

  useEffect(
    () => () => {
      清理参考.current?.()
      document.body.classList.remove('dock-dragging', 'dock-resizing')
    },
    [],
  )

  const 点击被抑制 = (): boolean => 点击抑制参考.current

  const 抑制一次点击 = (): void => {
    点击抑制参考.current = true
    window.setTimeout(() => {
      点击抑制参考.current = false
    }, 0)
  }

  function 开始面板拖动(event: React.PointerEvent<HTMLElement>, panels: readonly 面板id[]): void {
    if (event.button !== 0) return
    const 指针id = event.pointerId
    const 起点: 点 = { x: event.clientX, y: event.clientY }
    let 已越过 = false
    let 已清理 = false
    let 清理: () => void

    function 取几何(): 工作台几何 | null {
      return 根.current ? 采集几何(根.current) : null
    }

    function 移动(e: PointerEvent): void {
      if (e.pointerId !== 指针id) return
      if (!已越过) {
        if (!过拖动阈值(起点, { x: e.clientX, y: e.clientY })) return
        已越过 = true
        document.body.classList.add('dock-dragging')
      }
      if (e.cancelable) e.preventDefault()
      const 几何 = 取几何()
      const 落点 = 几何 ? 判定落点({ x: e.clientX, y: e.clientY }, 几何, panels) : null
      set拖动({
        panels,
        x: e.clientX,
        y: e.clientY,
        落点,
        提示: 几何 && 落点 ? 计算落点提示(几何, 落点) : null,
      })
    }

    function 结束(e: PointerEvent): void {
      if (e.pointerId !== 指针id) return
      if (已越过) {
        const 几何 = 取几何()
        const 最终 = 几何 ? 判定落点({ x: e.clientX, y: e.clientY }, 几何, panels) : null
        抑制一次点击()
        if (最终 !== null) 派发({ type: 'move', panels: [...panels], target: 最终 })
      }
      清理()
    }

    function 取消(): void {
      if (已越过) 抑制一次点击()
      清理()
    }

    function 按键(e: KeyboardEvent): void {
      if (e.key !== 'Escape') return
      e.preventDefault()
      取消()
    }

    清理 = (): void => {
      if (已清理) return
      已清理 = true
      window.removeEventListener('pointermove', 移动)
      window.removeEventListener('pointerup', 结束)
      window.removeEventListener('pointercancel', 取消)
      window.removeEventListener('keydown', 按键)
      document.body.classList.remove('dock-dragging')
      if (清理参考.current === 清理) 清理参考.current = null
      set拖动(null)
    }

    清理参考.current?.()
    清理参考.current = 清理
    window.addEventListener('pointermove', 移动)
    window.addEventListener('pointerup', 结束)
    window.addEventListener('pointercancel', 取消)
    window.addEventListener('keydown', 按键)
  }

  function 开始左宽拖动(event: React.PointerEvent<HTMLElement>): void {
    if (event.button !== 0) return
    event.preventDefault()
    const 指针id = event.pointerId
    const 起点 = event.clientX
    const 起始 = 布局.left.width
    let 下一次 = 起始
    let 已清理 = false
    let 清理: () => void

    const 计算 = (x: number): number =>
      夹取(起始 + (x - 起点), 尺寸范围.left.min, 尺寸范围.left.max)

    function 移动(e: PointerEvent): void {
      if (e.pointerId !== 指针id) return
      if (e.cancelable) e.preventDefault()
      下一次 = 计算(e.clientX)
      set左宽预览(下一次)
    }

    function 结束(e: PointerEvent): void {
      if (e.pointerId !== 指针id) return
      清理()
      派发({ type: 'resize', region: 'left', size: 计算(e.clientX) })
    }

    function 取消(): void {
      清理()
    }

    function 按键(e: KeyboardEvent): void {
      if (e.key !== 'Escape') return
      e.preventDefault()
      清理()
    }

    清理 = (): void => {
      if (已清理) return
      已清理 = true
      window.removeEventListener('pointermove', 移动)
      window.removeEventListener('pointerup', 结束)
      window.removeEventListener('pointercancel', 取消)
      window.removeEventListener('keydown', 按键)
      document.body.classList.remove('dock-resizing')
      if (清理参考.current === 清理) 清理参考.current = null
      set左宽预览(null)
    }

    清理参考.current?.()
    document.body.classList.add('dock-resizing')
    清理参考.current = 清理
    window.addEventListener('pointermove', 移动)
    window.addEventListener('pointerup', 结束)
    window.addEventListener('pointercancel', 取消)
    window.addEventListener('keydown', 按键)
  }

  function 左宽键盘(event: React.KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const 方向 = event.key === 'ArrowRight' ? 1 : -1
    const 步 = event.shiftKey ? 40 : 10
    派发({
      type: 'resize',
      region: 'left',
      size: 夹取(布局.left.width + 方向 * 步, 尺寸范围.left.min, 尺寸范围.left.max),
    })
  }

  function 开始比例拖动(
    event: React.PointerEvent<HTMLElement>,
    region: 'right' | 'bottom',
    起点比例: number,
    容器: HTMLElement | null,
  ): void {
    if (event.button !== 0) return
    event.preventDefault()
    const 指针id = event.pointerId
    const 起点 = region === 'right' ? event.clientY : event.clientX
    const 尺寸 = Math.max(1, region === 'right' ? (容器?.clientHeight ?? 1) : (容器?.clientWidth ?? 1))
    let 下一次 = 起点比例
    let 已清理 = false
    let 清理: () => void

    const 计算 = (坐标: number): number =>
      夹取(起点比例 + (坐标 - 起点) / 尺寸, 比例范围.min, 比例范围.max)

    function 移动(e: PointerEvent): void {
      if (e.pointerId !== 指针id) return
      if (e.cancelable) e.preventDefault()
      下一次 = 计算(region === 'right' ? e.clientY : e.clientX)
      set比例预览({ region, ratio: 下一次 })
    }

    function 结束(e: PointerEvent): void {
      if (e.pointerId !== 指针id) return
      清理()
      派发({ type: 'resize', region, ratio: 计算(region === 'right' ? e.clientY : e.clientX) })
    }

    function 取消(): void {
      清理()
    }

    function 按键(e: KeyboardEvent): void {
      if (e.key !== 'Escape') return
      e.preventDefault()
      清理()
    }

    清理 = (): void => {
      if (已清理) return
      已清理 = true
      window.removeEventListener('pointermove', 移动)
      window.removeEventListener('pointerup', 结束)
      window.removeEventListener('pointercancel', 取消)
      window.removeEventListener('keydown', 按键)
      document.body.classList.remove('dock-resizing')
      if (清理参考.current === 清理) 清理参考.current = null
      set比例预览(null)
    }

    清理参考.current?.()
    document.body.classList.add('dock-resizing')
    清理参考.current = 清理
    window.addEventListener('pointermove', 移动)
    window.addEventListener('pointerup', 结束)
    window.addEventListener('pointercancel', 取消)
    window.addEventListener('keydown', 按键)
  }

  const 当前落点 = 拖动?.落点 ?? null
  const 是否目标区域 = (region: 区域id): boolean =>
    当前落点 !== null && 当前落点.region === region && 当前落点.groupId === undefined
  const 是否目标组 = (id: string): boolean => 当前落点 !== null && 当前落点.groupId === id

  const 渲染卡片列表 = (region: 'left' | 'rail'): React.ReactNode => {
    const ids = 布局[region].panels
    if (ids.length === 0) {
      return (
        <div className="dock-empty" data-empty="" data-dock-empty={region}>
          拖动工具到这里
        </div>
      )
    }
    return ids.map((id) => (
      <卡片视图
        key={id}
        id={id}
        偏好={布局.cards[id]}
        摘要数据={面板摘要数据?.[id]}
        内容={面板内容[id]}
        派发={派发}
        开始拖动={开始面板拖动}
        点击被抑制={点击被抑制}
      />
    ))
  }

  const 渲染组列表 = (
    region: 'right' | 'bottom',
    组s: readonly 标签组[],
    展开: boolean,
    比例: number,
  ): React.ReactElement => (
    <div className="dock-groups" data-dock-groups={region}>
      {组s.length === 0 ? (
        <div
          className="dock-empty"
          data-empty=""
          data-dock-empty={region}
          role={region === 'bottom' ? 'button' : undefined}
          tabIndex={region === 'bottom' ? 0 : undefined}
          onClick={() => {
            if (region === 'bottom' && !展开) 派发({ type: 'bottomExpanded', expanded: true })
          }}
          onKeyDown={(event) => {
            if (region !== 'bottom' || 展开) return
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            派发({ type: 'bottomExpanded', expanded: true })
          }}
        >
          从左侧拖入工具
        </div>
      ) : (
        组s.map((组, 索引) => (
          <Fragment key={组.id}>
            {索引 > 0 && 展开 ? (
              <div
                className="dock-group-separator"
                role="separator"
                aria-orientation={region === 'right' ? 'horizontal' : 'vertical'}
                aria-label="调整标签组比例"
                aria-valuemin={Math.round(比例范围.min * 100)}
                aria-valuemax={Math.round(比例范围.max * 100)}
                aria-valuenow={Math.round(比例 * 100)}
                tabIndex={0}
                onPointerDown={(event) => {
                  开始比例拖动(event, region, 比例, event.currentTarget.parentElement)
                }}
                onDoubleClick={() => {
                  派发({ type: 'resize', region, ratio: 比例范围.缺省 })
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.defaultPrevented) return
                  const 负 = region === 'right' ? 'ArrowUp' : 'ArrowLeft'
                  const 正 = region === 'right' ? 'ArrowDown' : 'ArrowRight'
                  if (event.key === 'Home' || event.key === 'Enter') {
                    event.preventDefault()
                    派发({ type: 'resize', region, ratio: 比例范围.缺省 })
                  } else if (event.key === 负 || event.key === 正) {
                    event.preventDefault()
                    const 步 = event.shiftKey ? 0.1 : 0.025
                    派发({
                      type: 'resize',
                      region,
                      ratio: 夹取(
                        比例 + (event.key === 正 ? 步 : -步),
                        比例范围.min,
                        比例范围.max,
                      ),
                    })
                  }
                }}
              />
            ) : null}
            <分组视图
              组={组}
              区域={region}
              展开={展开}
              比例={索引 === 0 ? 比例 : 1 - 比例}
              目标={是否目标组(组.id)}
              内容={面板内容}
              派发={派发}
              开始拖动={开始面板拖动}
              点击被抑制={点击被抑制}
            />
          </Fragment>
        ))
      )}
    </div>
  )

  const 左宽 = 左宽预览 ?? 布局.left.width
  const 右比例 = 比例预览?.region === 'right' ? 比例预览.ratio : 布局.right.ratio
  const 底比例 = 比例预览?.region === 'bottom' ? 比例预览.ratio : 布局.bottom.ratio
  const 紧凑中的面板 =
    紧凑聚焦 !== null && 布局.rail.panels.includes(紧凑聚焦) ? 紧凑聚焦 : null

  const 隐藏面板 = 面板ids.filter((id) => 布局.hidden[id] !== undefined)
  const 渲染添加工具 = (归属: string): React.ReactElement => (
    <div className="dock-tools" ref={工具菜单 === 归属 ? 工具菜单容器 : null}>
      <button
        type="button"
        className="dock-tools-button"
        aria-haspopup="menu"
        aria-expanded={工具菜单 === 归属}
        aria-label="添加或取回工具"
        title="添加或取回工具"
        onClick={(event) => {
          event.stopPropagation()
          set工具菜单(工具菜单 === 归属 ? null : 归属)
        }}
      >
        ＋
      </button>
      {工具菜单 === 归属 ? (
        <div className="dock-tools-menu" role="menu" aria-label="可用工具">
          {隐藏面板.length === 0 ? (
            <span className="dock-tools-empty">所有工具都在工作台上</span>
          ) : (
            隐藏面板.map((id) => (
              <button
                key={id}
                type="button"
                role="menuitem"
                className="dock-tools-item"
                onClick={(event) => {
                  event.stopPropagation()
                  set工具菜单(null)
                  派发({ type: 'open', panel: id })
                }}
              >
                {取标题(id)}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  )

  return (
    <div className="dock-workbench" ref={根} data-dock-workbench="">
      <div className="dock-conversation" data-dock-conversation="">
        {对话}
      </div>
      {布局.left.visible ? (
        <section
          className={`dock-region dock-region-left${是否目标区域('left') ? ' is-drop-target' : ''}`}
          data-region="left"
          aria-label="左侧工具"
          style={{ width: 左宽 }}
        >
          <div className="dock-region-toolbar">{渲染添加工具('left')}</div>
          <div className="dock-cards" data-cards="left" data-dock-cards="left">
            {渲染卡片列表('left')}
          </div>
          <div
            className="dock-left-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整左栏宽度"
            aria-valuemin={尺寸范围.left.min}
            aria-valuemax={尺寸范围.left.max}
            aria-valuenow={Math.round(左宽)}
            tabIndex={0}
            onPointerDown={开始左宽拖动}
            onDoubleClick={() => {
              派发({ type: 'resize', region: 'left', size: 尺寸范围.left.缺省 })
            }}
            onKeyDown={左宽键盘}
          />
        </section>
      ) : null}

      {布局.rail.mode !== 'hidden' ? (
        <section
          className={`dock-region dock-region-rail${布局.rail.mode === 'compact' ? ' is-compact' : ''}${
            是否目标区域('rail') ? ' is-drop-target' : ''
          }`}
          data-region="rail"
          aria-label="对话工具区"
          style={{ width: 布局.rail.mode === 'compact' ? 44 : 布局.rail.width }}
        >
          {布局.rail.mode === 'compact' ? (
            <>
              <div className="dock-rail-icons" data-cards="rail" data-dock-cards="rail">
                {布局.rail.panels.length === 0 ? (
                  <div className="dock-empty" data-empty="" data-dock-empty="rail">
                    空
                  </div>
                ) : (
                  布局.rail.panels.map((id) => {
                    const 标题 = 取标题(id)
                    return (
                      <div
                        key={id}
                        className={`dock-rail-icon${紧凑中的面板 === id ? ' is-active' : ''}`}
                        data-card={id}
                        data-dock-card={id}
                        role="button"
                        tabIndex={0}
                        aria-label={标题}
                        title={标题}
                        onPointerDown={(event) => 开始面板拖动(event, [id])}
                        onClick={() => {
                          if (点击被抑制()) return
                          set紧凑聚焦(紧凑中的面板 === id ? null : id)
                        }}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing || event.defaultPrevented) return
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            set紧凑聚焦(紧凑中的面板 === id ? null : id)
                          } else if (event.key === 'Delete') {
                            event.preventDefault()
                            派发({ type: 'hide', panels: [id] })
                          }
                        }}
                      >
                        <span aria-hidden="true">{标题.slice(0, 1)}</span>
                      </div>
                    )
                  })
                )}
              </div>
              {紧凑中的面板 !== null ? (
                <div className="dock-rail-overlay" role="dialog" aria-label={取标题(紧凑中的面板)}>
                  <div className="dock-rail-overlay-head">
                    <span className="dock-rail-overlay-title">{取标题(紧凑中的面板)}</span>
                    <button
                      type="button"
                      className="dock-rail-overlay-close"
                      aria-label="收起"
                      onClick={() => {
                        set紧凑聚焦(null)
                      }}
                    >
                      ×
                    </button>
                  </div>
                  <div className="dock-rail-overlay-body">
                    <div className="dock-panel">{面板内容[紧凑中的面板]}</div>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <div className="dock-cards" data-cards="rail" data-dock-cards="rail">
              {渲染卡片列表('rail')}
            </div>
          )}
        </section>
      ) : null}

      {布局.right.visible ? (
        <section
          className={`dock-region dock-region-right${是否目标区域('right') ? ' is-drop-target' : ''}`}
          data-region="right"
          aria-label="右侧栏"
          style={{ width: 布局.right.size }}
        >
          {渲染组列表('right', 布局.right.groups, true, 右比例)}
        </section>
      ) : null}

      {布局.bottom.visible ? (
        <section
          className={`dock-region dock-region-bottom${布局.bottom.expanded ? '' : ' is-collapsed'}${
            是否目标区域('bottom') ? ' is-drop-target' : ''
          }`}
          data-region="bottom"
          aria-label="底栏"
          style={{
            height: 布局.bottom.expanded
              ? 布局.bottom.size
              : 布局.bottom.groups.length === 0
                ? 120
                : 36,
          }}
        >
          {渲染组列表('bottom', 布局.bottom.groups, 布局.bottom.expanded, 底比例)}
        </section>
      ) : null}

      {布局.rail.mode === 'hidden' ? (
        <button
          type="button"
          className="dock-region-entry dock-entry-rail"
          data-entry="rail"
          data-dock-entry="rail"
          aria-label="显示对话工具区"
          title="显示对话工具区"
          onClick={() => {
            派发({ type: 'railMode', mode: 布局.rail.lastMode })
          }}
        >
          <span aria-hidden="true">工具区</span>
        </button>
      ) : null}

      {!布局.right.visible ? (
        <button
          type="button"
          className={`dock-region-entry dock-entry-right${当前落点?.region === 'right' ? ' is-drop-target' : ''}`}
          data-entry="right"
          data-dock-entry="right"
          aria-label="显示右侧工具"
          title="显示右侧工具"
          onClick={() => {
            派发({ type: 'region', region: 'right', visible: true })
          }}
        >
          <span aria-hidden="true">右侧工具</span>
        </button>
      ) : null}

      {!布局.bottom.visible ? (
        <button
          type="button"
          className={`dock-region-entry dock-entry-bottom${当前落点?.region === 'bottom' ? ' is-drop-target' : ''}`}
          data-entry="bottom"
          data-dock-entry="bottom"
          aria-label="显示底栏"
          title="显示底栏"
          onClick={() => {
            派发({ type: 'region', region: 'bottom', visible: true })
          }}
        >
          <span aria-hidden="true">底部工具</span>
        </button>
      ) : null}

      {拖动?.提示 ? (
        <div
          className={`dock-drop-hint is-${拖动.提示.类别}`}
          style={{
            left: 拖动.提示.left,
            top: 拖动.提示.top,
            width: 拖动.提示.width,
            height: 拖动.提示.height,
          }}
          aria-hidden="true"
        />
      ) : null}

      {拖动 !== null && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="dock-drag-float"
              style={{ left: 拖动.x + 14, top: 拖动.y + 14 }}
              aria-hidden="true"
            >
              {拖动.panels.map(取标题).join('、')}
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
