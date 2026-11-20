/**
 * 插件设置行（`/plugin-ui`）的 Web 客户端（`spec/plugin-ui.md`）。
 *
 * 单独一个文件、不从 `api.ts` re-export：`api.ts` 已贴着源码预算红线（`scripts/source-budget.json`），
 * 设置行是独立的新面（插件注册表 → 页面行），拆开比把巨石再抬高好。
 */
import { JSON_POST, 请求 } from './apiHttp.ts'

export type PluginUiKindData = 'toggle' | 'select' | 'text' | 'secret'

export interface PluginUiOptionData {
  readonly value: string
  readonly label: string
}

/**
 * 一行插件设置（**宿主渲染**；插件只交数据与 get/set）。
 * `secret` 行**不回显明文**：`value` 恒空串，只有 `configured` 说「有没有值」。
 */
export interface PluginUiRowData {
  readonly id: string
  readonly label: string
  /** 所属插件的展示名（设置面板按插件分区时用作分区标题）。 */
  readonly pluginTitle?: string
  readonly kind: PluginUiKindData
  readonly options?: readonly PluginUiOptionData[]
  readonly value: unknown
  readonly configured?: boolean
  readonly note?: string
}

/** 当前装配里插件注册的设置行（与 agent 吃到的是同一份装配，`ui-routes.ts` 决策 1）。 */
export function fetchPluginUi(): Promise<{ readonly rows: readonly PluginUiRowData[] }> {
  return 请求('/plugin-ui')
}

/** 改一行：服务端为准（不做乐观更新）；`secret` 行的回执不含明文，页面应重拉 `fetchPluginUi`。 */
export function savePluginUi(id: string, value: boolean | string): Promise<{
  readonly id: string
  readonly value: unknown
}> {
  return 请求('/plugin-ui', JSON_POST({ id, value }))
}
