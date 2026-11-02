// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `tree-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 文件类型 → 色档（传统类型的文件身颜色；目录=琥珀——dsh 的文件夹图标不是灰的）。
 * 分类本身已由 classifyIcon（icons-core 的 dsh 全套表）接管，这里只把**类别**映射成 CSS 类——
 * 旧版按扩展名粗分（ts 归 code 档）的 fileTone 已随按语言图标退场：同一件事不留两套实现。
 */
/**
 * 工具入参 → 要看的文件（dsh 的工具行里有 'fileLink'：路径是可点的，点开就是预览）。
 * 认的是**结构化字段**（不猜正文）：path / file_path / notebook_path + line / start_line / offset。
 * 取不到就返回 null（那就没有这个 affordance，不假装有）。
 */
export function pathOfInput(input) {
  var d = input && typeof input === 'object' ? input : {}
  var p = null
  var keys = ['path', 'file_path', 'notebook_path', 'filePath']
  for (var i = 0; i < keys.length; i += 1) {
    if (typeof d[keys[i]] === 'string' && d[keys[i]] !== '') { p = d[keys[i]]; break }
  }
  if (p === null) return null
  var line = 0
  var lineKeys = ['line', 'start_line', 'startLine', 'offset']
  for (var j = 0; j < lineKeys.length; j += 1) {
    var v = d[lineKeys[j]]
    if (typeof v === 'number' && v > 0) { line = Math.floor(v); break }
  }
  return { path: p, line: line }
}
/** 绝对路径 → 工作区相对（预览端点收的是相对路径）。不在工作区内就原样返回，让服务端的路径门去拒。 */
export function relToRoot(p, root) {
  var r = String(root || '')
  if (r === '' || String(p).indexOf(r) !== 0) return String(p)
  var rest = String(p).slice(r.length)
  // 去前导斜杠：用**字符类**写（正则里的「反斜杠 + 斜杠」在模板字面量里会被煮成一个裸斜杠，
  // 正则当场失效——本页老坑；所以这里写 [/]+ 而不是转义形式）
  return rest.replace(/^[/]+/, '')
}
