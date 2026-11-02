// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `md-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
export var TICK = String.fromCharCode(96)
export var FENCE = TICK + TICK + TICK
export var NL = String.fromCharCode(10)
export var SLASHES = '/' + '/'
export var SPECIAL = TICK + '*['

/** 出站面收口：只认 http/https（javascript:/data: 一律退化成纯文本，内容不丢）。 */
export function safeHref(u) {
  var low = String(u).toLowerCase()
  if (low.slice(0, 7) === 'http:' + SLASHES) return String(u)
  if (low.slice(0, 8) === 'https:' + SLASHES) return String(u)
  return null
}

/** 行内：代码 / 粗体 / 斜体 / 链接。**不支持嵌套**（够用，且行为当场可判）。 */
export function mdInline(s) {
  var out = [], i = 0, n = s.length
  function push(t, v, href) {
    if (v === '') return
    if (t === 'text' && out.length && out[out.length - 1].t === 'text') { out[out.length - 1].v += v; return }
    out.push(href ? { t: t, v: v, href: href } : { t: t, v: v })
  }
  while (i < n) {
    var c = s.charAt(i)
    if (c === TICK) {
      var tickEnd = s.indexOf(TICK, i + 1)
      if (tickEnd > i + 1) { push('code', s.slice(i + 1, tickEnd)); i = tickEnd + 1; continue }
      push('text', c); i += 1; continue   // 落单的反引号当普通字符，不吃掉后面一整段
    }
    if (s.slice(i, i + 2) === '**') {
      var boldEnd = s.indexOf('**', i + 2)
      if (boldEnd > i + 2) { push('b', s.slice(i + 2, boldEnd)); i = boldEnd + 2; continue }
    }
    if (c === '*') {
      var emEnd = s.indexOf('*', i + 1)
      if (emEnd > i + 1) { push('i', s.slice(i + 1, emEnd)); i = emEnd + 1; continue }
    }
    if (c === '[') {
      var labelEnd = s.indexOf('](', i + 1)
      if (labelEnd > i) {
        var urlEnd = s.indexOf(')', labelEnd + 2)
        if (urlEnd > labelEnd + 2) {
          var label = s.slice(i + 1, labelEnd)
          var raw = s.slice(labelEnd + 2, urlEnd).split(' ')[0]
          var href = safeHref(raw)
          // 不安全的 scheme：**不留 href，但把目标原样写成文本**——既不给出站面，也不偷偷吞掉内容
          if (href) push('a', label || href, href)
          else push('text', label + (raw ? '（' + raw + '）' : ''))
          i = urlEnd + 1
          continue
        }
      }
    }
    var j = i + 1
    while (j < n && SPECIAL.indexOf(s.charAt(j)) < 0) j += 1
    push('text', s.slice(i, j))
    i = j
  }
  return out
}

/** 无序列表项（返回标记长度；不是列表项返回 null）。 */
export function listItem(t) {
  var c = t.charAt(0)
  if (t.length < 2 || (c !== '-' && c !== '*' && c !== '+')) return null
  return t.charAt(1) === ' ' ? { len: 2 } : null
}

/** 有序列表项：数字 + 句点或右括号 + 空格（最多 9 位数字）。 */
export function orderedItem(t) {
  var d = 0
  while (d < 9 && t.charAt(d) >= '0' && t.charAt(d) <= '9') d += 1
  if (d === 0) return null
  var s = t.charAt(d)
  if (s !== '.' && s !== ')') return null
  return t.charAt(d + 1) === ' ' ? { len: d + 2 } : null
}

/** 标题层级：1–6；不是标题返回 0（井号后必须有空格——「#hashtag」是正文）。 */
export function headingLevel(t) {
  var level = 0
  while (level < 6 && t.charAt(level) === '#') level += 1
  return level > 0 && t.charAt(level) === ' ' ? level : 0
}

/** 分隔线：整行只有同一种 - 或 * 或 _，且至少 3 个。 */
export function isRule(t) {
  var c = t.charAt(0)
  if (t.length < 3 || (c !== '-' && c !== '*' && c !== '_')) return false
  for (var k = 1; k < t.length; k += 1) if (t.charAt(k) !== c) return false
  return true
}

/** 这一行是不是「块的开头」（段落到此为止）。**必须与上面的块判定同一套谓词**：
     曾经这里单独写了个「以 # 开头就断」——于是没空格的 #hashtag 不算标题却在此断行，
    游标不前进 ⇒ **死循环**（判据跑真输入时 V8 直接 OOM 抓到）。 */
export function startsBlock(t) {
  return t === '' || t.slice(0, 3) === FENCE || headingLevel(t) > 0 || t.charAt(0) === '>' ||
    isRule(t) || listItem(t) !== null || orderedItem(t) !== null
}

/** 块级：围栏代码 / 标题 / 引用 / 列表 / 分隔线 / 段落。**未闭合的围栏吃到结尾**（不丢内容）。 */
/**
 * 表格行 → 单元格数组（GFM 表格）。返回 null 表示"这行不像表格行"。
 * **不支持转义竖线**（GFM 也没真正标准化它）——想吃竖线请用行内代码包起来，这是如实的边界。
 */
export function tableCells(line) {
  var t = String(line).trim()
  if (t.indexOf('|') < 0) return null
  if (t.charAt(0) === '|') t = t.slice(1)
  if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1)
  return t.split('|').map(function (c) { return c.trim() })
}
/**
 * 分隔行判定（形如 | --- | :--: |）→ 每列对齐；不是分隔行返回 null。
 * **手工判字符，不用正则**：本文件是模板字面量，字面量里的反斜杠会被当转义（见 md-core 开头的说明）。
 */
export function tableAligns(line) {
  var cells = tableCells(line)
  if (!cells || cells.length === 0) return null
  var out = []
  for (var k = 0; k < cells.length; k += 1) {
    var c = cells[k]
    var left = c.charAt(0) === ':'
    var right = c.length > 1 && c.charAt(c.length - 1) === ':'
    var body = c.slice(left ? 1 : 0, right ? c.length - 1 : c.length)
    if (body.length < 1) return null
    for (var m = 0; m < body.length; m += 1) { if (body.charAt(m) !== '-') return null }
    out.push(left && right ? 'center' : right ? 'right' : left ? 'left' : '')
  }
  return out
}
/** 这一行是不是表格的开头（= 本行有竖线 **且下一行是分隔行**）——段落遇到它要断开。 */
export function isTableStart(lines, idx) {
  if (idx + 1 >= lines.length) return false
  if (!tableCells(lines[idx])) return false
  return tableAligns(lines[idx + 1]) !== null
}

export function mdParse(text) {
  var lines = String(text).split(String.fromCharCode(13)).join('').split(NL)
  var blocks = [], i = 0
  while (i < lines.length) {
    var t = lines[i].trim()
    if (t === '') { i += 1; continue }
    if (t.slice(0, 3) === FENCE) {
      var lang = t.slice(3).trim(), buf = []
      i += 1
      while (i < lines.length && lines[i].trim().slice(0, 3) !== FENCE) { buf.push(lines[i]); i += 1 }
      if (i < lines.length) i += 1   // 吃掉闭合那行；没有闭合行就吃到结尾
      blocks.push({ kind: 'code', lang: lang, text: buf.join(NL) })
      continue
    }
    var level = headingLevel(t)
    if (level > 0) { blocks.push({ kind: 'h', level: level, inline: mdInline(t.slice(level + 1)) }); i += 1; continue }
    if (isRule(t)) { blocks.push({ kind: 'hr' }); i += 1; continue }
    if (t.charAt(0) === '>') {
      var quoted = []
      while (i < lines.length && lines[i].trim().charAt(0) === '>') { quoted.push(lines[i].trim().slice(1).trim()); i += 1 }
      blocks.push({ kind: 'quote', inline: mdInline(quoted.join(NL)) })
      continue
    }
    var it = listItem(t), oi = it ? null : orderedItem(t)
    if (it || oi) {
      var items = []
      while (i < lines.length) {
        var lt = lines[i].trim(), li = listItem(lt), lo = li ? null : orderedItem(lt)
        if (!li && !lo) break
        items.push(mdInline(lt.slice((li || lo).len)))
        i += 1
      }
      blocks.push({ kind: it ? 'ul' : 'ol', items: items })
      continue
    }
    // 表格（GFM）：本行是表头、下一行是分隔行才算（只看竖线会把散文里的竖线当表格）
    if (isTableStart(lines, i)) {
      var aligns = tableAligns(lines[i + 1])
      var headCells = tableCells(lines[i])
      var head = [], k2
      for (k2 = 0; k2 < aligns.length; k2 += 1) head.push(mdInline(headCells[k2] === undefined ? '' : headCells[k2]))
      var body = []
      i += 2
      while (i < lines.length) {
        var cells = tableCells(lines[i])
        if (!cells) break
        var row = []
        for (k2 = 0; k2 < aligns.length; k2 += 1) row.push(mdInline(cells[k2] === undefined ? '' : cells[k2]))
        body.push(row)
        i += 1
      }
      blocks.push({ kind: 'table', head: head, align: aligns, rows: body })
      continue
    }
    // 段落：首行无条件吃下（**保证 i 前进**，否则一行的形状判定与上面不一致就会原地打转）
    var para = [lines[i]]
    i += 1
    while (i < lines.length && !startsBlock(lines[i].trim()) && !isTableStart(lines, i)) { para.push(lines[i]); i += 1 }
    blocks.push({ kind: 'p', inline: mdInline(para.join(NL)) })
  }
  return blocks
}
