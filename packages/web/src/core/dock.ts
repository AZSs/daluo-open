// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `dock-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
export var GUIDE_KIND = 'guide'
export function dockIndexOfId(tabs, id) {
  for (var i = 0; i < tabs.length; i += 1) if (tabs[i].id === id) return i
  return -1
}
/** 同一枚标签的下标：地址为空 = 页类型，只比类型（规则①）。 */
export function dockIndexOf(tabs, kind, address) {
  for (var i = 0; i < tabs.length; i += 1) {
    if (tabs[i].kind !== kind) continue
    if (address === '' || tabs[i].address === address) return i
  }
  return -1
}
/** 开一枚 → 新表（同一枚返回原表：调用方只需聚焦它）。 */
export function dockOpen(tabs, tab) {
  if (dockIndexOf(tabs, tab.kind, tab.address) >= 0) return tabs
  return tabs.concat([tab])
}
/** 插到第 index 位（越界夹进表内）。 */
export function dockInsertAt(tabs, index, tab) {
  var at = Math.max(0, Math.min(index, tabs.length))
  return tabs.slice(0, at).concat([tab], tabs.slice(at))
}
/** 占某枚的位置开（引导页那道门：dsh 的 replaceTab『opens in this tab's place … and closes this tab
    in the same step』）——**新页进来、被占的那枚同时走**，不是两枚并存。
    被占的那枚不在表里就当普通插入（append）。 */
export function dockReplace(tabs, id, tab) {
  var at = dockIndexOfId(tabs, id)
  if (at < 0) return dockOpen(tabs, tab)
  return tabs.slice(0, at).concat([tab], tabs.slice(at + 1))
}
export function dockCanClose(tabs, id) {
  var at = dockIndexOfId(tabs, id)
  if (at < 0) return false
  return !(tabs[at].kind === GUIDE_KIND && tabs.length === 1)
}
/** 关一枚 → { tabs, cur, collapse }：关掉的是当前标签则焦点落到**右邻**（没有就左邻）；表空了就收起这栏。 */
export function dockClose(tabs, id, cur) {
  var at = dockIndexOfId(tabs, id)
  if (at < 0) return { tabs: tabs, cur: cur, collapse: false }
  var rest = tabs.slice(0, at).concat(tabs.slice(at + 1))
  var next = cur
  if (cur === id) next = rest.length === 0 ? '' : (rest[at] || rest[rest.length - 1]).id
  return { tabs: rest, cur: next, collapse: rest.length === 0 }
}
/** 键盘在标签之间走：到头上绕回另一头（roving tabindex 那一套的移动规则）。 */
export function dockNeighbor(tabs, id, step) {
  var at = dockIndexOfId(tabs, id)
  if (at < 0 || tabs.length === 0) return id
  return tabs[(at + step + tabs.length) % tabs.length].id
}
/** 引导页的胶囊要不要带描述：**至多四条时带**（dsh GuideBody 的 MAX_DESCRIBED_ENTRIES = 4：
    门多了就精简成一行标题，免得引导页自己变成一份清单）。 */
export function guideShowsDesc(count) { return count <= 4 }
