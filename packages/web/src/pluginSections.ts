/**
 * 设置面板的**插件分区**（2026-11-20 用户口径：不是某个插件要独立分区，而是**插件都该有独立分区**）。
 *
 * 数据来源两条既有接缝，不新增宿主 API：
 * - `GET /plugin-ui` 的设置行：行 id 是 `<插件 id>:<行 id>`（`spec/plugin-ui.md`）；
 * - `GET /plugins` 的插件清单：插件展示名（`card.title`）。
 *
 * 规则：
 * 1. 行按 **id 前缀**归组，一个插件一组；
 * 2. 分区标题优先用行上的 `pluginTitle`（插件自己给的展示名，如「POPO 机器人通道」），
 *    其次插件清单的 title，最后才是 id；
 * 3. **已被自定义分区页认领**的插件（客户端插件注册 `settings.section` 时带 `forPlugin`）不再生成
 *    通用分区——同一个插件只该有一个设置分区（自定义页更完整，别让同一插件出现两页）。
 */
import type { PluginUiRowData } from './pluginUiApi.ts'

export interface 插件设置分区 {
  /** 宿主插件 id（行 id 的前缀）。 */
  readonly id: string
  readonly title: string
  readonly rows: readonly PluginUiRowData[]
}

/** 行 id 的插件前缀（`popo-channel:enabled` → `popo-channel`；没有冒号 → 空串，不归组）。 */
export function 行所属插件(rowId: string): string {
  const 冒号 = rowId.indexOf(':')
  return 冒号 <= 0 ? '' : rowId.slice(0, 冒号)
}

/**
 * 从设置行生成通用插件分区。
 * `插件标题` = 插件清单 id→title；`已认领` = 已有自定义分区页的插件 id 集合。
 */
export function 插件设置分区s(
  rows: readonly PluginUiRowData[],
  插件标题: ReadonlyMap<string, string>,
  已认领: ReadonlySet<string>,
): 插件设置分区[] {
  const 分组 = new Map<string, PluginUiRowData[]>()
  for (const row of rows) {
    const id = 行所属插件(row.id)
    if (id === '') continue
    const 现有 = 分组.get(id)
    if (现有 === undefined) 分组.set(id, [row])
    else 现有.push(row)
  }
  const 出: 插件设置分区[] = []
  for (const [id, list] of 分组) {
    if (已认领.has(id)) continue
    const 行标题 = list.find((row) => typeof row.pluginTitle === 'string' && row.pluginTitle !== '')?.pluginTitle
    const title = 行标题 ?? 插件标题.get(id) ?? id
    出.push({ id, title, rows: list })
  }
  // 中文标题按拼音排序；同标题再按 id 定序（稳定的两次排序）
  return 出.sort((a, b) => a.title.localeCompare(b.title, 'zh') || a.id.localeCompare(b.id))
}
