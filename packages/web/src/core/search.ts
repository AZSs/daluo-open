// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `search-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 候选 → 行的四件套：名字、目录前缀（dim 呈现）、是否目录、下钻词（点目录时替换查询）。
 * 候选来自 /refs（与 @ 引用同一引擎：BFS 扫盘 + 打分排序），路径已是相对工作区根的裸路径。
 */
export function searchRowOf(candidate) {
  var path = String((candidate && candidate.path) || '')
  var cut = path.lastIndexOf('/')
  var isDir = !!(candidate && candidate.kind === 'directory')
  return {
    name: cut >= 0 ? path.slice(cut + 1) : path,
    dir: cut >= 0 ? path.slice(0, cut + 1) : '',
    isDir: isDir,
    drill: isDir ? candidate.path + '/' : ''
  }
}
