/**
 * **工具结果的结构化摘要**（`X-01`，spec/tool-result-data.md 的决策 5）。
 *
 * 位置：内核单点。TUI（`packages/cli/src/tui/tool-data.ts` 只是转出）与 `buildThread`
 * （服务端 / 网页投影）共用同一份，避免「两套摘要各说各话」。
 *
 * 工具卡的折行正文是给「想看细节」的人准备的；一眼该看到的是**结论**：这条命令退出码几、这个文件多大、
 * 这次 grep 命中几处。结构化载荷（`tool/result.data`）就是为这一行准备的。
 *
 * 三条纪律：
 * 1. **纯函数**：形状不认 / 缺省 ⇒ 返回 `undefined`，由调用方回落到原来的文本首行（**零回归**）；
 * 2. **不猜**：只认契约里写过的三种形状（bash / read_file / grep）。多一种形状就多一个 `case`，
 *    而「猜一个陌生形状」产出的错误摘要比没有摘要更坏；
 * 3. **不截断事实**：数字原样给（`12 处` 不写成 `10+`），只有文件大小的单位换算。
 */

/** 契约里第一版支持的三种形状（其余一律不认）。 */
export interface BashData {
  code: number
  lines: number
  truncated?: boolean
}
export interface ReadFileData {
  path: string
  bytes: number
  lines: number
  partial?: boolean
}
export interface GrepData {
  pattern: string
  hits: number
  files: number
  truncated?: boolean
}

/** 字节数 → 人读（与 `send_file` 的 `文件大小文本` 同一套口径）。 */
export function 字节文本(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小'
  if (bytes < 1024) return `${String(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

const 是数 = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** 三种契约形状的**统一判定**（`数据摘要` 与 `数据摘要简短` 共用，避免两份形状解析漂移）。 */
type 形状 =
  | { kind: 'bash'; code: number; lines: number; truncated: boolean }
  | { kind: 'read'; path: string; bytes: number; lines: number; partial: boolean }
  | { kind: 'grep'; pattern: string; hits: number; files: number; truncated: boolean }

const 判定形状 = (data: unknown): 形状 | undefined => {
  if (data === null || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  // 形状判定只做「必需字段在且类型对」：多出来的字段不管（工具可以加，不必同步改这里）
  if (是数(d.code) && 是数(d.lines)) {
    return { kind: 'bash', code: d.code, lines: d.lines, truncated: d.truncated === true }
  }
  if (typeof d.path === 'string' && 是数(d.bytes) && 是数(d.lines)) {
    return { kind: 'read', path: d.path, bytes: d.bytes, lines: d.lines, partial: d.partial === true }
  }
  if (typeof d.pattern === 'string' && 是数(d.hits) && 是数(d.files)) {
    return { kind: 'grep', pattern: d.pattern, hits: d.hits, files: d.files, truncated: d.truncated === true }
  }
  return undefined
}

/**
 * 结构化载荷 → **一行**摘要（TUI 口径，带路径/模式）；认不出 ⇒ `undefined`（调用方回落文本）。
 */
export function 数据摘要(data: unknown): string | undefined {
  const 形 = 判定形状(data)
  if (形 === undefined) return undefined
  if (形.kind === 'bash') return `exit ${String(形.code)} · ${String(形.lines)} 行输出${形.truncated ? '（已截断）' : ''}`
  if (形.kind === 'read') return `${形.path} · ${字节文本(形.bytes)} · ${String(形.lines)} 行${形.partial ? '（片段）' : ''}`
  return `/${形.pattern}/ · ${String(形.hits)} 处 / ${String(形.files)} 个文件${形.truncated ? '（已截断）' : ''}`
}

/**
 * 结构化载荷 → **一行**摘要（网页口径）：**不带 `path` / `pattern`**。
 *
 * 为什么：网页工具行的 `.target` 已经显示了 `path` / `pattern`（从 `input` 取），再写一遍就是
 * 「读取 a.ts  [a.ts · 2.0 KB · 120 行]」——同一事实说两遍，还挤掉窄屏上的状态位。
 * 形状判定与 `数据摘要` 共用 `判定形状`，所以两种口径不会各自漂。
 */
export function 数据摘要简短(data: unknown): string | undefined {
  const 形 = 判定形状(data)
  if (形 === undefined) return undefined
  if (形.kind === 'bash') return `exit ${String(形.code)} · ${String(形.lines)} 行输出${形.truncated ? '（已截断）' : ''}`
  if (形.kind === 'read') return `${字节文本(形.bytes)} · ${String(形.lines)} 行${形.partial ? '（片段）' : ''}`
  return `${String(形.hits)} 处 / ${String(形.files)} 个文件${形.truncated ? '（已截断）' : ''}`
}
