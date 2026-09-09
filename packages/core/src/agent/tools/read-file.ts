/**
 * read_file 工具（spec/tools.md + 回炉照上游 claudecode FileReadTool）：读取文件 utf8 内容。
 * 上游护栏对齐：大文件预检（超 MAX_READ_BYTES 引导 offset/limit 分段读，防整读灌爆 LLM 上下文）+
 * 行范围读（offset/limit）+ limit 行数上限 + 二进制探测。失败 → error result 不 throw。
 */
import { readFile, stat } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { READ_FILE } from './names.ts'

/** 单次整读最大字节（照上游 maxSizeBytes 256KB）；超 → 引导 offset/limit 分段读。 */
export const MAX_READ_BYTES = 256 * 1024

/** 分段读单次最大行数（防 LLM 一次 offset 到尾/limit 无界——上游 maxTokens 后读护栏的近似）。 */
export const MAX_READ_LINES = 5000

export const readFileTool: Tool = {
  name: READ_FILE,
  description:
    '读取指定路径文件的内容（utf8）。大文件（>256KB）须用 offset/limit 分段读（offset=起始行号从 1，limit=行数），二进制文件拒绝。文件不存在或无权限时返回错误。',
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
        return { kind: 'error', message: '文件是二进制（含 null byte），read_file 只读文本。' }
      }

      if (!offset && !limit) return { kind: 'success', output: content } // 整读（已在 size 内）

      // 行范围读：slice [offset-1, offset-1+limit)
      const lines = content.split(/\r?\n/)
      const start = offset !== undefined ? offset - 1 : 0
      const end = limit !== undefined ? Math.min(start + limit, lines.length) : lines.length
      return { kind: 'success', output: lines.slice(start, end).join('\n') }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
