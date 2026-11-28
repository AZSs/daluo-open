/**
 * 右栏 dock 的纯逻辑：面板宽度夹取、文件分类、补丁解析、轻量着色、终端状态文案。
 *
 * 放在这里而不是组件里，是为了能单测（宽度的越界/坏值、diff 双列行号、着色边界这些
 * 都是纯函数就能钉住的；组件只负责把结果画出来）。
 */
import type { TerminalStatus } from './api.ts'

/** 面板宽度上下限与缺省（`spec/web-ui.md` 模块 10：拖拽 280–640，缺省 420）。 */
export const 面板最小宽 = 280
export const 面板最大宽 = 640
export const 面板默认宽 = 420

/** 宽度夹取：坏值/空值一律走缺省（不猜用户想要多宽），越界夹到边界。 */
export function 夹取宽(value: unknown): number {
  if (value === null || value === undefined || value === '') return 面板默认宽
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 面板默认宽
  return Math.min(面板最大宽, Math.max(面板最小宽, Math.round(n)))
}

export type 面板tab = 'files' | 'term' | 'diff'
export const 面板宽键 = 'daluo.dock.width'
export const 面板tab键 = 'daluo.dock.tab'

/** 最小 Storage 形状（测试可注入假对象；浏览器里就是 localStorage）。 */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const 浏览器storage = (): StorageLike | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** 读记忆宽度：没存/坏值/读不到都走缺省（隐私模式里 localStorage 会抛，不许把面板带崩）。 */
export function 读取面板宽(storage: StorageLike | null = 浏览器storage()): number {
  if (storage === null) return 面板默认宽
  try {
    return 夹取宽(storage.getItem(面板宽键))
  } catch {
    return 面板默认宽
  }
}

/** 写记忆宽度：先夹取再存；写失败只影响「下次打开记不记得」，返回最终宽度。 */
export function 保存面板宽(storage: StorageLike | null = 浏览器storage(), width?: unknown): number {
  const value = width === undefined ? 面板默认宽 : 夹取宽(width)
  if (storage === null) return value
  try {
    storage.setItem(面板宽键, String(value))
  } catch {
    /* 配额满/隐私模式：记不住就记不住，不影响本次 */
  }
  return value
}

/** 读上次的 tab（收起 rail 展开时回到上次看的那页）；只认三个 tab，其余回文件。 */
export function 读取面板tab(storage: StorageLike | null = 浏览器storage()): 面板tab {
  if (storage === null) return 'files'
  try {
    const raw = storage.getItem(面板tab键)
    return raw === 'term' || raw === 'diff' ? raw : 'files'
  } catch {
    return 'files'
  }
}

export function 保存面板tab(storage: StorageLike | null = 浏览器storage(), tab: 面板tab): 面板tab {
  if (storage !== null) {
    try {
      storage.setItem(面板tab键, tab)
    } catch {
      /* 同上：记不住不影响本次 */
    }
  }
  return tab
}

export type 文本类型 = 'image' | 'pdf' | 'markdown' | 'code' | 'text' | 'binary'

const 图片扩展名 = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic'])
const 代码扩展名 = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'swift', 'php', 'lua', 'sh', 'bash', 'zsh',
  'fish', 'ps1', 'sql', 'yaml', 'yml', 'toml', 'ini', 'xml', 'gradle', 'dockerfile', 'makefile', 'cmake', 'proto',
])
const 文本扩展名 = new Set(['txt', 'log', 'csv', 'tsv', 'env', 'lock', 'gitignore', 'editorconfig', 'patch', 'diff', 'license'])
const 二进制扩展名 = new Set([
  'wasm', 'zip', 'gz', 'tgz', 'tar', 'bz2', 'xz', '7z', 'rar', 'jar', 'exe', 'dll', 'so', 'dylib', 'o', 'a',
  'class', 'pyc', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'mov', 'avi', 'webm', 'wav', 'flac', 'docx',
  'xlsx', 'pptx', 'doc', 'xls', 'ppt',
])

/** 按扩展名（或特殊无扩展名）分类：预览走哪条路由此决定。未知扩展名当纯文本（能读就读，读失败页面报错）。 */
export function 文件类型(path: string): 文本类型 {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  const ext = (dot > 0 ? name.slice(dot + 1) : name).toLowerCase()
  if (图片扩展名.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'markdown'
  if (代码扩展名.has(ext)) return 'code'
  if (文本扩展名.has(ext) || name === 'LICENSE' || name === 'Makefile' || name === 'Dockerfile') return 'text'
  if (二进制扩展名.has(ext)) return 'binary'
  return 'text'
}

/** 文本类（代码/Markdown/纯文本）能按 `/file` 读；图片走字节端点；二进制如实说不支持。 */
export function 可否文本预览(type: 文本类型): boolean {
  return type === 'code' || type === 'markdown' || type === 'text'
}

/** Office/老格式的扩展名 → 边界卡上的大写标签；不是办公文档回 null。 */
const 办公文档扩展名: Readonly<Record<string, string>> = {
  docx: 'DOCX', doc: 'DOC', xlsx: 'XLSX', xls: 'XLS', pptx: 'PPTX', ppt: 'PPT',
}
export function 办公文档标签(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  return 办公文档扩展名[name.slice(dot + 1).toLowerCase()] ?? null
}

/** 路径拆成「目录 + 文件名」（面包屑里目录暗、文件名亮）。 */
export function 拆分路径(path: string): { dir: string; name: string } {
  const at = path.lastIndexOf('/')
  return at < 0 ? { dir: '', name: path } : { dir: path.slice(0, at), name: path.slice(at + 1) }
}

/** 字节数 → 人话（预览头/文件树用）。 */
export function 格式化字节(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '—'
  if (size < 1024) return `${String(Math.round(size))} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export interface 补丁行 {
  readonly kind: 'add' | 'del' | 'ctx' | 'hunk' | 'meta'
  /** 旧文件行号（新增行没有）。 */
  readonly oldLine: number | null
  /** 新文件行号（删除行没有）。 */
  readonly newLine: number | null
  readonly text: string
}

/** 解析 unified diff：双列行号、hunk 头、文件头/`\ No newline` 归 meta（测试钉住逐行值）。 */
export function 解析补丁(diff: string): { 行: 补丁行[]; 增: number; 删: number } {
  if (diff === '') return { 行: [], 增: 0, 删: 0 }
  const 行: 补丁行[] = []
  let oldLine = 0
  let newLine = 0
  let 增 = 0
  let 删 = 0
  for (const raw of diff.split('\n')) {
    // **文件头先判**：`+++ b/x` / `--- a/x` 也是 +/- 开头，先当增删行会把补丁头算进行数（真 bug）
    if (raw.startsWith('diff --git') || raw.startsWith('index ') || raw.startsWith('--- ') || raw.startsWith('+++ ') || raw.startsWith('\\')) {
      行.push({ kind: 'meta', oldLine: null, newLine: null, text: raw })
      continue
    }
    if (raw.startsWith('@@')) {
      const m = /-(\d+)(?:,\d+)? \+(\d+)(?:,\d+)?/.exec(raw)
      if (m !== null) {
        oldLine = Number(m[1])
        newLine = Number(m[2])
      }
      const 正文 = raw.slice(raw.indexOf('@@', 2) + 2).trim()
      行.push({ kind: 'hunk', oldLine: null, newLine: null, text: `@@ ${正文}` })
      continue
    }
    if (raw.startsWith('+')) {
      行.push({ kind: 'add', oldLine: null, newLine, text: raw.slice(1) })
      newLine += 1
      增 += 1
      continue
    }
    if (raw.startsWith('-')) {
      行.push({ kind: 'del', oldLine, newLine: null, text: raw.slice(1) })
      oldLine += 1
      删 += 1
      continue
    }
    if (raw.startsWith(' ')) {
      行.push({ kind: 'ctx', oldLine, newLine, text: raw.slice(1) })
      oldLine += 1
      newLine += 1
      continue
    }
    // 文件头（diff --git / index / --- / +++）与 `\ No newline at end of file`：不进内容列
    行.push({ kind: 'meta', oldLine: null, newLine: null, text: raw })
  }
  return { 行, 增, 删 }
}

export interface 着色段 {
  readonly cls: 'k' | 's' | 'c' | 'n' | ''
  readonly text: string
}

const 关键词 = new Set<string>([
  'import', 'from', 'export', 'const', 'let', 'var', 'type', 'interface', 'function', 'return', 'if', 'else', 'new',
  'async', 'await', 'readonly', 'true', 'false', 'undefined', 'null', 'for', 'of', 'in', 'as', 'void', 'class',
  'extends', 'implements', 'default', 'this', 'typeof', 'switch', 'case', 'break', 'continue', 'try', 'catch',
  'throw', 'def', 'elif', 'fn', 'pub', 'struct', 'impl', 'match', 'package', 'func', 'defer', 'select', 'range',
  'and', 'or', 'not', 'is', 'with', 'lambda', 'yield', 'pass', 'raise', 'except', 'finally', 'while', 'do', 'end',
])

const 是标识符 = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch)

/**
 * 单行轻量着色：返回「段」由渲染层拼 `<span class>`（不在纯函数里拼 HTML，转义归 React）。
 * 顺序敏感：先注释/字符串再关键词——否则 `"http://x"` 里的 `//` 会被吞成注释。
 */
export function 语法着色行(line: string): readonly 着色段[] {
  const out: 着色段[] = []
  let plain = ''
  const flush = (): void => {
    if (plain !== '') {
      out.push({ cls: '', text: plain })
      plain = ''
    }
  }
  let i = 0
  while (i < line.length) {
    const ch = line[i] ?? ''
    if (ch === '/' && line[i + 1] === '/') {
      flush()
      out.push({ cls: 'c', text: line.slice(i) })
      return out
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      flush()
      let j = i + 1
      while (j < line.length) {
        const c = line[j] ?? ''
        if (c === '\\' && j + 1 < line.length) {
          j += 2
          continue
        }
        if (c === ch) {
          j += 1
          break
        }
        j += 1
      }
      out.push({ cls: 's', text: line.slice(i, j) })
      i = j
      continue
    }
    if (是标识符(ch) && !/^\d$/.test(ch)) {
      let j = i
      while (j < line.length && 是标识符(line[j] ?? '')) j += 1
      const word = line.slice(i, j)
      flush()
      out.push({ cls: 关键词.has(word) ? 'k' : '', text: word })
      i = j
      continue
    }
    if (/^\d$/.test(ch)) {
      let j = i
      while (j < line.length && /[\d.]/.test(line[j] ?? '')) j += 1
      flush()
      out.push({ cls: 'n', text: line.slice(i, j) })
      i = j
      continue
    }
    plain += ch
    i += 1
  }
  flush()
  const merged: 着色段[] = []
  for (const segment of out) {
    const last = merged[merged.length - 1]
    if (last !== undefined && last.cls === segment.cls) {
      merged[merged.length - 1] = { cls: last.cls, text: last.text + segment.text }
    } else {
      merged.push(segment)
    }
  }
  return merged.length === 0 ? [{ cls: '', text: '' }] : merged
}

/** git 状态字母：worktree 优先于 index；`?` = 未跟踪；重命名归 R。 */
export function 改动字母(file: { readonly index: string; readonly worktree: string }): string {
  const raw = file.worktree.trim() !== '' && file.worktree !== '?' ? file.worktree : file.index
  if (raw === '?') return '?'
  if (raw === 'A') return 'A'
  if (raw === 'D') return 'D'
  if (raw === 'R' || raw === 'C') return 'R'
  if (raw !== '' && raw !== ' ') return 'M'
  return '?'
}

/** 工作区根 + 相对路径 → 绝对路径（根尾斜杠与 root='' 都不产生 `//`）。 */
export function 绝对路径(root: string, rel: string): string {
  if (root === '') return rel
  const base = root.endsWith('/') ? root.slice(0, -1) : root
  return `${base}/${rel}`
}

export interface 文件菜单项 {
  readonly id: 'copy-rel' | 'copy-abs' | 'reveal'
  readonly label: string
  readonly hint: string
}

/** 文件右键菜单（P1）：复制相对路径 / 复制绝对路径 / 在 Finder 里显示。 */
export function 文件菜单项(root: string, path: string): readonly 文件菜单项[] {
  const 项: 文件菜单项[] = [
    { id: 'copy-rel', label: '复制相对路径', hint: path },
    { id: 'copy-abs', label: '复制绝对路径', hint: 绝对路径(root, path) },
  ]
  if (root !== '') 项.push({ id: 'reveal', label: '在 Finder 中显示', hint: 拆分路径(path).name })
  return 项
}

/** 终端状态 → 一行文案（tab 上要短：运行中 / 已退出 0 / 已退出 SIGTERM）。 */
export function 终端状态文本(status: TerminalStatus): string {
  if (status.kind === 'running') return '运行中'
  if (status.exitCode !== null) return `已退出 ${String(status.exitCode)}`
  return `已退出 ${status.signal ?? '未知'}`
}

// ── 模块 10 P2：浮出面板 / dock 分栏 / 终端上下分屏 ─────────────────────────
// 全是纯函数（夹取、记忆读写的坏值回落），组件只负责把结果画出来——和宽度那套同一规矩。

export const 浮出最小宽 = 360
export const 浮出最小高 = 280
export const 浮出缺省宽 = 620
export const 浮出缺省高 = 468
export const 浮出键 = 'daluo.dock.float'
export const 浮出矩形键 = 'daluo.dock.float.rect'
export const 分栏键 = 'daluo.dock.split'
export const 分栏比键 = 'daluo.dock.split.ratio'
export const 附栏tab键 = 'daluo.dock.side'
export const 终端分屏键 = 'daluo.term.split'

export interface 视口尺寸 { readonly width: number; readonly height: number }
export interface 浮出矩形 { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** 浮层离视口边缘的最小距离（也用于「别把标题栏拖到屏幕外」的夹取）。 */
const 浮出边距 = 8

const 当前视口 = (): 视口尺寸 => (typeof window === 'undefined'
  ? { width: 1440, height: 900 }
  : { width: window.innerWidth, height: window.innerHeight })

/** 缺省浮层：屏幕水平居中、距顶 56px；视口比缺省还小时按视口收缩（再小也不低于下限）。 */
export function 缺省浮出矩形(viewport: 视口尺寸 = 当前视口()): 浮出矩形 {
  const width = Math.max(浮出最小宽, Math.min(浮出缺省宽, viewport.width - 浮出边距 * 2))
  const height = Math.max(浮出最小高, Math.min(浮出缺省高, viewport.height - 浮出边距 * 2))
  return { x: Math.round((viewport.width - width) / 2), y: 56, width, height }
}

/** 夹取浮出矩形：宽高夹在 [下限, 视口-边距]，x/y 夹在「整块可见」的范围内；坏值回落缺省。 */
export function 夹取浮出矩形(value: unknown, viewport: 视口尺寸 = 当前视口()): 浮出矩形 {
  const 缺省 = 缺省浮出矩形(viewport)
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const 数 = (v: unknown, fallback: number): number => {
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? Math.round(n) : fallback
  }
  const 最大宽 = Math.max(浮出最小宽, viewport.width - 浮出边距 * 2)
  const 最大高 = Math.max(浮出最小高, viewport.height - 浮出边距 * 2)
  const width = Math.min(最大宽, Math.max(浮出最小宽, 数(raw.width, 缺省.width)))
  const height = Math.min(最大高, Math.max(浮出最小高, 数(raw.height, 缺省.height)))
  const x = Math.min(Math.max(浮出边距, viewport.width - width - 浮出边距), Math.max(浮出边距, 数(raw.x, 缺省.x)))
  const y = Math.min(Math.max(浮出边距, viewport.height - height - 浮出边距), Math.max(浮出边距, 数(raw.y, 缺省.y)))
  return { x, y, width, height }
}

/** 从记忆串解析：空/坏 JSON 一律走缺省（JSON.parse 的异常不外泄）。 */
export function 解析浮出矩形(raw: string | null, viewport: 视口尺寸 = 当前视口()): 浮出矩形 {
  if (raw === null || raw.trim() === '') return 缺省浮出矩形(viewport)
  try {
    return 夹取浮出矩形(JSON.parse(raw), viewport)
  } catch {
    return 缺省浮出矩形(viewport)
  }
}

/** 读记忆矩形：坏 JSON / 坏字段一律走缺省（隐私模式 localStorage 抛也接住）。 */
export function 读取浮出矩形(storage: StorageLike | null = 浏览器storage(), viewport: 视口尺寸 = 当前视口()): 浮出矩形 {
  if (storage === null) return 缺省浮出矩形(viewport)
  try {
    return 解析浮出矩形(storage.getItem(浮出矩形键), viewport)
  } catch {
    return 缺省浮出矩形(viewport)
  }
}

/** 写记忆矩形：先夹取再存；写失败只影响「下次记不记得」，返回最终矩形。 */
export function 保存浮出矩形(
  storage: StorageLike | null = 浏览器storage(),
  rect?: unknown,
  viewport: 视口尺寸 = 当前视口(),
): 浮出矩形 {
  const value = 夹取浮出矩形(rect, viewport)
  if (storage !== null) {
    try {
      storage.setItem(浮出矩形键, JSON.stringify(value))
    } catch {
      /* 配额满/隐私模式：记不住就记不住，不影响本次 */
    }
  }
  return value
}

/** 浮出模式（面板浮成一个独立窗口而不是右栏）。 */
export function 读取浮出(storage: StorageLike | null = 浏览器storage()): boolean {
  if (storage === null) return false
  try {
    return storage.getItem(浮出键) === '1'
  } catch {
    return false
  }
}

export function 保存浮出(storage: StorageLike | null = 浏览器storage(), on: boolean): boolean {
  if (storage !== null) {
    try {
      storage.setItem(浮出键, on ? '1' : '0')
    } catch {
      /* 同上 */
    }
  }
  return on
}

/** dock 内分栏开关（主栏 + 附栏并排）。 */
export function 读取分栏(storage: StorageLike | null = 浏览器storage()): boolean {
  if (storage === null) return false
  try {
    return storage.getItem(分栏键) === '1'
  } catch {
    return false
  }
}

export function 保存分栏(storage: StorageLike | null = 浏览器storage(), on: boolean): boolean {
  if (storage !== null) {
    try {
      storage.setItem(分栏键, on ? '1' : '0')
    } catch {
      /* 同上 */
    }
  }
  return on
}

/** 分栏比例 = 主栏占的份额；夹在 25%–75%（两侧都留得下内容），坏值回落 50%。 */
export function 夹取分栏比(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0.5
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 0.5
  return Math.round(Math.min(0.75, Math.max(0.25, n)) * 100) / 100
}

export function 读取分栏比(storage: StorageLike | null = 浏览器storage()): number {
  if (storage === null) return 0.5
  try {
    return 夹取分栏比(storage.getItem(分栏比键))
  } catch {
    return 0.5
  }
}

export function 保存分栏比(storage: StorageLike | null = 浏览器storage(), ratio?: unknown): number {
  const value = ratio === undefined ? 0.5 : 夹取分栏比(ratio)
  if (storage !== null) {
    try {
      storage.setItem(分栏比键, String(value))
    } catch {
      /* 同上 */
    }
  }
  return value
}

/** 附栏的缺省页签：主栏是终端就给文件，否则给终端（并排看「代码 + 命令」最常用）。 */
export function 附栏首选tab(main: 面板tab): 面板tab {
  return main === 'term' ? 'files' : 'term'
}

/** 读附栏页签：只认三个 tab，且**不能等于主栏**（两栏显示同一页签没意义）。 */
export function 读取附栏tab(storage: StorageLike | null = 浏览器storage(), main: 面板tab = 'files'): 面板tab {
  if (storage === null) return 附栏首选tab(main)
  try {
    const raw = storage.getItem(附栏tab键)
    if ((raw === 'files' || raw === 'term' || raw === 'diff') && raw !== main) return raw
    return 附栏首选tab(main)
  } catch {
    return 附栏首选tab(main)
  }
}

export function 保存附栏tab(storage: StorageLike | null = 浏览器storage(), side: 面板tab): 面板tab {
  if (storage !== null) {
    try {
      storage.setItem(附栏tab键, side)
    } catch {
      /* 同上 */
    }
  }
  return side
}

/** 终端上下分屏的比例（上屏份额，夹 25%–75%，缺省 50%）。 */
export function 夹取分屏比(value: unknown): number {
  return 夹取分栏比(value)
}

export const 分屏比键 = 'daluo.term.split.ratio'

export function 读取分屏比(storage: StorageLike | null = 浏览器storage()): number {
  if (storage === null) return 0.5
  try {
    return 夹取分屏比(storage.getItem(分屏比键))
  } catch {
    return 0.5
  }
}

export function 保存分屏比(storage: StorageLike | null = 浏览器storage(), ratio?: unknown): number {
  const value = ratio === undefined ? 0.5 : 夹取分屏比(ratio)
  if (storage !== null) {
    try {
      storage.setItem(分屏比键, String(value))
    } catch {
      /* 同上 */
    }
  }
  return value
}

/** 终端上下分屏开关（同一终端 tab 内两个独立 PTY）。 */
export function 读取终端分屏(storage: StorageLike | null = 浏览器storage()): boolean {
  if (storage === null) return false
  try {
    return storage.getItem(终端分屏键) === '1'
  } catch {
    return false
  }
}

export function 保存终端分屏(storage: StorageLike | null = 浏览器storage(), on: boolean): boolean {
  if (storage !== null) {
    try {
      storage.setItem(终端分屏键, on ? '1' : '0')
    } catch {
      /* 同上 */
    }
  }
  return on
}

// ── P2 布局：单栏 / 双栏 / 三栏（原型 02 卡的分段控件）─────────────────────

/** 三栏 = 文件树 + 预览 + 附栏（主栏必须是文件 tab）；双栏 = 主栏 + 附栏；单栏 = 只有主栏。 */
export type dock布局 = '单栏' | '双栏' | '三栏'
export const 布局键 = 'daluo.dock.layout'

export function 读取布局(storage: StorageLike | null = 浏览器storage()): dock布局 {
  if (storage === null) return '单栏'
  try {
    const raw = storage.getItem(布局键)
    return raw === '双栏' || raw === '三栏' ? raw : '单栏'
  } catch {
    return '单栏'
  }
}

export function 保存布局(storage: StorageLike | null = 浏览器storage(), layout: dock布局): dock布局 {
  if (storage !== null) {
    try {
      storage.setItem(布局键, layout)
    } catch {
      /* 记不住不影响本次 */
    }
  }
  return layout
}

/**
 * 有效布局 = 用户选的布局 **按可用宽度降级**（原型 02 卡「窄到放不下自动退回单栏」）。
 * 阈值是实测口径：双栏 = 主栏下限 240 + 分隔 5 + 附栏下限 200 ⇒ **460 起**（低于它就一侧挤爆）；
 * 三栏 = 树 140 + 预览 + 附栏 200 至少 550 才不挤 ⇒ **560 起**；主栏不是文件时三栏没有意义
 * （三栏的第一块是文件树）⇒ 降到双栏。
 */
export function 有效布局(chosen: dock布局, width: number, main: 面板tab = 'files'): dock布局 {
  const w = Number.isFinite(width) ? width : 0
  if (chosen === '三栏') return main === 'files' && w >= 560 ? '三栏' : w >= 460 ? '双栏' : '单栏'
  if (chosen === '双栏') return w >= 460 ? '双栏' : '单栏'
  return '单栏'
}

/** 三栏里文件树那一栏的宽度（原型 140–190；拖动可调，夹 140–240）。 */
export const 树最小宽 = 140
export const 树最大宽 = 240
export const 树缺省宽 = 176
export const 树宽键 = 'daluo.files.tree'

export function 夹取树宽(value: unknown): number {
  if (value === null || value === undefined || value === '') return 树缺省宽
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 树缺省宽
  return Math.min(树最大宽, Math.max(树最小宽, Math.round(n)))
}

export function 读取树宽(storage: StorageLike | null = 浏览器storage()): number {
  if (storage === null) return 树缺省宽
  try {
    return 夹取树宽(storage.getItem(树宽键))
  } catch {
    return 树缺省宽
  }
}

export function 保存树宽(storage: StorageLike | null = 浏览器storage(), width?: unknown): number {
  const value = width === undefined ? 树缺省宽 : 夹取树宽(width)
  if (storage !== null) {
    try {
      storage.setItem(树宽键, String(value))
    } catch {
      /* 同上 */
    }
  }
  return value
}

/** 浮层「固定到右栏」= 吸附右边缘、全高、禁拖禁缩（原型 01 卡第二个按钮）。 */
export const 浮出固定键 = 'daluo.dock.float.pinned'

export function 读取浮出固定(storage: StorageLike | null = 浏览器storage()): boolean {
  if (storage === null) return false
  try {
    return storage.getItem(浮出固定键) === '1'
  } catch {
    return false
  }
}

export function 保存浮出固定(storage: StorageLike | null = 浏览器storage(), pinned: boolean): boolean {
  if (storage !== null) {
    try {
      storage.setItem(浮出固定键, pinned ? '1' : '0')
    } catch {
      /* 同上 */
    }
  }
  return pinned
}


/**
 * **diff 段的行切片**（`D-24`）：长 diff 只渲染前 N 行，剩下的给「显示更多行」按钮。
 *
 * 为什么单独抽出来：这是「截断」逻辑，**截断必须能被判据钉住** ——
 * 悄悄只显示前 200 行而不说，比不显示更糟（用户会以为 diff 就这么短）。
 */
export const 每段行数 = 200

export interface 切片结果<T> {
  readonly 显示: readonly T[]
  /** 还没显示的行数（0 = 已全部显示）。 */
  readonly 剩余: number
}

export function 切片diff<T>(行: readonly T[], 全部: boolean, 上限: number = 每段行数): 切片结果<T> {
  if (全部) return { 显示: 行, 剩余: 0 }
  const 显示 = 行.slice(0, 上限)
  return { 显示, 剩余: 行.length - 显示.length }
}
