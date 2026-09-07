/** write_file 工具（spec/tools.md）：fs.writeFile，自动建父目录。失败 → error result。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Tool } from '../tool.ts'

export const writeFileTool: Tool = {
  name: 'write_file',
  description: '写入内容到指定路径（自动创建父目录）。覆盖已存在文件。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要写入的文件绝对路径' },
      content: { type: 'string', description: '文件内容' },
    },
    required: ['path', 'content'],
  },
  async run(input) {
    const path = typeof input.path === 'string' ? input.path : ''
    if (!path) return { kind: 'error', message: 'write_file: 缺少 path 参数' }
    // content 允许空串（写空文件合法），只拒绝「缺省」
    if (typeof input.content !== 'string') {
      return { kind: 'error', message: 'write_file: 缺少 content 参数' }
    }
    const content: string = input.content
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content, 'utf8')
      return { kind: 'success', output: `已写入 ${path}` }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
