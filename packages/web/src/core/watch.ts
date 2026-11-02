// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `watch-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 一条变更 → **要动哪些视图**（只判、不发请求；spec/file-watch.md 呈现侧）。
 *
 * 三档各有各的理由：
 * ① **预览**只有「就是你正看的这份」才敢直接判 `gone`（磁盘上确实没有了）；**上层目录**被删
 *    不直接判死——一次 `mv`/编辑器的原子替换（temp + rename）都会先 unlink 再 add，判死会误报。
 *    那一档交回既有的 `/file-version` 探针去问（`scheduleVersionProbe`），不在这里猜。
 * ② **目录**：只重取「变动直接落在它这一层」（`d === 父`）或「它就在变了的那棵子树里」的**已展开**
 *    层——重取要付一次 `/files` + 重画，把整棵树重画是把代价按树的大小交出去。
 * ③ `path === ''`（平台给不出名字）与「根自己有事」是最保守的一档：展开着的全重取（宁可多取
 *    一次，也不许假装没变）。
 */
export function 变更命中(变更, 视图) {
  var path = String((变更 && 变更.path) || '')
  var kind = 变更 && 变更.kind === 'unlink' ? 'unlink' : 'change'
  var 预览 = null
  var 预览路径 = String((视图 && 视图.预览路径) || '')
  if (预览路径 !== '') {
    if (path === '') 预览 = 'change'
    else if (path === 预览路径) 预览 = kind === 'unlink' ? 'gone' : 'change'
    else if (预览路径.indexOf(path + '/') === 0) 预览 = 'change'
  }
  var 展开 = (视图 && 视图.目录) || []
  var 父 = path.indexOf('/') < 0 ? '' : path.slice(0, path.lastIndexOf('/'))
  var 目录 = []
  for (var i = 0; i < 展开.length; i += 1) {
    var d = String(展开[i])
    if (path === '' || d === 父 || path === d || (d !== '' && d.indexOf(path + '/') === 0)) 目录.push(d)
  }
  return { 预览: 预览, 目录: 目录 }
}
