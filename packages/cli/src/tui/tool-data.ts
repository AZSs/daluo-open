/**
 * **工具结果的结构化摘要**（`X-01`，spec/tool-result-data.md 的决策 5）。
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

/** 字节数 → 人读（与 `send_file` 的 `文件大小文本` 同一套口径，但这里不引 core，避免产品层反向依赖）。 */
export function 字节文本(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小'
  if (bytes < 1024) return `${String(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

const 是数 = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * 结构化载荷 → **一行**摘要；认不出 ⇒ `undefined`（调用方回落文本）。
 *
 * 形状判定只做「必需字段在且类型对」：多出来的字段不管（工具可以加，不必同步改这里）。
 */
export function 数据摘要(data: unknown): string | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  // bash：`{ code, lines }`
  if (是数(d.code) && 是数(d.lines)) {
    return `exit ${String(d.code)} · ${String(d.lines)} 行输出${d.truncated === true ? '（已截断）' : ''}`
  }
  // read_file：`{ path, bytes, lines }`
  if (typeof d.path === 'string' && 是数(d.bytes) && 是数(d.lines)) {
    return `${d.path} · ${字节文本(d.bytes)} · ${String(d.lines)} 行${d.partial === true ? '（片段）' : ''}`
  }
  // grep：`{ pattern, hits, files }`
  if (typeof d.pattern === 'string' && 是数(d.hits) && 是数(d.files)) {
    return `/${d.pattern}/ · ${String(d.hits)} 处 / ${String(d.files)} 个文件${d.truncated === true ? '（已截断）' : ''}`
  }
  return undefined
}
