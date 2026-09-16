/** write_file 工具（spec/tools.md）：fs.writeFile，自动建父目录。失败 → error result。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Tool } from '../tool.ts'
import { READ_FILE, WRITE_FILE } from './names.ts'

export const writeFileTool: Tool = {
  name: WRITE_FILE,
  present: (input) => ({ title: `写文件：${String(input.path ?? input.file_path ?? '')}`, kind: 'file-write' }),
  readOnly: false,
  pathScoped: true,
  fileAccess: { op: 'write' },
  // dispatch 级截止（spec/tool-registry.md 演进）：fs 类工具链上没有任何内部超时——
  // read/write 走 fs/promises（不认 AbortSignal），读到 FIFO 之类特殊文件会永久挂住 run（探针见 spec/compat-guards.md §3）。
  timeoutMs: 30_000,
  description:
    `写入内容到指定路径（自动创建父目录）。path 用绝对路径。覆盖已存在文件前须先用 ${READ_FILE} 查看过该文件（dispatch 强制，防覆盖未知内容）；新建文件可直接写。`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要写入的文件绝对路径' },
      content: { type: 'string', description: '文件内容' },
    },
    required: ['path', 'content'],
  },
  async run(input) {
    // path/content 由 dispatch 层 schema 校验保证（tools.md 校验收敛，run 不重复 typeof）
    const path = input.path as string
    const content = input.content as string
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content, 'utf8')
      return { kind: 'success', output: `已写入 ${path}` }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
