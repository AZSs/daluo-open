// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `hl-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
// 跨段引用补 import（判据改直接 import 后必需）：页面的换行常量 NL 定义在 md-core 区段，
// 原页面里 hl-core 嵌在同一个作用域所以直接可见；模块化后从 md 模块取同一个常量。
import { NL } from './md.ts'
export var HL_LANGS = {
  ts: { kw: ['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'import', 'from', 'export', 'default', 'new', 'class', 'extends', 'interface', 'type', 'enum', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof', 'in', 'of', 'this', 'super', 'null', 'undefined', 'true', 'false', 'void', 'as', 'implements', 'readonly', 'public', 'private', 'protected'], line: '//', block: true, quote: 'both' },
  json: { kw: ['true', 'false', 'null'], line: '', block: false, quote: 'both' },
  bash: { kw: ['if', 'then', 'else', 'fi', 'for', 'in', 'do', 'done', 'while', 'case', 'esac', 'function', 'return', 'export', 'local', 'echo', 'cd', 'set', 'source', 'exit'], line: '#', block: false, quote: 'both' },
  python: { kw: ['def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'try', 'except', 'finally', 'with', 'lambda', 'yield', 'async', 'await', 'in', 'not', 'and', 'or', 'is', 'None', 'True', 'False', 'pass', 'raise', 'global', 'nonlocal'], line: '#', block: false, quote: 'both' },
  yaml: { kw: [], line: '#', block: false, quote: 'both' },
}
/** 语言标签归一：ts/tsx/js/jsx/jsx→ts、py→python、sh/shell/zsh→bash、yml→yaml；**认不出返回 null**。 */
export function hlLangOf(lang) {
  var l = String(lang || '').toLowerCase()
  if (l === '') return null
  if (l === 'ts' || l === 'tsx' || l === 'js' || l === 'jsx' || l === 'javascript' || l === 'typescript') return 'ts'
  if (l === 'json' || l === 'jsonc') return 'json'
  if (l === 'bash' || l === 'sh' || l === 'shell' || l === 'zsh') return 'bash'
  if (l === 'py' || l === 'python') return 'python'
  if (l === 'yaml' || l === 'yml') return 'yaml'
  return null
}
export var HL_ESCAPE = String.fromCharCode(92) // 反斜杠（模板字面量里不写字面反斜杠——会被当转义）
export function hlIdentChar(c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '$' || c === '-'
}
export function hlDigit(c) { return c >= '0' && c <= '9' }
/**
 * 一行 → token 数组（形如 {t, v}，t 取 plain/kw/str/com/num）。
 * 逐字符扫描：**不用正则**——本文件是模板字面量，正则里的反斜杠会被当转义（见 md-core 的说明）。
 */
export function hlLine(line, spec) {
  var out = [], i = 0, n = line.length
  function push(t, v) {
    if (v === '') return
    if (t === 'plain' && out.length && out[out.length - 1].t === 'plain') { out[out.length - 1].v += v; return }
    out.push({ t: t, v: v })
  }
  while (i < n) {
    var c = line.charAt(i)
    // 行注释：到行尾（它必然在本行内结束，所以放在最前面判最省事）
    if (spec.line !== '' && line.slice(i, i + spec.line.length) === spec.line) { push('com', line.slice(i)); break }
    // 块注释：只有 C 系有；单行内不闭合就吃到行尾（不跨行做状态机，宁少不错）
    if (spec.block === true && line.slice(i, i + 2) === '/*') {
      var close = line.indexOf('*/', i + 2)
      var end = close < 0 ? n : close + 2
      push('com', line.slice(i, end))
      i = end
      continue
    }
    // 字符串：单双引号各一档；**转义**只看前一个字符是不是反斜杠（不做完整转义表）
    if (c === '"' || c === "'") {
      var j = i + 1
      while (j < n) {
        if (line.charAt(j) === c && line.charAt(j - 1) !== HL_ESCAPE) break
        j += 1
      }
      push('str', line.slice(i, Math.min(j + 1, n)))
      i = Math.min(j + 1, n)
      continue
    }
    // 数字：连续的 [0-9._x] 之类，够用（不校验合法性——那是 lint 的事，不是着色的）
    if (hlDigit(c)) {
      var k = i
      while (k < n && (hlIdentChar(line.charAt(k)) || line.charAt(k) === '.')) k += 1
      push('num', line.slice(i, k))
      i = k
      continue
    }
    // 标识符 → 关键字表命中就着色
    if (hlIdentChar(c)) {
      var m = i
      while (m < n && hlIdentChar(line.charAt(m))) m += 1
      var word = line.slice(i, m)
      push(spec.kw.indexOf(word) >= 0 ? 'kw' : 'plain', word)
      i = m
      continue
    }
    push('plain', c)
    i += 1
  }
  return out
}
/** 整段代码 → 每行的 token 数组；语言认不出则返回 null（调用方按纯文本画）。 */
export function highlight(text, lang) {
  var name = hlLangOf(lang)
  if (name === null) return null
  var spec = HL_LANGS[name]
  return String(text).split(NL).map(function (line) { return hlLine(line, spec) })
}
