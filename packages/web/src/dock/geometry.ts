/**
 * 右栏几何：把旧 `page.js` 里散在 `applyDockLayout` / `setupDockResize` 的坐标换算收成**纯函数**。
 *
 * 两套坐标（`page.js` 决策 62 的实测，这里是同一件事的另一面）：
 * - **布局空间**：`--dock-w`、`style` 长度、`offsetWidth`、`window.innerWidth / --ui-scale`；
 * - **缩放后坐标**：`getBoundingClientRect()` / `clientX`（`zoom:1.5` 下 fixed 的 `left:100px`
 *   读到 x=150）⇒ 喂回布局计算前必须 `÷ scale`。
 *
 * 右栏在窗口右边 ⇒ 想要的宽度 = 布局视口宽 − 指针的布局横坐标；再交给 `core/dockw.ts` 的
 * `dockPresentation` 夹取（下限 240、上限 min(窗口 60%, 可用 − 对话列底线 320)）。
 */
import {
  DOCK_DEFAULT_WIDTH,
  DOCK_MIN_WIDTH,
  clampDockWidth as clampDockWidthRaw,
  dockPresentation as dockPresentationRaw,
} from '../core/dockw.ts'

type Presentation = { mode: 'docked' | 'fullscreen'; width: number }

// 抽出的纯函数模块保持 @ts-nocheck（参数无类型）；调用侧补上真实签名，免得 any 一路渗到 UI。
const dockPresentation = dockPresentationRaw as (winW: number, railW: number, wantedPx: number) => Presentation
const clampDockWidth = clampDockWidthRaw as (px: number, winW: number, railW: number) => number

/** 左栏收起 56 / 展开 280；量不到（SSR、还没挂上）时用 CSS 的 fallback 280。 */
export const FALLBACK_RAIL_WIDTH = 280
/** 没存过宽度时 `dockPresentation` 落到的缺省值（22rem，与 CSS `var(--dock-w,22rem)` 同值）。 */
export const DOCK_FALLBACK_WIDTH = DOCK_DEFAULT_WIDTH
/** 全屏档写进 `--dock-w` 的 CSS 表达式（旧页同款：`--ui-vw` 已除掉缩放）。 */
export const DOCK_FULL_WIDTH_CSS = 'calc(var(--ui-vw) - var(--rail-w, 280px))'
/** 键盘调宽一档（旧页 `ArrowLeft/Right` 的步长）。 */
export const DOCK_WIDTH_STEP = 32

/** 缩放是非正数/坏值时按 1 算（除以它不能出 NaN/Infinity）。 */
export function effectiveScale(scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/** `window.innerWidth` → 布局视口宽（旧 `layoutViewport().w`）。 */
export function layoutWidthOf(innerWidth: number, scale: number): number {
  return innerWidth / effectiveScale(scale)
}

/** 缩放后的坐标 → 布局空间（旧 `toLayoutPx`）。 */
export function layoutPxOf(px: number, scale: number): number {
  return px / effectiveScale(scale)
}

/** 量到的左栏宽：非正/坏值 ⇒ 280（与 `railWidthNow` 的 fallback 同值）。 */
export function railWidthOf(asideWidth: number | null | undefined): number {
  return typeof asideWidth === 'number' && Number.isFinite(asideWidth) && asideWidth > 0
    ? Math.round(asideWidth)
    : FALLBACK_RAIL_WIDTH
}

/** `dockPresentation` 的结果 + 用户手动「占满」的请求（自动占满不写 localStorage）。 */
export interface DockLayout {
  mode: 'docked' | 'fullscreen'
  width: number
  full: boolean
}

export function dockLayoutOf(winW: number, railW: number, wantedPx: number, fullRequested: boolean): DockLayout {
  const presentation = dockPresentation(winW, railW, wantedPx)
  return {
    mode: presentation.mode,
    width: presentation.width,
    full: fullRequested || presentation.mode === 'fullscreen',
  }
}

/** `--dock-w` 的值：并排给 px，占满给 CSS 表达式。 */
export function dockCssWidthOf(layout: DockLayout): string {
  return layout.full ? DOCK_FULL_WIDTH_CSS : `${layout.width}px`
}

/**
 * 拖动 → 想要的宽度（布局空间 px）。`winW` 传**布局视口宽**（`layoutWidthOf` 的结果），
 * `clientX` 是缩放后坐标，先在函数内除回布局空间。
 */
export function draggedDockWidth(clientX: number, winW: number, scale: number, railW: number): number {
  return clampDockWidth(winW - layoutPxOf(clientX, scale), winW, railW)
}

/** 键盘调宽：当前宽度 + 步长，再夹一次（与拖动同一条夹取规则）。 */
export function steppedDockWidth(currentPx: number, delta: number, winW: number, railW: number): number {
  return clampDockWidth(currentPx + delta, winW, railW)
}

export { DOCK_MIN_WIDTH }
