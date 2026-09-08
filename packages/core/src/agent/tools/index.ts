/** daluo 工具集（spec/tools.md + edit-tool.md）：read/write/bash/edit。 */
import { bashTool } from './bash.ts'
import { readFileTool } from './read-file.ts'
import { writeFileTool } from './write-file.ts'
import { editTool } from './edit.ts'
import type { Tool } from '../tool.ts'

/** 内置工具集（tool 循环注册用）。 */
export const daluoTools: Tool[] = [readFileTool, writeFileTool, bashTool, editTool]

export { readFileTool, writeFileTool, bashTool, editTool }
