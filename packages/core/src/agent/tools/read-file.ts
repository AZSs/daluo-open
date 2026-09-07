/** read_file 工具（spec/tools.md）：fs.readFile utf8。失败 → error result 不 throw。 */
import { readFile } from 'node:fs/promises'
import type { Tool } from '../tool.ts'

export const readFileTool: Tool = {
  name: 'read_file',
  description: '读取指定路径文件的内容（utf8）。文件不存在或无权限时返回错误。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要读取的文件绝对路径' },
    },
    required: ['path'],
  },
  async run(input) {
    const path = typeof input.path === 'string' ? input.path : ''
    if (!path) return { kind: 'error', message: 'read_file: 缺少 path 参数' }
    try {
      const content = await readFile(path, 'utf8')
      return { kind: 'success', output: content }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
