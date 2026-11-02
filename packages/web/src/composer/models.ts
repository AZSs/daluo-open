/**
 * 模型座（旧 `page.js:3572-3700` 的 `paintModelSeat` / `renderModelMenu`）的纯逻辑：
 * 芯片文案、分组菜单的行表、点一行要交给 `store.switchModel` 的三个参数。
 *
 * 为什么拆开：菜单是**两级自绘**（根 pane → 模型 pane），且两个提供方的目录加起来两百来条
 * （旧页注释实测 210）——分组标题、逐条失败告警、`✓` 当前项、窗口徽章、过滤框都得从数据算，
 * 这些都可以在无 DOM 的情况下钉住。落点（fixed 坐标）也在这里换算：页面根有 `zoom:var(--ui-scale)`，
 * `getBoundingClientRect()` 是缩放后的视觉坐标，写回 style 前必须除回布局空间（旧页 `toLayoutRect`）。
 */
import { menuOffsetUp } from '../core/menu-pos.ts'

import type { ModelGroup } from '../lib/types.ts'

/** 窗口数字 → 徽章（1M / 128K / 8000）。只做展示，真值原样在目录里（旧页 `windowBadge`）。 */
export function windowBadge(tokens: string | number): string {
  const n = Number(tokens)
  if (!isFinite(n) || n <= 0) return ''
  if (n >= 1_000_000 && n % 100_000 === 0) return `${n / 1_000_000}M`
  if (n >= 1_000 && n % 1_000 === 0) return `${n / 1_000}K`
  return String(n)
}

/**
 * 芯片文案 = 模型名 +（窗口徽章）++（它属于哪家）。
 *
 * 「在哪一家」不能靠逐个赋值：同名模型可能同时出现在多条提供方下（旧页实测 MiniMax-M3 / glm-5.3），
 * 所以**先在活动组里找**，找不到才把第一家非活动组的名字写出来（旧页 `paintModelSeat` 的同一条规则）。
 */
export function modelSeatLabel(groups: readonly ModelGroup[], current: string | null): string {
  const name = current ?? ''
  let badge = ''
  let inActive = false
  let otherProvider = ''
  for (const group of groups) {
    for (const model of group.models) {
      if (model.name !== name) continue
      badge = model.contextWindowTokens ? windowBadge(model.contextWindowTokens) : ''
      if (group.active) inActive = true
      else if (otherProvider === '') otherProvider = group.name
    }
  }
  const provider = inActive ? '' : otherProvider
  return `${name === '' ? '模型' : name}${badge === '' ? '' : `（${badge}）`}${provider === '' ? '' : ` · ${provider}`}`
}

/** 菜单 pane：根 pane（模型 / 管理模型）与模型 pane（搜索 + 分组列表）。 */
export type ModelMenuPane = 'root' | 'models'

/** 模型 pane 的一行。`warn` 是逐条提供方的目录失败（原话摆出来，不吞）。 */
export type ModelMenuRow =
  | { kind: 'warn'; provider: string; text: string }
  | { kind: 'head'; provider: string; text: string; active: boolean }
  | {
      kind: 'model'
      providerId: string
      providerName: string
      model: string
      label: string
      badge: string
      checked: boolean
    }

/**
 * 模型 pane 的行表：按提供方分组（活动组在前——目录本身的活动标记决定顺序，这里不重排），
 * 过滤按模型名（不区分大小写、子串）；过滤时**空组整组收起**（旧页同款）。
 */
export function modelMenuRows(
  groups: readonly ModelGroup[],
  query: string,
  current: string | null,
): ModelMenuRow[] {
  const q = query.trim().toLowerCase()
  const rows: ModelMenuRow[] = []
  for (const group of groups) {
    if (group.failure !== undefined && group.failure !== '') {
      rows.push({ kind: 'warn', provider: group.name, text: `${group.name} 目录取不到：${group.failure}` })
    }
    const hits = group.models.filter((model) => q === '' || model.name.toLowerCase().includes(q))
    if (hits.length === 0 && q !== '') continue
    rows.push({ kind: 'head', provider: group.name, text: group.active ? `${group.name}（当前）` : group.name, active: group.active })
    for (const model of hits) {
      rows.push({
        kind: 'model',
        providerId: group.id,
        providerName: group.name,
        model: model.name,
        label: model.name,
        badge: model.contextWindowTokens ? windowBadge(model.contextWindowTokens) : '',
        checked: group.active && model.name === (current ?? ''),
      })
    }
  }
  return rows
}

/** 有没有可选的模型行（没有就画空态，而不是一张只有分组标题的空列表）。 */
export function hasModelRow(rows: readonly ModelMenuRow[]): boolean {
  return rows.some((row) => row.kind === 'model')
}

/** 点一行模型 → `store.switchModel(provider, providerName, model)` 的三个参数（非模型行返回 null）。 */
export function pickModelRow(
  row: ModelMenuRow,
): { provider: string; providerName: string; model: string } | null {
  if (row.kind !== 'model') return null
  return { provider: row.providerId, providerName: row.providerName, model: row.model }
}

/** 根 pane 那一行展示的当前值（= 芯片文案；旧页读 `#model-label.textContent`，这里直接算）。 */
export function modelMenuRootValue(groups: readonly ModelGroup[], current: string | null): string {
  return modelSeatLabel(groups, current)
}

export interface LayoutRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface MenuStyle {
  left: number
  bottom: number
  width: number
}

/** 视觉坐标 → 布局空间（页面根 `zoom`；旧页 `page.js:83-85` 的 `toLayoutRect` 同一个换算）。 */
export function toLayoutRect(rect: LayoutRect, scale: number): LayoutRect {
  const safe = isFinite(scale) && scale > 0 ? scale : 1
  return {
    left: rect.left / safe,
    top: rect.top / safe,
    right: rect.right / safe,
    bottom: rect.bottom / safe,
  }
}

/**
 * 模型菜单的落点：`position:fixed`、**向上开**（composer 在底部，往下开会盖住输入框）。
 * 视口高同样要除回布局空间；宽度取旧页的 320px（`.modelmenu` 的固定宽度）。
 */
export function modelMenuStyle(rect: LayoutRect, viewportHeight: number, scale: number): MenuStyle {
  const layout = toLayoutRect(rect, scale)
  const height = viewportHeight / (isFinite(scale) && scale > 0 ? scale : 1)
  const offset = menuOffsetUp(layout, height, 320) as { left: number; bottom: number; width?: number }
  return { left: offset.left, bottom: offset.bottom, width: offset.width ?? 320 }
}
