/**
 * TUI 按键解析（自研零依赖，raw mode 字节流 → 按键事件）。
 * v1 覆盖：字符（含多字节 utf8，如中文）、Enter、Backspace、Ctrl+C。
 * 多字节用「按 UTF-8 长度切 + 解码校验」，不足则留缓冲等下一段。
 */
export type TuiKey =
  | { type: 'char'; char: string }
  | { type: 'enter' }
  | { type: 'backspace' }
  | { type: 'ctrl-c' }
  | { type: 'ignore' }

/** utf8 单字符字节长（据首字节）。 */
function utf8Len(b: number): number {
  if (b < 0x80) return 1
  if (b < 0xe0) return 2
  if (b < 0xf0) return 3
  return 4
}

export class KeyParser {
  private tail = Buffer.alloc(0)
  private decoder = new TextDecoder('utf-8')

  feed(buf: Buffer): TuiKey[] {
    this.tail = Buffer.concat([this.tail, buf])
    const events: TuiKey[] = []
    let i = 0
    while (i < this.tail.length) {
      const b = this.tail[i]!
      if (b === 3) {
        events.push({ type: 'ctrl-c' })
        i += 1
        continue
      }
      if (b === 13 || b === 10) {
        events.push({ type: 'enter' })
        i += 1
        continue
      }
      if (b === 8 || b === 127) {
        events.push({ type: 'backspace' })
        i += 1
        continue
      }
      // 控制/功能键序列（ESC [ / ESC O 等）→ v1 忽略
      if (b === 27) {
        events.push({ type: 'ignore' })
        i += 1
        continue
      }
      const len = utf8Len(b)
      if (this.tail.length - i < len) break // 等完整多字节
      const bytes = this.tail.subarray(i, i + len)
      const decoded = this.decoder.decode(bytes)
      if (decoded.length === 1 && decoded !== '�') {
        events.push({ type: 'char', char: decoded })
        i += len
      } else {
        events.push({ type: 'ignore' })
        i += 1
      }
    }
    this.tail = this.tail.subarray(i)
    return events
  }
}
