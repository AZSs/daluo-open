/**
 * edit 工具（spec/edit-tool.md）：简单精确替换——old_string 必须唯一
 * （0 次 not found / >1 次 ambiguous 提示 / replace_all 全换）。
 * 工具本身纯函数（不感知 read-first 门——门在 dispatch 层）。
 */
import { readFile, writeFile } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { EDIT, READ_FILE } from './names.ts'
import { applyEdits } from './edit-core.ts'

export const editTool: Tool = {
  name: EDIT,
  present: (input) => ({ title: `改文件：${String(input.path ?? input.file_path ?? '')}`, kind: 'file-edit' }),
  readOnly: false,
  pathScoped: true,
  fileAccess: { op: 'edit' },
  // dispatch 级截止（spec/tool-registry.md 演进）：fs 类工具链上没有任何内部超时——
  // read/write 走 fs/promises（不认 AbortSignal），读到 FIFO 之类特殊文件会永久挂住 run（探针见 spec/compat-guards.md §3）。
  timeoutMs: 30_000,
  description:
    `替换文件中的精确文本（old_string → new_string）。path 用绝对路径；修改前须先 ${READ_FILE} 过该文件；old_string 须唯一（含足够上下文），除非 replace_all。`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要编辑的文件绝对路径' },
      old_string: { type: 'string', description: '要替换的精确文本（须唯一）' },
      new_string: { type: 'string', description: '替换后的文本' },
      replace_all: { type: 'boolean', description: '替换全部出现（默认 false）' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  async run(input) {
    const path = input.path as string
    const oldString = input.old_string as string
    const newString = input.new_string as string
    const replaceAll = input.replace_all === true

    let content: string
    try {
      content = await readFile(path, 'utf8')
    } catch (error) {
      return { kind: 'error', message: `edit: 无法读取 ${path}（${error instanceof Error ? error.message : String(error)}）` }
    }

    const result = applyEdits(content, [{ old_string: oldString, new_string: newString, replace_all: replaceAll }])
    if (!result.ok) {
      return { kind: 'error', message: `edit: ${result.message}` }
    }
    try {
      await writeFile(path, result.text, 'utf8')
    } catch (error) {
      return { kind: 'error', message: `edit: 写入失败（${error instanceof Error ? error.message : String(error)}）` }
    }
    return { kind: 'success', output: `已替换 ${result.count} 处` }
  },
}
