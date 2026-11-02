// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `classify-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
// 跨段引用补 import（判据改直接 import 后必需）：四张分类表在 icons-core 区段，原页面里同处
// tool-core 作用域所以直接可见；模块化后从同一份移植模块取，不复制表（表只许有一份）。
import { CODE_NAME, CODE_PREFIX, CODE_SUFFIX, CODE_EXT, TRAD_NAME, TRAD_EXT } from './icons.ts'
/**
 * 分类顺序同 dsh classifyFileType：先语言（名字精确 → 前缀 → 后缀 → 扩展名；flutter 的
 * 上下文规则**不搬**——树视图没有工程文件快照，dart 就是 dart），再传统（名字 → 扩展名），
 * 兜底 other。返回 'dir' / 'code:<语言>' / <传统类别>。
 */
export function classifyIcon(name, isDir) {
  if (isDir === true) return 'dir'
  var base = String(name || '').toLowerCase()
  var cut = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'))
  base = base.slice(cut + 1)
  if (CODE_NAME[base]) return 'code:' + CODE_NAME[base]
  for (var p in CODE_PREFIX) { if (base.slice(0, p.length) === p) return 'code:' + CODE_PREFIX[p] }
  for (var s in CODE_SUFFIX) { if (base.slice(base.length - s.length) === s) return 'code:' + CODE_SUFFIX[s] }
  var dot = base.lastIndexOf('.')
  var ext = dot < 0 ? '' : base.slice(dot + 1)
  if (CODE_EXT[ext]) return 'code:' + CODE_EXT[ext]
  if (TRAD_NAME[base]) return TRAD_NAME[base]
  if (TRAD_EXT[ext]) return TRAD_EXT[ext]
  return 'other'
}
