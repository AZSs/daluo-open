/**
 * 设置面板「通用设置」页的**纯映射**（`spec/settings.md` 决策 5；旧页面 `page.js:4373-4386`）。
 *
 * 面板里每个分段控件/步进器的**界面值**与 `Prefs` 字段之间只在这一份文件里换：按钮 `data-v`
 * 是字符串，`Prefs` 是强类型（`scale: 'auto' | number`、`goalMode: boolean`）。散在组件里写
 * `Number(v)` / `v === 'on'` 早晚会漂——服务端对同类值还有一套归一化（`normalizeTheme` /
 * `normalizeUiScale` / `normalizeGoalMode`），这里的映射必须与它同口径。
 *
 * 全部纯函数：不碰 DOM、不读全局，判据直接 import 单测。
 */
import type { Prefs } from '../lib/types.ts'

export type SegPrefKey = 'theme' | 'scale' | 'sendWhileBusy' | 'processDisplay' | 'goalMode'

export interface SegOption {
  value: string
  label: string
}

/** 字号区间与缺省（与 core 的 `clampFontSize` / 旧 `stepFont` 同口径：12–18 的整数）。 */
export const FONT_SIZE_MIN = 12
export const FONT_SIZE_MAX = 18
export const FONT_SIZE_DEFAULT = 14

/**
 * 字号步进（旧 `stepFont` 逐字口径）：非数字回落 14、先四舍五入再加减、最后夹在 12–18。
 * 越界不报错——「按到边界外」不该把面板搞崩，只是不动。
 */
export function stepFontSize(current: unknown, delta: number): number {
  const 读 = Number(current)
  const n = Number.isFinite(读) ? Math.round(读) : FONT_SIZE_DEFAULT
  const next = n + Math.round(delta)
  if (next < FONT_SIZE_MIN) return FONT_SIZE_MIN
  if (next > FONT_SIZE_MAX) return FONT_SIZE_MAX
  return next
}

export const THEME_OPTIONS: readonly SegOption[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '亮' },
  { value: 'dark', label: '暗' },
]

/** 缩放档位（旧 html.ts:191 的字面量与顺序）：自动 + 四档手动。自动档由 core 按窗口解算。 */
export const SCALE_OPTIONS: readonly SegOption[] = [
  { value: 'auto', label: '自动' },
  { value: '1', label: '100%' },
  { value: '1.25', label: '125%' },
  { value: '1.5', label: '150%' },
  { value: '2', label: '200%' },
]

export const SEND_WHILE_BUSY_OPTIONS: readonly SegOption[] = [
  { value: 'queued', label: '排队' },
  { value: 'steering', label: '插话' },
]

export const PROCESS_DISPLAY_OPTIONS: readonly SegOption[] = [
  { value: 'fold', label: '折成一行' },
  { value: 'expand', label: '全摊开' },
]

export const GOAL_MODE_OPTIONS: readonly SegOption[] = [
  { value: 'off', label: '关' },
  { value: 'on', label: '开' },
]

/**
 * 缩放偏好的**界面键**：`1` → `'1'`、`1.25` → `'1.25'`、`'auto'` → `'auto'`。
 *
 * 服务端只认 `'auto' | 1 | 1.25 | 1.5 | 2`（`normalizeUiScale`）；手改坏的值到不了这里
 * （`/settings` 读回来就已经归一化），但 `Prefs` 是手写投影 ⇒ 这里仍做一次宽容回落：
 * 认不出的数字按 `'auto'`——与服务端的「宁可保守」同向。
 */
export function scaleKey(scale: Prefs['scale']): string {
  if (scale === 'auto') return 'auto'
  const n = Number(scale)
  if (!Number.isFinite(n)) return 'auto'
  if (n === 1 || n === 1.25 || n === 1.5 || n === 2) return String(n)
  return 'auto'
}

/** 按钮 `data-v` → `Prefs.scale`。与 `scaleKey` 同一份档位表；不认识的回落到 `'auto'`。 */
export function scaleFromSeg(raw: string): Prefs['scale'] {
  if (raw === 'auto') return 'auto'
  const n = Number(raw)
  if (n === 1 || n === 1.25 || n === 1.5 || n === 2) return n
  return 'auto'
}

/** 按钮 `data-v` → 主题枚举；不认识的回落到服务端同一个安全缺省 `'system'`。 */
export function themeFromSeg(raw: string): Prefs['theme'] {
  return raw === 'light' || raw === 'dark' ? raw : 'system'
}

/** 按钮 `data-v` → 发送行为；不认识的回落到 `'queued'`（不打断）。 */
export function sendWhileBusyFromSeg(raw: string): Prefs['sendWhileBusy'] {
  return raw === 'steering' ? 'steering' : 'queued'
}

/** 按钮 `data-v` → 过程显示；不认识的回落到 `'fold'`。 */
export function processDisplayFromSeg(raw: string): Prefs['processDisplay'] {
  return raw === 'expand' ? 'expand' : 'fold'
}

/** 按钮 `data-v` → goalMode。**只认字面 `'on'`**（与服务端 `normalizeGoalMode` 同口径）。 */
export function goalModeFromSeg(raw: string): boolean {
  return raw === 'on'
}

/** 分段控件当前按下的键（`aria-pressed` 的判据）。 */
export function segValueOf(key: SegPrefKey, prefs: Prefs): string {
  switch (key) {
    case 'theme':
      return prefs.theme
    case 'scale':
      return scaleKey(prefs.scale)
    case 'sendWhileBusy':
      return prefs.sendWhileBusy
    case 'processDisplay':
      return prefs.processDisplay
    case 'goalMode':
      return prefs.goalMode ? 'on' : 'off'
  }
}

/**
 * 分段控件的一次点击 → `POST /settings` 的补丁。
 * 值一律走上面的强类型映射（不把按钮字符串原样发给服务端：`scale` 的 `'1.5'` 在服务端
 * 会被 `normalizeUiScale` 当数字归一化，但发字符串等于赌它的宽容度）。
 */
export function segPatch(key: SegPrefKey, raw: string): Partial<Prefs> {
  switch (key) {
    case 'theme':
      return { theme: themeFromSeg(raw) }
    case 'scale':
      return { scale: scaleFromSeg(raw) }
    case 'sendWhileBusy':
      return { sendWhileBusy: sendWhileBusyFromSeg(raw) }
    case 'processDisplay':
      return { processDisplay: processDisplayFromSeg(raw) }
    case 'goalMode':
      return { goalMode: goalModeFromSeg(raw) }
  }
}

/** 权限档标签（旧 `page.js:4681` 的 `PROFILE_LABEL`）：面板不露内部标识 `danger-full`。 */
export function profileLabel(profile: string | null): string {
  if (profile === null || profile === '') return '（未设：按缺省）'
  if (profile === 'read-only') return '只读'
  if (profile === 'workspace') return '工作区'
  if (profile === 'danger-full') return '完全权限'
  return profile
}
