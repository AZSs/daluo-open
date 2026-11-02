// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `git-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/** 变更行 → 语义档（配色靠它）：新增/删除/冲突各自一档，其余走默认墨色。 */
export function gitRowState(file) {
  var code = file.worktree !== ' ' && file.worktree !== undefined ? file.worktree : file.index
  if (code === 'U' || file.index === 'U' || file.worktree === 'U') return 'conflict'
  if (code === '?') return 'added'
  if (code === 'A') return 'added'
  if (code === 'D') return 'removed'
  return 'changed'
}
/** unified diff 的每一行 → 角色（上色用）：加号开头是新增、减号是删除、@@ 是段头、文件头是 meta、其余上下文。 */
export function diffLineRole(line) {
  if (line.slice(0, 3) === '@@ ') return 'hunk'
  if (line.slice(0, 4) === '+++ ' || line.slice(0, 4) === '--- ') return 'meta'
  if (line.slice(0, 5) === 'diff ' || line.slice(0, 6) === 'index ') return 'meta'
  if (line.slice(0, 5) === 'new f' || line.slice(0, 8) === 'deleted ') return 'meta'
  if (line.slice(0, 1) === '+') return 'add'
  if (line.slice(0, 1) === '-') return 'del'
  return 'context'
}
