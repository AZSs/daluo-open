/**
 * TUI 输入区编辑器（spec/tui.md 刀8）：**纯状态机** —— 多行 + 光标 + 按行/按词编辑 + 粘贴折叠 + 撤销。
 *
 * 为什么自研：同类 TUI **全部**有多行编辑与光标移动（`wave-agent` `inputReducer.ts`、
 * `claudecode` `useTextInput.ts`、`dsh-TUI` `keymap.ts`、`opencode` `keybind.ts`、`codex` `keymap.rs`），
 * 而 `ink-text-input` 是单行且无光标移动键。这里只做状态，渲染交给 `app.ts`（真光标见刀8 备注）。
 *
 * 两条不变量（照抄上游、也照抄它们的坑）：
 * 1. **粘贴不触发提交**：终端的粘贴是「一次性一大段 input」（还可能跨 chunk 分片），
 *    末尾常带 `\r`。`insertPaste` 只把 `\r\n?` 归一成 `\n` 后当普通文本插入，**绝不**把它当 Enter
 *    （`wave-agent` `bracketedPaste.ts:62-161`、`codex` `chat_composer.rs:164-200`）。
 * 2. **长粘贴折叠成原子占位符**：超过阈值折成 `[粘贴 #N +M 行]`，提交时 `expandPastes` 展开回原文
 *    （`claudecode` `inputPaste.ts:20-90`、`codex` `chat_composer.rs:364`）。退格遇到占位符**整块删**，
 *    否则会留下半个占位符、展开时静默丢内容。
 */
/** 折叠阈值与撤销深度（借上游常量）：行数或字符数任一超限即折叠；撤销栈 50 步（claudecode 同值）。 */
export const PASTE_FOLD_LINES = 5
export const PASTE_FOLD_CHARS = 1000
export const EDITOR_UNDO_MAX = 50

/** 输入区最多显示几行（超出则绕光标开窗）：防止长草稿把消息区挤没。 */
export const EDITOR_MAX_ROWS = 8

/** 折叠占位符（原子 token）：`[粘贴 #1 +42 行]`。 */
const PLACEHOLDER_RE = /\[粘贴 #\d+ \+\d+ 行\]/
const PLACEHOLDER_AT_END_RE = /\[粘贴 #\d+ \+\d+ 行\]$/

/**
 * 图片占位符（刀72，也是原子 token）：`[图片 #1 800×600 PNG 12 KB]`。
 *
 * 为什么也做成 `[粘贴]` 那种原子 token 而不是「另外画一个附件区」：输入区只有一条编辑线，
 * 图是**这句话的一部分**（`看看这张图 [图片 #1 …] 哪里不对`）——另开一块就得处理两处的光标与
 * 删除次序，而用户心智里它就是一个不可拆的字。与 `dsh-TUI` 的 `[Image #N]` 同一取舍。
 */
const IMAGE_RE = /\[图片 #\d+ [^\]]*\]/
/** 退格/Delete 要整体吞掉的那种 token（粘贴块与图片块都算）。 */
const ATOM_RE = /\[(?:粘贴 #\d+ \+\d+ 行|图片 #\d+ [^\]]*)\]/

/** 编辑器里认出的一张图（字节已在磁盘上——与 `ToolResultImage` 同一条纪律：输入区只记引用）。 */
export interface 编辑区图片 {
  path: string
  mediaType: string
  bytes: number
  width?: number
  height?: number
  /** 写进 token 的那句话（`800×600 PNG 12 KB`），只用于显示。 */
  描述: string
}

/** 撤销栈里的一帧（只存编辑面；折叠块表不参与撤销）。 */
interface Snapshot {
  lines: string[]
  row: number
  col: number
}

export interface EditorState {
  /** 逻辑行，恒 ≥ 1 行（空输入 = `['']`）。 */
  lines: string[]
  /** 光标所在行（0-based）。 */
  row: number
  /** 光标所在列（0-based，按 UTF-16 code unit 计，与 `String.prototype.slice` 同一坐标系）。 */
  col: number
  /** 折叠的粘贴块：占位符 token → 原文。 */
  pastes: Map<string, string>
  /** 下一个折叠块编号。 */
  pasteSeq: number
  /**
   * 图片块：token → 附件引用（刀72）。**不存字节**（字节在磁盘上，提交时才按路径读）。
   * 文本里出现 token 但这里没有绑定 = 历史回填 / 手打的：提交时如实警告，不假装有图。
   */
  images: Map<string, 编辑区图片>
  /** 下一个图片编号。 */
  imageSeq: number
  /** 撤销栈（旧的在前）。 */
  past: Snapshot[]
  /** 重做栈（`undo` 推出的帧）。 */
  future: Snapshot[]
}

export function emptyEditor(): EditorState {
  return { lines: [''], row: 0, col: 0, pastes: new Map(), pasteSeq: 0, images: new Map(), imageSeq: 0, past: [], future: [] }
}

/**
 * 用一段文本 + **扁平偏移**造编辑器（光标落在该偏移处）。`\r\n?` 先归一成 `\n`。
 * 偏移与 `editorCursorOffset` **同一坐标系**（归一化后的文本）——先归一化再定位，
 * 否则 `'a\r\nb'` 这种带 CR 的文本会把光标算到行尾之外（本函数最初就这么错过一次）。
 */
export function editorAt(text: string, offset: number): EditorState {
  const norm = text.replace(/\r\n?/g, '\n')
  const at = Math.max(0, Math.min(offset, norm.length))
  const 前 = norm.slice(0, at)
  return {
    ...emptyEditor(),
    lines: norm.split('\n'),
    row: 前.split('\n').length - 1,
    col: 前.length - (前.lastIndexOf('\n') + 1),
  }
}

/** 用一段文本造一个「光标在末尾」的编辑器（输入历史回填用）。 */
export function editorFromText(text: string): EditorState {
  return editorAt(text, text.replace(/\r\n?/g, '\n').length)
}

/** 光标位置的**扁平偏移**（`@` 提及要在整段文本的坐标系里定位，见 tui/files.ts）。 */
export function editorCursorOffset(s: EditorState): number {
  let n = 0
  for (let i = 0; i < s.row; i++) n += (s.lines[i] ?? '').length + 1 // +1 = 换行
  return n + s.col
}

/** 屏上文本（含折叠占位符）。 */
export function editorText(s: EditorState): string {
  return s.lines.join('\n')
}

/** 提交用：把占位符展开回原文（不在文本里的占位符自然被忽略）。 */
export function expandPastes(s: EditorState): string {
  let out = editorText(s)
  for (const [token, raw] of s.pastes) out = out.split(token).join(raw)
  return out
}

export function editorEmpty(s: EditorState): boolean {
  return s.lines.length === 1 && s.lines[0] === ''
}

/**
 * 输入区可见行窗口（行数超上限时绕光标开窗，保证光标在窗内）。
 * 与编辑语义无关（纯粹是「屏幕就这么高」），但只有编辑态这一个入参——放这儿比放渲染层近。
 */
export function editorWindow(s: EditorState): { start: number; rows: string[] } {
  const total = s.lines.length
  if (total <= EDITOR_MAX_ROWS) return { start: 0, rows: s.lines }
  const start = Math.min(Math.max(0, s.row - EDITOR_MAX_ROWS + 1), total - EDITOR_MAX_ROWS)
  return { start, rows: s.lines.slice(start, start + EDITOR_MAX_ROWS) }
}

function snapshot(s: EditorState): Snapshot {
  return { lines: [...s.lines], row: s.row, col: s.col }
}

/** 所有改内容的算子都经这里：压撤销栈、清重做栈。 */
function commit(s: EditorState, next: { lines: string[]; row: number; col: number }): EditorState {
  const past = [...s.past, snapshot(s)]
  if (past.length > EDITOR_UNDO_MAX) past.shift()
  return { ...s, ...next, past, future: [] }
}

/** 光标所在行内容。 */
function currentLine(s: EditorState): string {
  return s.lines[s.row] ?? ''
}

/**
 * 插入文本（含 `\n` 则分裂成多行）。`\r\n?` 先归一成 `\n`——终端粘贴常带 CR。
 * 注意：**不做 Enter 语义**，`\n` 就是换行符，调用方负责区分「用户按 Enter」与「粘贴带的换行」。
 */
export function insertText(s: EditorState, text: string): EditorState {
  const parts = text.replace(/\r\n?/g, '\n').split('\n')
  const cur = currentLine(s)
  const before = cur.slice(0, s.col)
  const after = cur.slice(s.col)
  if (parts.length === 1) {
    const lines = [...s.lines]
    const head = parts[0] ?? ''
    lines[s.row] = before + head + after
    return commit(s, { lines, row: s.row, col: s.col + head.length })
  }
  const last = parts[parts.length - 1] ?? ''
  const inserted = [before + (parts[0] ?? ''), ...parts.slice(1, -1), last + after]
  const lines = [...s.lines]
  lines.splice(s.row, 1, ...inserted)
  return commit(s, { lines, row: s.row + inserted.length - 1, col: last.length })
}

/** 换行（用户主动按 Ctrl+J / Shift+Enter）。 */
export function insertNewline(s: EditorState): EditorState {
  return insertText(s, '\n')
}

/**
 * 粘贴：短粘贴原样插入；超阈值折叠成原子占位符（提交时展开）。
 * 判据同上游：**行数**或**字符数**任一超限即折叠。
 */
export function insertPaste(s: EditorState, text: string): EditorState {
  const norm = text.replace(/\r\n?/g, '\n')
  const lineCount = norm.split('\n').length
  if (lineCount <= PASTE_FOLD_LINES && norm.length <= PASTE_FOLD_CHARS) return insertText(s, norm)
  const seq = s.pasteSeq + 1
  const token = `[粘贴 #${seq} +${lineCount} 行]`
  const next = insertText(s, token)
  const pastes = new Map(next.pastes)
  pastes.set(token, norm)
  return { ...next, pastes, pasteSeq: seq }
}

/**
 * 插入一张图（刀72）：文本里落一个**原子 token**，`images` 表里落绑定。
 *
 * 返回 token 是给回执用的（「贴上了 `[图片 #1 …]`」）——回执里带原样的 token，用户才能在屏上
 * 对上号：终端里显示不出图，`#1` 与「刚才那张」的对应关系只能靠 token 文本。
 */
export function insertImage(s: EditorState, 图: Omit<编辑区图片, '描述'> & { 描述: string }): { editor: EditorState; token: string } {
  const seq = s.imageSeq + 1
  const token = `[图片 #${seq} ${图.描述}]`
  const next = insertText(s, token)
  const images = new Map(next.images)
  images.set(token, { path: 图.path, mediaType: 图.mediaType, bytes: 图.bytes, ...(图.width === undefined ? {} : { width: 图.width }), ...(图.height === undefined ? {} : { height: 图.height }), 描述: 图.描述 })
  return { editor: { ...next, images, imageSeq: seq }, token }
}

export interface 取图结果 {
  /** 真能发的图（token 在文本里、且表里有绑定）。 */
  附件: 编辑区图片[]
  /**
   * 文本里有 token、表里**没有绑定**的那些（历史回填 / 手打出来的）。
   * 提交时据此**如实警告**——否则用户以为图跟着发出去了，模型却只看到一行 `[图片 #1 …]`。
   */
  遗留: string[]
}

/** 提交时把这条草稿里的图取出来（按 token 在文本里出现的先后）。 */
export function 取图片(s: EditorState): 取图结果 {
  const 文本 = editorText(s)
  const 附件: 编辑区图片[] = []
  const 遗留: string[] = []
  const re = new RegExp(IMAGE_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(文本)) !== null) {
    const 图 = s.images.get(m[0])
    if (图 === undefined) {
      if (!遗留.includes(m[0])) 遗留.push(m[0])
      continue
    }
    if (!附件.some((a) => a.path === 图.path)) 附件.push(图)
  }
  return { 附件, 遗留 }
}

/** 退格：行首则并上一行；紧挨折叠占位符则**整块删**。 */
export function backspace(s: EditorState): EditorState {
  if (s.col === 0) {
    if (s.row === 0) return s
    const lines = [...s.lines]
    const prev = lines[s.row - 1] ?? ''
    const cur = lines[s.row] ?? ''
    lines.splice(s.row - 1, 2, prev + cur)
    return commit(s, { lines, row: s.row - 1, col: prev.length })
  }
  const cur = currentLine(s)
  const m = ATOM_RE.exec(cur.slice(0, s.col))
  const del = m ? m[0].length : 1
  const lines = [...s.lines]
  lines[s.row] = cur.slice(0, s.col - del) + cur.slice(s.col)
  return commit(s, { lines, row: s.row, col: s.col - del })
}

/** Delete（前向删除）：行尾则并下一行；紧接折叠占位符则整块删。 */
export function deleteForward(s: EditorState): EditorState {
  const cur = currentLine(s)
  if (s.col >= cur.length) {
    if (s.row >= s.lines.length - 1) return s
    const lines = [...s.lines]
    const nextLine = lines[s.row + 1] ?? ''
    lines.splice(s.row, 2, cur + nextLine)
    return commit(s, { lines, row: s.row, col: cur.length })
  }
  const m = ATOM_RE.exec(cur.slice(s.col))
  const del = m && m.index === 0 ? m[0].length : 1
  const lines = [...s.lines]
  lines[s.row] = cur.slice(0, s.col) + cur.slice(s.col + del)
  return commit(s, { lines, row: s.row, col: s.col })
}

/** 左移一列（行首回上一行行尾）。 */
export function moveLeft(s: EditorState): EditorState {
  if (s.col > 0) return { ...s, col: s.col - 1 }
  if (s.row === 0) return s
  const prev = s.lines[s.row - 1] ?? ''
  return { ...s, row: s.row - 1, col: prev.length }
}

/** 右移一列（行尾去下一行行首）。 */
export function moveRight(s: EditorState): EditorState {
  const cur = currentLine(s)
  if (s.col < cur.length) return { ...s, col: s.col + 1 }
  if (s.row >= s.lines.length - 1) return s
  return { ...s, row: s.row + 1, col: 0 }
}

/** 上移一行（列 clamp 到该行长度）。返回 `null` 表示已在首行 ⇒ 调用方该去翻历史。 */
export function moveUp(s: EditorState): EditorState | null {
  if (s.row === 0) return null
  const row = s.row - 1
  const line = s.lines[row] ?? ''
  return { ...s, row, col: Math.min(s.col, line.length) }
}

/** 下移一行。返回 `null` 表示已在末行 ⇒ 调用方该去翻历史。 */
export function moveDown(s: EditorState): EditorState | null {
  if (s.row >= s.lines.length - 1) return null
  const row = s.row + 1
  const line = s.lines[row] ?? ''
  return { ...s, row, col: Math.min(s.col, line.length) }
}

/** 行首（Ctrl+A）。 */
export function moveLineStart(s: EditorState): EditorState {
  return s.col === 0 ? s : { ...s, col: 0 }
}

/** 行尾（Ctrl+E）。 */
export function moveLineEnd(s: EditorState): EditorState {
  const len = currentLine(s).length
  return s.col === len ? s : { ...s, col: len }
}

/** 删到行首（Ctrl+U）；行首时并上一行（终端的 `Ctrl+U` 都是这个语义）。 */
export function deleteToLineStart(s: EditorState): EditorState {
  if (s.col === 0) return backspace(s)
  const lines = [...s.lines]
  lines[s.row] = currentLine(s).slice(s.col)
  return commit(s, { lines, row: s.row, col: 0 })
}

/** 删到行尾（Ctrl+K）；行尾时删掉换行（并下一行）。 */
export function deleteToLineEnd(s: EditorState): EditorState {
  const cur = currentLine(s)
  if (s.col >= cur.length) return deleteForward(s)
  const lines = [...s.lines]
  lines[s.row] = cur.slice(0, s.col)
  return commit(s, { lines, row: s.row, col: s.col })
}

const WORD_CHAR = /[\p{L}\p{N}_]/u

/** 删光标前一个词（Ctrl+W）：先吃空白，再吃词；两者都没有则删一列。 */
export function deleteWordBefore(s: EditorState): EditorState {
  if (s.col === 0) return backspace(s)
  const cur = currentLine(s)
  let i = s.col
  while (i > 0 && !WORD_CHAR.test(cur[i - 1] ?? '')) i--
  while (i > 0 && WORD_CHAR.test(cur[i - 1] ?? '')) i--
  if (i === s.col) i = s.col - 1
  const lines = [...s.lines]
  lines[s.row] = cur.slice(0, i) + cur.slice(s.col)
  return commit(s, { lines, row: s.row, col: i })
}

/**
 * 整份换掉草稿（刀22：外部编辑器回来时采纳结果），光标落在末尾。
 *
 * **保留撤销栈**：这是一次「用户做的编辑」，`Ctrl+Z` 该能回到换之前那份（同类 `claudecode`
 * 采纳前也先 push 一次撤销缓冲）。**折叠块表原样留着**（不动 `pastes`）：撤销回到的那份草稿里
 * 可能还有占位符，那些 token 的原文还在表里才能展开得出正文。
 */
export function replaceText(s: EditorState, text: string): EditorState {
  const 归一 = text.replace(/\r\n?/g, '\n')
  const 新 = editorAt(归一, 归一.length)
  return commit(s, { lines: 新.lines, row: 新.row, col: 新.col })
}

/**
 * 编辑键映射（刀72 从 `app.ts` 搬来，为的是给图片接线腾出红线下方的空间；顺手把「只改输入区、
 * 语义固定的键」收成一处）。
 *
 * **不收的键**（它们不是纯编辑、留在壳里）：
 * - `Esc`（还要清历史游标）、`Enter`（还要判断 Shift/Alt 换行 vs 提交）、
 * - `Ctrl+U`/`Ctrl+D`（空输入时是滚动半页）、`↑↓`（编辑区内走不动才翻历史）、`Ctrl+S`/`Ctrl+G`（草稿工具）。
 *
 * 返回 `null` = 这一键不归编辑器。
 */
export function 编辑键(input: string, key: { ctrl?: boolean; backspace?: boolean; delete?: boolean; leftArrow?: boolean; rightArrow?: boolean }): ((s: EditorState) => EditorState) | null {
  if (key.backspace) return backspace
  if (key.delete) return deleteForward
  if (key.leftArrow) return moveLeft
  if (key.rightArrow) return moveRight
  // Ctrl+J 换行：Node 把 `\n` 命名为 `enter`（而非 `return`）且 `ctrl=false`，
  // 所以这里只能认序列本身——ink 在非 ctrl 时 `input = keypress.sequence`，即 `'\n'`。
  if (key.ctrl !== true && input === '\n') return insertNewline
  if (key.ctrl !== true) return null
  if (input === 'a') return moveLineStart
  if (input === 'e') return moveLineEnd
  if (input === 'k') return deleteToLineEnd
  if (input === 'w') return deleteWordBefore
  // Ctrl+- 想当撤销：实测 Node 对它 `name=undefined`、`ctrl=false`（只有 0x1f 序列），
  // 所以 ink 给出的 `input` 就是 `'\x1f'` 本身，只能按序列认。
  if (input === 'z' || input === '\x1f') return undo
  if (input === 'y') return redo
  return null
}

/** 整段清空（Esc 双按 / Ctrl+C 空输入）。 */
export function clearEditor(s: EditorState): EditorState {
  if (editorEmpty(s)) return s
  return commit(s, { lines: [''], row: 0, col: 0 })
}

/**
 * 落一次「已算好坐标」的编辑（刀24 给 vim 引擎用）：与上面那些算子走**同一套**撤销栈纪律
 * （压一帧、清重做栈）。为什么开这个口子而不是在 `vim.ts` 里自己拼 `EditorState`：撤销栈是
 * `editor.ts` 的私有账，绕过它写就等于把 `u`/`Ctrl+Z` 弄坏（改完 `u` 回不到改之前）。
 */
export function applyEdit(s: EditorState, next: { lines: string[]; row: number; col: number }): EditorState {
  return commit(s, next)
}

/**
 * 把撤销栈里**从 `since` 起**压成的若干帧并成一帧（刀24：vim 的「一次插入 = 一次 `u`」）。
 *
 * `since` 是「进入插入态时 `past.length`」。这一轮打字压进去的帧都在 `since` 之后，
 * 而 `past[since]` 正是**打字之前**那一帧 ⇒ 只留到它为止，一次 `u` 就回到起点。
 * 期间用户若按过 `Ctrl+Z`（既有键，会减少栈深），`since` 可能已越界 —— 那种情况原样返回（不硬改）。
 */
export function squashUndo(s: EditorState, since: number): EditorState {
  if (since < 0 || since >= s.past.length) return s
  return { ...s, past: s.past.slice(0, since + 1) }
}

/** 撤销（Ctrl+Z / Ctrl+-）：把当前帧推入重做栈，弹出撤销栈。 */
export function undo(s: EditorState): EditorState {
  const prev = s.past[s.past.length - 1]
  if (prev === undefined) return s
  return {
    ...s,
    lines: [...prev.lines],
    row: prev.row,
    col: prev.col,
    past: s.past.slice(0, -1),
    future: [...s.future, snapshot(s)],
  }
}

/** 重做。 */
export function redo(s: EditorState): EditorState {
  const next = s.future[s.future.length - 1]
  if (next === undefined) return s
  return {
    ...s,
    lines: [...next.lines],
    row: next.row,
    col: next.col,
    past: [...s.past, snapshot(s)],
    future: s.future.slice(0, -1),
  }
}
