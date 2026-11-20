/**
 * 插件设置行的纯助手（`spec/plugin-ui.md`）：**页面只画、判定尽量放这里**。
 *
 * 为什么单独一个文件：web 的测试面是「不渲染 React 的纯模块」（`packages/web/test/*.test.ts` 的既有做法），
 * 把 kind → 控件、草稿校验、状态文案放在组件里就只能靠肉眼；放这里可以逐条钉住，
 * 也让 `PluginSettings.tsx` 只留渲染与网络两件事。
 *
 * 上限与服务端同一来源的口径：`packages/core/src/plugin/ui.ts` 的 `PLUGIN_UI_TEXT_MAX` /
 * `PLUGIN_UI_SECRET_MAX`（页面只是**提前**说清楚，服务端仍是权威——同 spec 决策「服务端为准」）。
 */
import type { PluginUiRowData } from './pluginUiApi.ts'

export const 插件文本上限 = 200
export const 插件密钥上限 = 4096

/** 渲染控件种类（`unsupported` = 服务端出了本版本不认识的 kind；页面只读展示，不猜怎么画）。 */
export type 行控件 = 'switch' | 'seg' | 'text' | 'secret' | 'unsupported'

export function 行控件(kind: string): 行控件 {
  switch (kind) {
    case 'toggle':
      return 'switch'
    case 'select':
      return 'seg'
    case 'text':
      return 'text'
    case 'secret':
      return 'secret'
    default:
      return 'unsupported'
  }
}

/** 初始草稿：`text` 用现值的字符串形态；`secret` **恒空**（宿主不回显明文，草稿只能由用户新输入）。 */
export function 初始草稿(row: PluginUiRowData): string {
  if (row.kind !== 'text') return ''
  if (typeof row.value === 'string') return row.value
  if (row.value === undefined || row.value === null) return ''
  return String(row.value)
}

/** 提交前校验（服务端仍是权威；这里只是提前说清楚，少一次往返）。 */
export function 校验草稿(row: PluginUiRowData, 草稿: string): string | undefined {
  if (row.kind === 'text') {
    if (草稿.length > 插件文本上限) return `最多 ${String(插件文本上限)} 字符（当前 ${String(草稿.length)}）`
    return undefined
  }
  if (row.kind === 'secret') {
    if (草稿.length > 插件密钥上限) return `最多 ${String(插件密钥上限)} 字符（当前 ${String(草稿.length)}）`
    return undefined
  }
  return `${row.kind} 行不走草稿`
}

/** 密钥行状态文案（明文永远不到页面）。 */
export function 密钥状态(configured: boolean | undefined): '已设置' | '未设置' {
  return configured === true ? '已设置' : '未设置'
}

/** 行当前值的一句话展示（`secret` 只展示状态，不展示值）。 */
export function 行值文案(row: PluginUiRowData): string {
  if (row.kind === 'toggle') return row.value === true ? '开' : '关'
  if (row.kind === 'select') {
    const 命中 = (row.options ?? []).find((option) => option.value === row.value)
    if (命中 !== undefined) return 命中.label
    return row.value === undefined || row.value === null ? '' : String(row.value)
  }
  if (row.kind === 'secret') return 密钥状态(row.configured)
  if (typeof row.value === 'string') return row.value
  return row.value === undefined || row.value === null ? '' : String(row.value)
}
