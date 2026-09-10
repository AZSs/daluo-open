/**
 * edit 工具（spec/edit-tool.md）：简单精确替换——old_string 必须唯一
 * （0 次 not found / >1 次 ambiguous 提示 / replace_all 全换）。
 * 工具本身纯函数（不感知 read-first 门——门在 dispatch 层）。
 */
import { readFile, writeFile } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { EDIT } from './names.ts'

export const editTool: Tool = {
  name: EDIT,
  readOnly: false,
  pathScoped: true,
  fileAccess: { op: 'edit' },
  description:
    '替换文件中的精确文本（old_string → new_string）。path 用绝对路径；修改前须先 read_file 过该文件；old_string 须唯一（含足够上下文），除非 replace_all。',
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

    const count = content.split(oldString).length - 1
    if (oldString === newString) {
      return { kind: 'error', message: 'edit: old_string 与 new_string 相同（无改动），检查是否忘了改 new_string' }
    }
    if (count === 0) {
      return { kind: 'error', message: `edit: old_string not found（文件可能已变，先 read_file）` }
    }
    if (count > 1 && !replaceAll) {
      return { kind: 'error', message: `edit: old_string 出现 ${count} 次（ambiguous）——用 replace_all 或加更多上下文` }
    }

    const updated = replaceAll ? content.split(oldString).join(newString) : content.replace(oldString, newString)
    try {
      await writeFile(path, updated, 'utf8')
    } catch (error) {
      return { kind: 'error', message: `edit: 写入失败（${error instanceof Error ? error.message : String(error)}）` }
    }
    return { kind: 'success', output: `已替换 ${count} 处` }
  },
}
