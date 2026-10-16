import { describe, expect, it } from 'vitest'

import {
  backspace, clearEditor, deleteForward, deleteToLineEnd, deleteToLineStart, deleteWordBefore, EDITOR_UNDO_MAX,
  editorEmpty, editorFromText, editorText, emptyEditor, expandPastes, insertNewline, insertPaste, insertText,
  moveDown, moveLeft, moveLineEnd, moveLineStart, moveRight, moveUp, PASTE_FOLD_CHARS, PASTE_FOLD_LINES, redo,
  replaceText, undo,
  type EditorState,
} from '../src/tui/editor.ts'

/** 连续施加算子（测试里读起来像用户在按键）。 */
function run(s: EditorState, ...ops: Array<(x: EditorState) => EditorState | null>): EditorState {
  let cur = s
  for (const op of ops) {
    const next = op(cur)
    if (next === null) break
    cur = next
  }
  return cur
}

describe('TUI 输入区编辑器（editor，spec/tui.md 刀8）', () => {
  it('emptyEditor/editorEmpty：空输入恒为单空行，光标在 (0,0)', () => {
    const s = emptyEditor()
    expect(s.lines).toEqual([''])
    expect(s.row).toBe(0)
    expect(s.col).toBe(0)
    expect(editorEmpty(s)).toBe(true)
    expect(editorEmpty(insertText(s, 'a'))).toBe(false)
  })

  it('insertText：插入落在光标处（不是行尾），多字符文本游标随之后移', () => {
    let s = emptyEditor()
    s = insertText(s, 'abcd')
    expect(editorText(s)).toBe('abcd')
    expect(s.col).toBe(4)
    s = run(s, moveLeft, moveLeft) // 光标移到 c|d
    s = insertText(s, 'XY')
    expect(editorText(s)).toBe('abXYcd')
    expect(s.col).toBe(4)
  })

  it('insertText：文本含 `\\n` 时分裂多行；`\\r\\n`/`\\r` 先归一成 `\\n`（终端粘贴带 CR）', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'a\r\nb\rc\nd'))
    expect(editorText(s)).toBe('a\nb\nc\nd')
    expect(s.lines).toEqual(['a', 'b', 'c', 'd'])
    expect(s.row).toBe(3) // 光标停在末行
    expect(s.col).toBe(1)
  })

  it('insertText：多行插入切在光标中间——光标前半接首段、后半接末段', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'Xend'), moveLineStart, (x) => insertText(x, 'A\nB'))
    // 原行 'Xend'，光标归行首 → 插入 'A\nB' ⇒ 'A' / 'BXend'
    expect(s.lines).toEqual(['A', 'BXend'])
    expect(s.row).toBe(1)
    expect(s.col).toBe(1)
  })

  it('insertNewline：就是插入一个 `\\n`（用户主动换行）', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'ab'), insertNewline, (x) => insertText(x, 'cd'))
    expect(s.lines).toEqual(['ab', 'cd'])
    expect(s.row).toBe(1)
  })

  it('insertPaste：阈值内（行数 ≤ 5 且字符 ≤ 1000）原样插入，不折叠、不留占位符', () => {
    const small = 'l1\nl2\nl3'
    const s = insertPaste(emptyEditor(), small)
    expect(editorText(s)).toBe(small)
    expect(s.pastes.size).toBe(0)
    expect(expandPastes(s)).toBe(small)
  })

  it('insertPaste：行数超限即折叠成原子占位符，expandPastes 能还原原文（往返一致）', () => {
    const big = Array.from({ length: PASTE_FOLD_LINES + 3 }, (_, i) => `第${i}行`).join('\n')
    const s = insertPaste(emptyEditor(), big)
    expect(editorText(s)).toBe(`[粘贴 #1 +${PASTE_FOLD_LINES + 3} 行]`)
    expect(s.pastes.size).toBe(1)
    expect(expandPastes(s)).toBe(big) // 提交时还原
  })

  it('insertPaste：字符数超限（行数没超）也折叠——两个判据是「任一超限」', () => {
    const long = 'x'.repeat(PASTE_FOLD_CHARS + 1)
    const s = insertPaste(emptyEditor(), long)
    expect(editorText(s)).toBe('[粘贴 #1 +1 行]')
    expect(expandPastes(s)).toBe(long)
  })

  it('insertPaste：多次折叠编号递增，互不覆盖', () => {
    const a = 'a'.repeat(PASTE_FOLD_CHARS + 1)
    const b = 'b'.repeat(PASTE_FOLD_CHARS + 1)
    let s = insertPaste(emptyEditor(), a)
    s = insertText(s, ' ')
    s = insertPaste(s, b)
    expect(expandPastes(s)).toBe(`${a} ${b}`)
  })

  it('粘贴不触发提交：含 `\\n` 的粘贴只进编辑器，编辑器里就是多行文本', () => {
    const s = insertPaste(emptyEditor(), 'echo 1\necho 2')
    expect(s.lines).toEqual(['echo 1', 'echo 2'])
    expect(editorEmpty(s)).toBe(false)
  })

  it('backspace：普通位置删一列（列按 UTF-16 code unit 计）', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'abc'), backspace)
    expect(editorText(s)).toBe('ab')
    expect(s.col).toBe(2)
  })

  it('backspace：行首并入上一行（光标落到接缝处）', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'ab\ncd'), moveLineStart, backspace)
    expect(s.lines).toEqual(['abcd'])
    expect(s.row).toBe(0)
    expect(s.col).toBe(2)
  })

  it('backspace：首行行首无操作（不越界）', () => {
    const s0 = run(emptyEditor(), moveLineStart, backspace)
    expect(editorText(s0)).toBe('')
    expect(s0.past).toHaveLength(0)
  })

  it('backspace：紧挨折叠占位符时整块删（否则展开会静默丢内容）', () => {
    const big = 'x'.repeat(PASTE_FOLD_CHARS + 1)
    const s = run(insertPaste(emptyEditor(), big), backspace)
    expect(editorText(s)).toBe('') // 占位符整块消失，不留 `[粘贴 #1 +1 行`
    expect(expandPastes(s)).toBe('')
  })

  it('deleteForward：普通位置前向删一列', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'abc'), moveLineStart, deleteForward)
    expect(editorText(s)).toBe('bc')
    expect(s.col).toBe(0)
  })

  it('deleteForward：行尾并入下一行；末行行尾无操作', () => {
    // editorFromText 光标在**末行**——先 moveUp 到首行行尾，才谈得上「并入下一行」。
    const s = run(editorFromText('ab\ncd'), moveUp, moveLineEnd, deleteForward)
    expect(s.lines).toEqual(['abcd'])
    expect(s.row).toBe(0)
    expect(s.col).toBe(2)
    const atEnd = run(editorFromText('ab'), moveLineEnd, deleteForward)
    expect(editorText(atEnd)).toBe('ab') // 末行行尾无处可并
  })

  it('deleteForward：正对折叠占位符起点时整块删', () => {
    const big = 'x'.repeat(PASTE_FOLD_CHARS + 1)
    const s = run(insertPaste(emptyEditor(), big), moveLineStart, deleteForward)
    expect(editorText(s)).toBe('')
  })

  it('←→：行首回上一行行尾、行尾去下一行行首（跨行可穿越）', () => {
    const s = editorFromText('ab\ncd')
    expect(s.row).toBe(1)
    expect(s.col).toBe(2)
    const back = run(s, moveLeft, moveLeft, moveLeft) // c 前 → 行首 → 上一行行尾
    expect(back.row).toBe(0)
    expect(back.col).toBe(2)
    const fwd = run(back, moveRight, moveRight) // 行尾 → 下一行行首 → d 前
    expect(fwd.row).toBe(1)
    expect(fwd.col).toBe(1)
  })

  it('←→：文件头无操作（不越界）', () => {
    const s = run(editorFromText('ab'), moveLineStart, moveLeft)
    expect(s.row).toBe(0)
    expect(s.col).toBe(0)
    const e = run(editorFromText('ab'), moveLineEnd, moveRight)
    expect(e.row).toBe(0)
    expect(e.col).toBe(2)
  })

  it('↑↓：光标先走行（列 clamp 到该行长度）；已在首/末行返回 null ⇒ 调用方去翻历史', () => {
    const s = editorFromText('abcdef\nx') // 光标在末行 (1,1)
    const up = moveUp(s)
    expect(up).not.toBeNull()
    expect(up?.row).toBe(0)
    expect(up?.col).toBe(1) // 上行长 6，列 1 原样
    // 上移遇到更短的行 ⇒ 列 clamp 到该行长度（这里是 'x' 的 1）
    const clamped = moveUp({ ...editorFromText('x\nabcdef'), col: 5 })
    expect(clamped?.row).toBe(0)
    expect(clamped?.col).toBe(1)
    expect(moveUp(editorFromText('only'))).toBeNull() // 首行 ⇒ null
    expect(moveDown(editorFromText('only'))).toBeNull() // 末行 ⇒ null
    // 下移同样 clamp：从首行 (0,5) 下去，末行 'x' 只有 1 列
    const down = moveDown({ ...editorFromText('abcdef\nx'), row: 0, col: 5 })
    expect(down?.row).toBe(1)
    expect(down?.col).toBe(1)
  })

  it('Ctrl+A/Ctrl+E：行首/行尾（已在位时返回同一对象，不白压撤销栈）', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'abc'))
    const home = moveLineStart(s)
    expect(home.col).toBe(0)
    expect(moveLineStart(home)).toBe(home)
    const end = moveLineEnd(home)
    expect(end.col).toBe(3)
    expect(moveLineEnd(end)).toBe(end)
  })

  it('Ctrl+K：删到行尾；已在行尾则删掉换行（并下一行）', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'abcd'), moveLeft, moveLeft, deleteToLineEnd)
    expect(editorText(s)).toBe('ab')
    expect(s.col).toBe(2) // 光标不动
    const joined = run(editorFromText('ab\ncd'), moveUp, moveLineEnd, deleteToLineEnd)
    expect(joined.lines).toEqual(['abcd'])
    expect(joined.col).toBe(2)
  })

  it('Ctrl+U：删到行首；已在行首则并上一行', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'abcd'), moveLeft, moveLeft, deleteToLineStart)
    expect(editorText(s)).toBe('cd')
    expect(s.col).toBe(0)
    const joined = run(editorFromText('ab\ncd'), moveLineStart, deleteToLineStart)
    expect(joined.lines).toEqual(['abcd'])
    expect(joined.col).toBe(2)
  })

  it('Ctrl+W：删光标前一个词（先吃空白再吃词），跨不过行首时退化为并上一行', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'foo bar  '), deleteWordBefore)
    expect(editorText(s)).toBe('foo ')
    const s2 = run(emptyEditor(), (x) => insertText(x, 'foo bar'), deleteWordBefore)
    expect(editorText(s2)).toBe('foo ')
    const s3 = run(editorFromText('ab\ncd'), moveLineStart, deleteWordBefore)
    expect(s3.lines).toEqual(['abcd'])
  })

  it('clearEditor：整段清空回到空态；本就为空则返回同一对象', () => {
    const s = run(emptyEditor(), (x) => insertText(x, 'a\nb'))
    expect(editorEmpty(clearEditor(s))).toBe(true)
    const empty = emptyEditor()
    expect(clearEditor(empty)).toBe(empty)
  })

  it('undo/redo：撤销回上一步、重做再前进；改内容会清空重做栈', () => {
    let s = run(emptyEditor(), (x) => insertText(x, 'a'), (x) => insertText(x, 'b'), (x) => insertText(x, 'c'))
    expect(editorText(s)).toBe('abc')
    s = undo(s)
    expect(editorText(s)).toBe('ab')
    s = undo(s)
    expect(editorText(s)).toBe('a')
    s = redo(s)
    expect(editorText(s)).toBe('ab')
    s = insertText(s, 'Z') // 新输入 ⇒ 重做栈清空
    expect(editorText(s)).toBe('abZ')
    expect(s.future).toHaveLength(0)
    expect(redo(s)).toBe(s) // 无重做可取 ⇒ 原样返回
  })

  it('undo：连撤到空后仍无操作（不越界）；撤销栈深度封顶 50 步', () => {
    let s = emptyEditor()
    for (let i = 0; i < EDITOR_UNDO_MAX + 20; i++) s = insertText(s, 'x')
    expect(editorText(s)).toBe('x'.repeat(EDITOR_UNDO_MAX + 20))
    expect(s.past.length).toBeLessThanOrEqual(EDITOR_UNDO_MAX)
    for (let i = 0; i < EDITOR_UNDO_MAX + 5; i++) s = undo(s)
    const drained = undo(s)
    expect(drained).toBe(s) // 栈空 ⇒ 返回同一对象
  })

  it('undo/redo：折叠块表不参与撤销（快照只存编辑面），展开仍能命中原文', () => {
    const big = 'y'.repeat(PASTE_FOLD_CHARS + 1)
    let s = insertPaste(emptyEditor(), big)
    const token = editorText(s)
    s = run(s, (x) => insertText(x, 'after'))
    s = undo(s)
    expect(editorText(s)).toBe(token)
    expect(expandPastes(s)).toBe(big)
  })

  it('editorFromText：CRLF 归一 + 光标置末尾；空串等价空态', () => {
    const s = editorFromText('a\r\nb')
    expect(s.lines).toEqual(['a', 'b'])
    expect(s.row).toBe(1)
    expect(s.col).toBe(1)
    expect(editorText(editorFromText(''))).toBe('')
    expect(editorEmpty(editorFromText(''))).toBe(true)
  })

  it('replaceText：整份换掉、光标落末尾、CRLF 归一（刀22 外部编辑器采纳结果用）', () => {
    const s = replaceText(editorFromText('旧的'), 'a\r\nb\n')
    expect(editorText(s)).toBe('a\nb\n')
    expect([s.row, s.col]).toEqual([2, 0])
  })

  it('★ replaceText 保留撤销栈：Ctrl+Z 能回到「外部编辑器改之前」那份草稿（刀22）', () => {
    const 改前 = editorFromText('改前的草稿')
    const 改后 = replaceText(改前, '编辑器里写的')
    expect(editorText(undo(改后))).toBe('改前的草稿')
    expect(undo(改后).future).toHaveLength(1) // 可重做回去
  })

  it('★ replaceText 不动折叠块表：撤销回到带占位符的那份草稿，展开仍命中原文（刀22）', () => {
    const big = 'z'.repeat(PASTE_FOLD_CHARS + 1)
    const 带折叠块 = insertPaste(emptyEditor(), big)
    const token = editorText(带折叠块)
    const 改后 = replaceText(带折叠块, '短了很多')
    const 回到 = undo(改后)
    expect(editorText(回到)).toBe(token)
    expect(expandPastes(回到)).toBe(big) // 表原样留着 ⇒ 占位符还能展开（清了就只剩字面 token）
  })

  it('算子不可变性：入参不被就地改写（React setState 依赖这一点）', () => {
    const before = editorFromText('ab\ncd')
    const snapshot = JSON.stringify({ lines: before.lines, row: before.row, col: before.col })
    run(before, (x) => insertText(x, 'Z'), backspace, moveUp, deleteToLineEnd, undo)
    expect(JSON.stringify({ lines: before.lines, row: before.row, col: before.col })).toBe(snapshot)
  })
})
