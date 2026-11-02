// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `ansi-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 终端文本 → **带颜色的行**（spec/web-terminal.md 的「真终端」那一片）。
 *
 * 取源：dsh `ui-primitives/src/ansi.ts`（443 行，完整逐格渲染器：宽字符、光标重放、cell 网格）。
 * 我们做的是**同一件事的子集**，结构照它来：
 * ① **状态机而不是累积序列**（它那段注释是踩出来的：把序列历史攒起来重放会让「换色但不 reset」的输出
 *    退化成 O(n²)）；属性闭合码（`39`/`49`/`22`/`23`/`24`/`27`/`29`）要真闭合，不是往上叠；
 * ② **一行的光标语义要重放**（`\r` 回行首、`\b` 退一格、`ESC[K` 擦到行尾）——进度条就是靠 `\r`
 *    原地重画的，把 `\r` 当换行会让它刷出一屏；
 * ③ 基础 8/16 色**映射到本页语义 token**（dsh 的表逐条照搬：黑/白 → 主墨、亮黑 → 三级墨、
 *    红 → error、绿 → success、黄 → warn、蓝 → business；**品红与青没有对应 token**，照 dsh 落到字面 rgb）；
 *    256 色与真彩色一律字面 rgb。
 *
 * 不做的（记边界）：滚动区/备用屏（TUI）、鼠标、超链接（OSC 8 会被摘掉）、闪烁。
 * 宽字符只用于**光标列算术**（中日韩/全角占两列），不做字形的双宽渲染——浏览器自己会排。
 */

/** 一格的图形状态（解析出来的样子）。 */
                            
                                                    
             
               
             
                
               
                  
                     
                  
                                                 
                   
                  
 

/** 一段连续同态的文本。 */
                           
              
                  
 

/** 一行（渲染单位：换行与光标重放都在行内解决）。 */
                                 

/** 基础 8/16 色 → 语义 token（**逐条照搬 dsh**；没有对应 token 的品红/青不出现在表里）。 */
export const TOKEN_BY_BASIC                         = {
  '0,0,0': 'var(--daluo-alias-label-primary)',
  '255,255,255': 'var(--daluo-alias-label-primary)',
  '85,85,85': 'var(--daluo-alias-label-tertiary)',
  '187,0,0': 'var(--daluo-alias-state-error-primary)',
  '255,85,85': 'var(--daluo-alias-state-error-secondary)',
  '0,187,0': 'var(--daluo-alias-state-success-primary)',
  '0,255,0': 'var(--daluo-alias-state-success-secondary)',
  '187,187,0': 'var(--daluo-alias-state-warn-primary)',
  '255,255,85': 'var(--daluo-alias-state-warn-secondary)',
  '0,0,187': 'var(--daluo-alias-state-business-primary)',
  '85,85,255': 'var(--daluo-static-blue-400)',
}

/** 扩展色（`38;5;N`）的前 16 项：xterm 缺省调色板（与上表的 16 个 rgb 一致）。 */
export const BASIC_RGB                    = [
  '0,0,0', '187,0,0', '0,187,0', '187,187,0', '0,0,187', '187,0,187', '0,187,187', '187,187,187',
  '85,85,85', '255,85,85', '85,255,85', '255,255,85', '85,85,255', '255,85,255', '85,255,255', '255,255,255',
]

/** 256 色里 16–231 的 6×6×6 立方 + 232–255 的灰阶（xterm 的标准算法）。 */
export function xterm256(index        )         {
  if (index < 16) return BASIC_RGB[index] ?? '255,255,255'
  if (index < 232) {
    const n = index - 16
    const steps = [0, 95, 135, 175, 215, 255]
    const r = steps[Math.floor(n / 36)] ?? 0
    const g = steps[Math.floor((n % 36) / 6)] ?? 0
    const b = steps[n % 6] ?? 0
    return `${r},${g},${b}`
  }
  const level = 8 + (index - 232) * 10
  return `${level},${level},${level}`
}

/** rgb 三元组 → 前景/背景用的值（先查 token 表，查不到才字面 rgb；三元组统一写成 `r, g, b` 便于读）。 */
export function colorValue(triple        )         {
  const token = TOKEN_BY_BASIC[triple]
  if (token !== undefined) return token
  return `rgb(${triple.split(',').join(', ')})`
}

/** 一格的图形状态（可变副本，逐码更新）。 */
export function emptyStyle()                                                     {
  return { fg: '', bg: '' }
}

/** 应用一段 SGR 参数（`m` 的中间部分，已去掉 `ESC[` 与 `m`）。 */
export function applySgr(style           , params                   )       {
  const list = params.length === 0 ? [0] : params
  for (let i = 0; i < list.length; i += 1) {
    const code = list[i] 
    if (code === 0) {
      delete style.fg
      delete style.bg
      delete style.bold
      delete style.dim
      delete style.italic
      delete style.underline
      delete style.strike
      delete style.reverse
      delete style.hidden
      continue
    }
    if (code === 1) { style.bold = true; continue }
    if (code === 2) { style.dim = true; continue }
    if (code === 3) { style.italic = true; continue }
    if (code === 4) { style.underline = true; continue }
    if (code === 7) { style.reverse = true; continue }
    if (code === 8) { style.hidden = true; continue }
    if (code === 9) { style.strike = true; continue }
    // 属性闭合码：**真闭合**（不是往上叠）——chalk 一类工具每条都写它们
    if (code === 22) { delete style.bold; delete style.dim; continue }
    if (code === 23) { delete style.italic; continue }
    if (code === 24) { delete style.underline; continue }
    if (code === 27) { delete style.reverse; continue }
    if (code === 28) { delete style.hidden; continue }
    if (code === 29) { delete style.strike; continue }
    if (code === 39) { delete style.fg; continue }
    if (code === 49) { delete style.bg; continue }
    // 前景 30–37 / 90–97，背景 40–47 / 100–107
    if (code >= 30 && code <= 37) { style.fg = colorValue(BASIC_RGB[code - 30] ); continue }
    if (code >= 90 && code <= 97) { style.fg = colorValue(BASIC_RGB[code - 90 + 8] ); continue }
    if (code >= 40 && code <= 47) { style.bg = colorValue(BASIC_RGB[code - 40] ); continue }
    if (code >= 100 && code <= 107) { style.bg = colorValue(BASIC_RGB[code - 100 + 8] ); continue }
    // 38/48：`;5;N` 256 色 或 `;2;r;g;b` 真彩色
    if (code === 38 || code === 48) {
      const kind = list[i + 1]
      if (kind === 5 && list[i + 2] !== undefined) {
        const value = colorValue(xterm256(list[i + 2] ))
        if (code === 38) style.fg = value
        else style.bg = value
        i += 2
        continue
      }
      if (kind === 2 && list[i + 4] !== undefined) {
        const value = colorValue(`${list[i + 2] },${list[i + 3] },${list[i + 4] }`)
        if (code === 38) style.fg = value
        else style.bg = value
        i += 4
        continue
      }
    }
  }
}

/** 一格：字符 + 它落笔时的状态。 */
                
            
                  
 

/**
 * 重放一行的光标语义（`\r` 回行首、`\b` 退一格、`ESC[K` 擦到行尾），
 * 顺带把 SGR 吃进状态里——返回这一行的格子。
 */
export function replayLine(raw        )         {
  const cells         = []
  let col = 0
  const style = emptyStyle()
  let i = 0
  /** 在当前列写一个字（列算术要把宽字符算两列）。 */
  const put = (ch        )       => {
    if (ch === '\t') {
      const next = (Math.floor(col / 8) + 1) * 8
      while (col < next) {
        cells[col] = { ch: ' ', style: { ...style } }
        col += 1
      }
      return
    }
    cells[col] = { ch, style: { ...style } }
    col += isWide(ch) ? 2 : 1
    if (isWide(ch)) cells[col - 1] = { ch: '', style: { ...style } }
  }
  while (i < raw.length) {
    const ch = raw[i] 
    if (ch === '\x1b') {
      const next = raw[i + 1]
      if (next === '[') {
        // CSI：参数（0x30-0x3f）+ 中间字节（0x20-0x2f）+ 终止字节（0x40-0x7e）
        let end = i + 2
        while (end < raw.length) {
          const code = raw.charCodeAt(end)
          if (code >= 0x40 && code <= 0x7e) break
          end += 1
        }
        if (end >= raw.length) break // 半截序列：丢掉（净化器已经保证只剩完整的）
        const final = raw[end] 
        const body = raw.slice(i + 2, end)
        if (final === 'm') {
          const params = body
            .split(';')
            .map((piece) => (piece === '' ? 0 : Number.parseInt(piece, 10)))
            .filter((n) => Number.isFinite(n))
          applySgr(style, params)
        } else if (final === 'K') {
          // EL（擦行）：0/缺省 = 光标到行尾；1 = 行首到光标；2 = **整行**（光标不动——真终端如此，
          // 所以 `ESC[2K` 后面常跟一个 `\r`；两个一起才把整行清干净再从头写）。
          const mode = body === '' ? 0 : Number.parseInt(body, 10)
          if (mode === 0) cells.length = Math.min(cells.length, col)
          if (mode === 1) for (let c = 0; c < Math.min(col, cells.length); c += 1) cells[c] = { ch: ' ', style: { ...style } }
          if (mode === 2) cells.length = 0
        }
        i = end + 1
        continue
      }
      // 非 CSI 的转义（OSC 之类）：净化器已摘，这里再兜一层
      i += 2
      continue
    }
    if (ch === '\r') { col = 0; i += 1; continue }
    if (ch === '\b') { col = Math.max(0, col - 1); i += 1; continue }
    if (ch === '\x07') { i += 1; continue }
    put(ch)
    i += 1
  }
  return cells
}

/** 格子 → 段（相邻同态合并；行尾空白丢掉——被擦掉的部分不该撑出空白）。 */
export function spansOf(cells        )           {
  const spans             = []
  let last = cells.length - 1
  while (last >= 0 && (cells[last] === undefined || (cells[last] .ch === ' ' || cells[last] .ch === ''))) last -= 1
  for (let i = 0; i <= last; i += 1) {
    const cell = cells[i]
    if (cell === undefined) continue
    if (cell.ch === '') continue // 宽字符的第二格
    const style = resolveStyle(cell.style)
    const prev = spans[spans.length - 1]
    if (prev !== undefined && sameStyle(prev.style, style)) prev.text += cell.ch
    else spans.push({ text: cell.ch, style })
  }
  return spans
}

/** 反显在此处落地（交换前景/背景），与 dsh 交给 anser 做的事一致。 */
export function resolveStyle(style           )            {
  const out            = { ...style }
  for (const key of Object.keys(out)                       ) {
    if (out[key] === undefined || out[key] === false || out[key] === '') delete out[key]
  }
  if (out.reverse === true) {
    const fg = out.fg
    const bg = out.bg
    delete out.reverse
    // 反显 = 交换：只有一个色时，它去背景，前景回到默认墨色（**不是**原样留着——那就没交换）
    if (fg !== undefined) out.bg = fg
    if (bg !== undefined) out.fg = bg
    else delete out.fg
    if (fg === undefined && bg === undefined) { out.bg = 'var(--daluo-alias-label-primary)'; out.fg = 'var(--daluo-alias-bg-base)' }
  }
  return out
}

export function sameStyle(a           , b           )          {
  const keys                      = ['fg', 'bg', 'bold', 'dim', 'italic', 'underline', 'strike', 'hidden']
  return keys.every((key) => a[key] === b[key])
}

/** 字符占几列（中日韩/全角/emoji = 2）：只用于光标列算术。 */
export function isWide(ch        )          {
  const code = ch.codePointAt(0)
  if (code === undefined || code < 0x1100) return false
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}\uff01-\uff60\u3000-\u303e]/u.test(ch)
}

/**
 * 终端文本 → 行数组（每行是一串带状态的段）。**纯函数**：判据拿真终端吐的字节跑。
 * 换行切行；行内的 `\r`/`\b`/`ESC[K` 由 {@link replayLine} 重放（进度条靠它）。
 */
export function ansiLines(text        )             {
  return text.split('\n').map((line) => spansOf(replayLine(line)))
}

/** 一段文本里有没有 SGR（页面据此跳过整段的分段开销）。 */
export function hasSgr(text        )          {
  return text.indexOf('\x1b[') >= 0
}
