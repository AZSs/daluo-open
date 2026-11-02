// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `tool-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
export function short(s, n) { s = String(s === null || s === undefined ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s }
export function stream() { return $('stream') }
export function atBottom() { var s = stream(); return s.scrollHeight - s.scrollTop - s.clientHeight < 60 }
export function scroll() { var s = stream(); s.scrollTop = s.scrollHeight }
export function add(node) { var was = atBottom(); stream().appendChild(node); if (was) scroll() }

/** 带 seq 的追加：检索命中靠它**滚到那一条**（pendingSeq 由 openHit 设置，命中一次即清）。 */
export function addSeq(node, seq) {
  node.setAttribute('data-seq', String(seq))
  buildRail() // 回合数变了就重建刻度（数量没变是空转，见 buildRail）
  var was = atBottom()
  stream().appendChild(node)
  if (pendingSeq !== null && seq >= pendingSeq) {
    pendingSeq = null
    lastJumpSeq = seq // 折的时候要绕开它（刚跳过去就被折起来等于没跳）
    node.className += ' flash'
    node.scrollIntoView({ block: 'center' })
    return
  }
  if (was) scroll()
}
/**
 * 回执（结果 / 失败）：**报给用户正看着的那个面**。
 *
 * 规则来自两处实测：①结构门（判据在 `ui.test.ts`）——回执只许报**结果与失败**，
 * 进度感的东西走会消失的状态行，不进会话流；②2026-09-19 用户截图——在设置面板里点保存，
 * 回执却写进了**面板背后的对话流**（关掉面板它还挂在 hero 上方）。
 * 成因是这里无条件 `add()` 到 `#stream`：设置里的动作与「这一轮对话」没有关系，
 * 它的回执没理由进聊天记录。
 *
 * 所以：**设置面板开着 ⇒ 落在面板里**（一条会自己消失的横幅，`#setnote`），其余照旧进流。
 */
export var setNoteTimer = null
export function note(text) {
  if (!$('settings-panel').hidden) {
    var box = $('setnote')
    box.textContent = text
    box.hidden = false
    if (setNoteTimer !== null) clearTimeout(setNoteTimer)
    // 会消失：面板里的回执是**一次操作的确认**，不是需要留档的正文（留在那儿反而像卡住了）
    setNoteTimer = setTimeout(function () { setNoteTimer = null; $('setnote').hidden = true }, 6000)
    return
  }
  add(el('div', 'note', text))
}

/* md-core:start —— Markdown 子集：**纯函数、不碰 DOM**（判据直接拿发出去的这段源码跑真输入）。
   为什么不引 marked/remark：单文件 + 零外部请求 + 零构建是本页的硬约束（判据 1/3），
   而我们只用得上一个子集。**无正则、无反斜杠**——本文件是 TS 模板字面量，
   字面量里的反引号会**提前闭合模板**（本项目踩过两次），故反引号/换行一律 String.fromCharCode 拼。 */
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
/* md-core:end */

/* ref-core:start —— 「@」提及的光标语法（纯函数，判据直接拿这段源码跑真输入）。
   语义借自上游 dsh 的 grammar.ts（packages/context/file-reference），三条都要：
   ① @ 必须出现在**行首或空白之后**——邮箱里的 @ 不是补全触发点（这是最容易写漏的一条）；
   ② 路径含空格用 @"..." 引号形式，**未闭合的引号也能继续补全**；
   ③ 目录选中后**把引号留着**（@"dir/），好继续往里补。 */
export function activeAtToken(line, cursorCol) {
  var before = String(line).slice(0, cursorCol)
  var quoted = /(?:^|\s)(@"([^"]*))$/.exec(before)
  if (quoted) return { prefix: quoted[1], query: quoted[2], quoted: true }
  var plain = /(?:^|\s)(@([^\s]*))$/.exec(before)
  if (!plain) return undefined
  return { prefix: plain[1], query: plain[2], quoted: false }
}

/** 候选 → 插入文本。语法表示不了（控制字符/引号）就返回 undefined——**不插入**，别写出一个读不回的提及。 */
export function formatMention(cand, preserveQuote) {
  var path = cand.kind === 'directory' ? cand.path + '/' : cand.path
  if (/[\u0000-\u001f\u007f-\u009f"]/.test(path)) return undefined
  var quoted = preserveQuote === true || /\s/.test(path)
  if (!quoted) return '@' + path
  return cand.kind === 'directory' ? '@"' + path : '@"' + path + '"'
}
/* ref-core:end */

/** 行内片段 → DOM。**一律 createElement / createTextNode**——这是本页唯一的注入面。 */
export function inlineInto(node, segs) {
  segs.forEach(function (s) {
    if (s.t === 'code') node.appendChild(el('code', '', s.v))
    else if (s.t === 'b') node.appendChild(el('strong', '', s.v))
    else if (s.t === 'i') node.appendChild(el('em', '', s.v))
    else if (s.t === 'a') {
      var a = el('a', '', s.v)
      a.href = s.href
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      node.appendChild(a)
    } else node.appendChild(document.createTextNode(s.v))
  })
  return node
}

/** 对齐 → class（**不用行内 style**：样式集中在样式表里，判据也只认一处）。 */
export function cellAlign(align) { return align === 'center' ? 'al-c' : align === 'right' ? 'al-r' : align === 'left' ? 'al-l' : '' }

/* hl-core:start —— 纯函数区段：自写词法高亮（判据拿这段源码跑真输入）。
   **零外部依赖**：CSP 只允许同源脚本、页面不许引 CDN，所以不引 Prism/Shiki——
   而一个"关键字/字符串/注释/数字"级的着色器本来就不需要 1.6MB 的语法包。
   三条边界（都如实）：认不出的语言**不着色**；不做嵌套/模板串里的递归；**只对已落定的消息**跑
   （流式那半截仍是纯文本——边流边重新着色既慢又会闪）。 */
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
/* hl-core:end */

/** 块 → DOM。 */
export function mdRender(container, blocks) {
  blocks.forEach(function (b) {
    if (b.kind === 'code') {
      var box = el('div', 'codeblock')
      if (b.lang) box.appendChild(el('div', 'code-lang', b.lang))
      var pre = el('pre', 'code')
      var codeEl = el('code')
      var lines = highlight(b.text, b.lang) // 认不出的语言返回 null ⇒ 按纯文本画（不假装会）
      if (lines === null) codeEl.textContent = b.text
      else {
        lines.forEach(function (tokens, idx) {
          if (idx > 0) codeEl.appendChild(document.createTextNode(NL))
          tokens.forEach(function (tk) {
            if (tk.t === 'plain') return codeEl.appendChild(document.createTextNode(tk.v))
            codeEl.appendChild(el('span', 'hl-' + tk.t, tk.v))
          })
        })
      }
      pre.appendChild(codeEl)
      box.appendChild(pre)
      return container.appendChild(box)
    }
    if (b.kind === 'hr') return container.appendChild(el('hr'))
    if (b.kind === 'table') {
      // 宽表格自己横向滚动（样式表里 .mtable 配了 overflow），别把整个对话区撑宽
      var table = el('table', 'mtable')
      var thead = el('thead'), hrow = el('tr')
      b.head.forEach(function (segs, c) { hrow.appendChild(inlineInto(el('th', cellAlign(b.align[c])), segs)) })
      thead.appendChild(hrow)
      table.appendChild(thead)
      var tbody = el('tbody')
      b.rows.forEach(function (row) {
        var tr = el('tr')
        row.forEach(function (segs, c) { tr.appendChild(inlineInto(el('td', cellAlign(b.align[c])), segs)) })
        tbody.appendChild(tr)
      })
      table.appendChild(tbody)
      return container.appendChild(table)
    }
    if (b.kind === 'h') return container.appendChild(inlineInto(el('h' + b.level), b.inline))
    if (b.kind === 'quote') return container.appendChild(inlineInto(el('blockquote'), b.inline))
    if (b.kind === 'ul' || b.kind === 'ol') {
      var list = el(b.kind === 'ul' ? 'ul' : 'ol')
      b.items.forEach(function (segs) { list.appendChild(inlineInto(el('li'), segs)) })
      return container.appendChild(list)
    }
    container.appendChild(inlineInto(el('p'), b.inline))
  })
  return container
}

export var SUM_KEYS = ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt', 'name']

export function firstLine(s) {
  var i = String(s).indexOf(NL)
  return short(i < 0 ? s : String(s).slice(0, i), 140)
}

/** 一行摘要：优先取「人一眼能认出在干什么」的字段（命令/路径/模式），取不到才退化成 JSON
    ——宁可丑，也不隐瞒参数（工具是白盒：这一行点开就是全部入参）。 */
export function toolSummary(input) {
  if (input === null || input === undefined) return ''
  if (typeof input === 'string') return firstLine(input)
  if (typeof input !== 'object') return String(input)
  for (var k = 0; k < SUM_KEYS.length; k += 1) {
    var v = input[SUM_KEYS[k]]
    if (typeof v === 'string' && v !== '') return (SUM_KEYS[k] === 'command' ? '$ ' : '') + firstLine(v)
  }
  return short(JSON.stringify(input), 160)
}

/** 失败形态与 dispatch **同源**：output 为「只有 error 字段的对象」（tool-dispatch.ts 的两路产物）。 */
export function isErrOutput(out) { return out !== null && typeof out === 'object' && typeof out.error === 'string' }

export function outputText(out) {
  if (typeof out === 'string') return out
  if (out === null || out === undefined) return ''
  return JSON.stringify(out, null, 2)
}
