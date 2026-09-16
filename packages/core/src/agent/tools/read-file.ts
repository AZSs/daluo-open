/**
 * read_file 工具（spec/tools.md + 对齐上游 claudecode FileReadTool）：读取文件 utf8 内容。
 * 上游护栏对齐：大文件预检（超 MAX_READ_BYTES 引导 offset/limit 分段读，防整读灌爆 LLM 上下文）+
 * 行范围读（offset/limit）+ limit 行数上限 + 二进制探测 + 单次输出字符上限。
 * dispatch 预算例外（spec/result-budget.md）：maxResultSizeChars=Infinity —— read 内容即代码本体，
 * 落盘再让模型 Read 会成环；尺寸由本工具自身语义护栏保证（整读字节 + 单次输出字符双 cap）。失败 → error result 不 throw。
 */
import { readFile, stat } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { READ_FILE } from './names.ts'

/** 单次整读最大字节（照上游 maxSizeBytes 256KB）；超 → 引导 offset/limit 分段读。 */
export const MAX_READ_BYTES = 256 * 1024

/** 分段读单次最大行数（防 LLM 一次 offset 到尾/limit 无界——上游 maxTokens 后读护栏的近似）。 */
export const MAX_READ_LINES = 5000

/** 单次读返回文本最大字符（≈25k tokens 近似，对齐上游 Read token cap 100k）；超 → 引导缩 limit。 */
export const MAX_READ_OUTPUT_CHARS = 100_000

export const readFileTool: Tool = {
  name: READ_FILE,
  readOnly: true,
  pathScoped: true,
  present: (input) => ({ title: `读文件：${String(input.path ?? input.file_path ?? '')}`, kind: 'file-read' }),
  fileAccess: { op: 'read' },
  // dispatch 级截止（spec/tool-registry.md 演进）：fs 类工具链上没有任何内部超时——
  // read/write 走 fs/promises（不认 AbortSignal），读到 FIFO 之类特殊文件会永久挂住 run（探针见 spec/compat-guards.md §3）。
  timeoutMs: 30_000,
  // dispatch 预算例外：read 永不落盘（上游 Read Infinity）；尺寸由工具语义护栏保证
  maxResultSizeChars: Number.POSITIVE_INFINITY,
  description:
    '读取指定路径文件的内容（utf8）。path 用绝对路径。大文件（>256KB）须用 offset/limit 分段读（offset=起始行号从 1，limit=行数），二进制文件拒绝。文件不存在或无权限时返回错误。重复读同一 offset/limit 且文件未变会返回「内容未变」提示（引用上文，无需空读）。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要读取的文件绝对路径' },
      offset: { type: 'number', description: '起始行号（从 1 开始；大文件用 offset/limit 分段读）', minimum: 1 },
      limit: { type: 'number', description: '读取行数（配合 offset 分段；单次上限 ' + String(MAX_READ_LINES) + ' 行）', minimum: 1 },
    },
    required: ['path'],
  },
  async run(input) {
    // path/offset/limit 基础类型已由 dispatch 层 schema 校验（tools.md 校验收敛）
    const path = input.path as string
    try {
      const size = (await stat(path)).size
      const offset = typeof input.offset === 'number' && input.offset >= 1 ? Math.floor(input.offset) : undefined
      const limit = typeof input.limit === 'number' && input.limit >= 1 ? Math.floor(input.limit) : undefined

      // 护栏 1（上游 maxSizeBytes）：整读超限 → 引导分段，不把 250KB+ 灌给 LLM
      if (size > MAX_READ_BYTES && !(offset && limit)) {
        return {
          kind: 'error',
          message:
            `文件过大（${size} bytes > ${MAX_READ_BYTES}），不能整读。` +
            `请用 offset/limit 分段读（offset=起始行号，limit=行数），或先 grep 定位内容。`,
        }
      }
      // 护栏 2：分段单次行数上限（防一次 offset 到尾 / limit 无界）
      if (limit !== undefined && limit > MAX_READ_LINES) {
        return { kind: 'error', message: `单次读取行数超上限（${limit} > ${MAX_READ_LINES}）。请缩小 limit 分批读。` }
      }

      const content = await readFile(path, 'utf8')
      // 护栏 3：二进制探测（null byte）——文本工具不读二进制
      if (content.indexOf('\x00') !== -1) {
        return { kind: 'error', message: `文件是二进制（含 null byte），${READ_FILE} 只读文本。` }
      }

      // 行范围读：slice [offset-1, offset-1+limit)；整读 size ≤ MAX_READ_BYTES 已放行
      const lines = offset || limit ? content.split(/\r?\n/) : undefined
      const text = lines
        ? lines
            .slice(offset !== undefined ? offset - 1 : 0, limit !== undefined ? (offset ?? 1) - 1 + limit : undefined)
            .join('\n')
        : content
      // 空文件提示（对齐上游 Read 空文件警告；避免模型把空结果当「读取失败」）
      if (!offset && !limit && content === '') {
        return { kind: 'success', output: '(空文件——无内容可读)' }
      }
      // 护栏 4（上游 token cap 近似）：单次返回超字符上限 → 引导缩 limit（防宽行分段把 100KB+ 整进上下文）
      if (text.length > MAX_READ_OUTPUT_CHARS) {
        return {
          kind: 'error',
          message:
            `读取内容过大（${text.length} 字符 > ${MAX_READ_OUTPUT_CHARS}）。` +
            `请缩小 limit（更少行数）/ offset 窗口分段读；若为超宽单行（如 minified/单行 JSON），` +
            `行粒度切不开——先用 grep 定位或用 bash 拆分后再读。`,
        }
      }
      return { kind: 'success', output: text }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
