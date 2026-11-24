/**
 * 「打开文件并定位行」的纯逻辑（GitHub issue #89 的 Web 部分）。
 *
 * **背景**：右栏文件树/预览早就有，但只有人能点开：模型在回复里说「看 `packages/x.ts:120`」时用户要
 * 自己在树里找；预览也只能从第 1 行起翻。旧 vanilla Web（`598717c9` 之前）曾有「工具行『看文件』胶囊 +
 * 目标行高亮」这套（`spec/web-ui-history.md` 的旧实现记录），dsh 源码重写时丢了——这里按同一纪律补回：
 * **只认结构化字段、不从正文猜路径**（把 `cat /etc/passwd` 那种正文当路径就是另一类事故）。
 */

export interface 打开目标 {
  /** 工具入参里给的路径（可能是绝对路径；打开前再按工作区根归一）。 */
  readonly path: string
  /** 1-based 行号；0 = 只说文件、不带行。 */
  readonly line: number
}

/**
 * 工具入参 → 打开目标：认 `path` / `file_path` / `notebook_path` / `filePath` 与
 * `line` / `start_line` / `startLine` / `offset`（结构化字段），取不到 → `null`（不假装有）。
 * 行号只收正整数（小数向下取整）；缺失/非法 → `line: 0`（只打开文件）。
 */
export function pathOfInput(input: unknown): 打开目标 | null {
  const d = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  let path: string | null = null
  for (const key of ['path', 'file_path', 'notebook_path', 'filePath']) {
    const value = d[key]
    if (typeof value === 'string' && value !== '') {
      path = value
      break
    }
  }
  if (path === null) return null
  let line = 0
  for (const key of ['line', 'start_line', 'startLine', 'offset']) {
    const value = d[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      line = Math.floor(value)
      break
    }
  }
  return { path, line }
}

/**
 * 绝对路径 → 工作区相对（`/file?path=` 收的是相对路径）。
 * 不在工作区内原样返回——让服务端的路径门去拒（这里不做第二套判定）。
 */
export function relToRoot(path: string, root: string): string {
  const r = String(root ?? '')
  const p = String(path ?? '')
  if (r === '' || !p.startsWith(r)) return p
  return p.slice(r.length).replace(/^[/\\]+/, '')
}

/** 首次加载窗口的起始行（1-based）：目标行往前留 1/4 页，保证目标行一定落在这一页里。 */
export function 首个加载窗口(line: number, page: number): number {
  if (!Number.isFinite(line) || line <= 1) return 1
  const 页 = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1
  return Math.max(1, Math.floor(line) - Math.floor(页 / 4))
}

/** 当前已加载窗口 `[offset, offset+lines-1]` 是否包含某行（空窗口恒 false）。 */
export function 窗口包含行(offset: number, lines: number, line: number): boolean {
  if (!Number.isFinite(offset) || !Number.isFinite(lines) || !Number.isFinite(line)) return false
  if (lines <= 0) return false
  return line >= offset && line <= offset + lines - 1
}
