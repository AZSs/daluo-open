// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `sidebar-view-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 平铺视图的行：跨工作区拉直，**按创建时间倒序**（`G3-23`：排序键从「最近活动」改成创建时间 ——
 * 列表不再随会话活跃上下跳动；活跃时间仍**如实显示**在行上，只是不当排序键）。
 * 没有 `createdAtMs` 的排最后（坏值不该乱插队，用 `|| 0` 兜住而不是让 `undefined` 参与比较）；
 * 并列按文件名码点序收尾（**排序必须确定性**，否则每次刷新都可能换序）。
 * 行里带上它属于哪个根，点它才能「先切根再打开」。
 */
export function flatRows(groups) {
  var out = []
  ;(groups || []).forEach(function (g) {
    ;(g.sessions || []).forEach(function (row) {
      out.push({ row: row, root: g.root, wsname: g.name || '', active: g.active === true, exists: g.exists !== false })
    })
  })
  return out.sort(function (a, b) {
    var d = (b.row.createdAtMs || 0) - (a.row.createdAtMs || 0)
    if (d !== 0) return d
    return a.row.name < b.row.name ? -1 : a.row.name > b.row.name ? 1 : 0
  })
}
