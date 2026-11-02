/**
 * 插件设置行（`spec/plugin-ui.md`）的**纯逻辑 + 编排**：页面只画插件给的数据，行为在插件侧。
 *
 * 三条口径逐字对旧页面（`page.js:176-229`）：
 *   1. `toggle` → 两枚 seg（开/关）；`select` → 每个 option 一枚 seg；`text` → 输入框 + 保存；
 *      认不出的 kind **如实说**（「这个控件本页不认：x」），不猜。
 *   2. 改值**先落服务端、成功失败都重拉 `/plugin-ui`**（不做乐观更新——失败时乐观值会和真相不符）。
 *   3. 失败如实提示（`插件设置没生效：<服务端原话>`），不静默。
 *
 * 这些函数不碰 React、不碰 DOM：判据直接 import，失败路径用假 `SettingsApi` 注入。
 */
import type { PluginUiRow } from '../lib/types.ts'

import { asRecord, errorMessage, type SettingsApi } from './api.ts'

/** 一行要画的控件形态（页面据此渲染；`segments` 的值是**按钮键**，POST 前过 `rowValueForSeg`）。 */
export type PluginRowControl =
  | { kind: 'seg'; segments: { value: string; label: string; pressed: boolean }[]; disabled: boolean }
  | { kind: 'text'; value: string; disabled: boolean }
  | { kind: 'unknown'; text: string }

/**
 * 一个插件行 → 控件形态。`savingId` 是**正在 POST 的那一行**：只禁用它自己，
 * 别的行照常可点（旧页面没有这个态，但「POST 没回来又点一次」会叠两次写——这里如实禁掉）。
 */
export function pluginRowControl(row: PluginUiRow, savingId: string | null): PluginRowControl {
  const disabled = savingId === row.id
  // 运行时 kind 可能不在这三个里（插件版本比页面新）：用字符串比较，落到下面的如实说不认。
  const kind = row.kind as string
  if (kind === 'toggle') {
    return {
      kind: 'seg',
      disabled,
      segments: [
        { value: 'true', label: '开', pressed: row.value === true },
        { value: 'false', label: '关', pressed: row.value !== true },
      ],
    }
  }
  if (kind === 'select') {
    const options = Array.isArray(row.options) ? row.options : []
    if (options.length === 0) return { kind: 'unknown', text: '这个控件本页不认：select（没有 options）' }
    return {
      kind: 'seg',
      disabled,
      segments: options.map((option) => ({
        value: option.value,
        label: option.label,
        pressed: row.value === option.value,
      })),
    }
  }
  if (kind === 'text') {
    return { kind: 'text', value: typeof row.value === 'string' ? row.value : String(row.value ?? ''), disabled }
  }
  return { kind: 'unknown', text: `这个控件本页不认：${kind}` }
}

/** 按钮键 → POST 的**真值**：toggle 要 boolean（服务端只收 boolean），其余原样字符串。 */
export function rowValueForSeg(row: PluginUiRow, raw: string): unknown {
  if (row.kind === 'toggle') return raw === 'true'
  return raw
}

/** `GET /plugin-ui` 回执 → 行数组；形状不认返回 null（调用方如实报「回执不认」，不当空态）。 */
export function parsePluginRows(raw: unknown): PluginUiRow[] | null {
  const record = asRecord(raw)
  if (record === null || !Array.isArray(record.rows)) return null
  const rows: PluginUiRow[] = []
  for (const item of record.rows) {
    const row = asRecord(item)
    if (row === null || typeof row.id !== 'string' || row.id === '') continue
    if (typeof row.label !== 'string') continue
    if (typeof row.kind !== 'string') continue
    const 行: PluginUiRow = { id: row.id, label: row.label, kind: row.kind as PluginUiRow['kind'] }
    if (row.value !== undefined) 行.value = row.value
    if (Array.isArray(row.options)) {
      行.options = row.options.flatMap((option) => {
        const o = asRecord(option)
        return o !== null && typeof o.value === 'string' && typeof o.label === 'string'
          ? [{ value: o.value, label: o.label }]
          : []
      })
    }
    if (typeof row.note === 'string') 行.note = row.note
    rows.push(行)
  }
  return rows
}

export interface PluginRowsResult {
  rows: PluginUiRow[]
  error: string | null
}

/** 拉一次真值。失败 = 空列表 + 人话（不吞；页面把这句话画在插件页里）。 */
export async function loadPluginRowsFrom(api: SettingsApi): Promise<PluginRowsResult> {
  try {
    const rows = parsePluginRows(await api.loadPluginRows())
    if (rows === null) return { rows: [], error: '回执里没有 rows 数组（形状不认）' }
    return { rows, error: null }
  } catch (error) {
    return { rows: [], error: `读不到插件设置行：${errorMessage(error)}` }
  }
}

/**
 * 改一行：**先 POST，再无条件重拉**（旧 `setPluginValue` 的同一条纪律）。
 * 失败时仍重拉——界面上要显示服务端的真值，而不是用户点出来的那个值。
 */
export async function applyPluginValue(
  api: SettingsApi,
  id: string,
  value: unknown,
): Promise<PluginRowsResult> {
  let 写失败: string | null = null
  try {
    await api.setPluginValue(id, value)
  } catch (error) {
    写失败 = `插件设置没生效：${errorMessage(error)}`
  }
  const loaded = await loadPluginRowsFrom(api)
  if (写失败 !== null && loaded.error !== null) {
    return { rows: loaded.rows, error: `${写失败}；重拉也没成功：${loaded.error}` }
  }
  return { rows: loaded.rows, error: 写失败 ?? loaded.error }
}
