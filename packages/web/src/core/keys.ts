// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `keys-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 一个按键 → 该往 PTY 写的字节；null = 这个键不接管（交给浏览器/IME）。
 * 覆盖终端里最常用的：可见字符、回车、退格、方向键、Home/End/Delete/Tab/翻页，
 * 以及 **Ctrl 字母**（Ctrl-C 中断、Ctrl-A/E 行首行尾、Ctrl-U/K 删到行首尾、Ctrl-W 删词、Ctrl-L 清屏、Ctrl-D 结束输入）。
 * 不认的组合返回 null——别把浏览器的快捷键吃掉。
 */
export function keyBytes(e) {
  // **Cmd（meta）一概不接管**：macOS 上它是应用修饰键——Cmd-C/Cmd-V/Cmd-A 是复制/粘贴/全选，
  // 送进 PTY 会变成 ETX 之类（判据当场抓到这个：Cmd-C 被映射成 Ctrl-C）。
  // Windows/Linux 的复制粘贴走 Ctrl-Shift-C/V，不冲突。
  if (e.metaKey === true) return null
  if (e.ctrlKey === true) {
    if (e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') return null
    var key = String(e.key || '').toLowerCase()
    if (key.length === 1 && key >= 'a' && key <= 'z') return String.fromCharCode(key.charCodeAt(0) - 96)
    return null
  }
  var key = String(e.key || '')
  var base = cursorKeyBytes(key, e.applicationCursorKeys === true)
  if (base === null) base = plainKeyBytes(key)
  if (base === null) return null
  // Alt-<键> = **ESC 前缀**（真终端如此：Alt-← 送的是 ESC ESC [ D，不是 ESC [ D）
  return e.altKey === true ? '' + base : base
}
/** 光标键的两个方言：应用光标键模式（DECCKM）下是 ESC O x（vim/htop 认这个）。 */
export var CURSOR_KEYS = {
  ArrowUp: ['A', '[A'],
  ArrowDown: ['B', '[B'],
  ArrowRight: ['C', '[C'],
  ArrowLeft: ['D', '[D'],
  Home: ['H', '[H'],
  End: ['F', '[F'],
}
/** 方向键/Home/End 按 DECCKM 编码（其余键与模式无关）。 */
export function cursorKeyBytes(key, applicationCursorKeys) {
  var pair = CURSOR_KEYS[key]
  if (pair === undefined) return null
  return '' + (applicationCursorKeys === true ? 'O' : '[') + pair[0]
}
/** 粘贴：应用要括号粘贴就用 ESC[200~ … ESC[201~ 包起来（否则应用把里面的换行当「提交」）。 */
export function pasteBytes(text, bracketed) {
  if (bracketed !== true) return text
  return '[200~' + text + '[201~'
}
/**
 * 鼠标上报（SGR 编码 ESC[<b;x;yM 按下 / m 松开；滚轮是 64/65）。x 与 y 是**从 1 开始**的格坐标。
 * kind：down/up/move/wheelUp/wheelDown；mode 决定哪些事件该发（x10 只按下、vt200 按下+松开、
 * drag 加拖动、any 连移动都发）；none 返回 null（交给浏览器做选区/滚动）。
 */
export function mouseReport(input) {
  var mode = input.mode
  if (mode === 'none' || mode === undefined || mode === null) return null
  var kind = input.kind
  if (mode === 'x10' && kind !== 'down') return null
  if (mode === 'vt200' && kind === 'move') return null
  if (mode === 'drag' && kind === 'move' && input.pressed !== true) return null
  var b = 0
  if (kind === 'wheelUp') b = 64
  else if (kind === 'wheelDown') b = 65
  else if (kind === 'down' || kind === 'up' || kind === 'move') {
    // **松开也带按钮号**（SGR 编码里小写 m 的那一位说的是「哪一个键松开了」）；
    // **移动且没按着**时用 3 = 「没有键」（xterm 的约定，不是 0）
     if (input.button === 1) b = 1
    else if (input.button === 2) b = 2
    if (kind === 'move') b = input.pressed === true ? b + 32 : 35
  }
  if (input.shift === true) b += 4
  if (input.alt === true) b += 8
  if (input.ctrl === true) b += 16
  var 松 = kind === 'up' ? 'm' : 'M'
  return '[<' + b + ';' + Math.max(1, Math.round(input.col)) + ';' + Math.max(1, Math.round(input.row)) + 松
}
/** 不带修饰键的单键映射（null = 不接管）。 */
export function plainKeyBytes(key) {
  if (key === 'Enter') return '\r'
  if (key === 'Backspace') return ''
  if (key === 'Tab') return '\t'
  if (key === 'Escape') return ''
  if (key === 'ArrowUp') return '[A'
  if (key === 'ArrowDown') return '[B'
  if (key === 'ArrowRight') return '[C'
  if (key === 'ArrowLeft') return '[D'
  if (key === 'Home') return '[H'
  if (key === 'End') return '[F'
  if (key === 'Delete') return '[3~'
  if (key === 'PageUp') return '[5~'
  if (key === 'PageDown') return '[6~'
  if (key.length === 1) return key
  return null
}
