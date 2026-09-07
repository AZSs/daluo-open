/** daluo 真实工具集（spec/tools.md）：bash/read/write 最小集。 */
import { bashTool } from './bash.ts'
import { readFileTool } from './read-file.ts'
import { writeFileTool } from './write-file.ts'
import type { Tool } from '../tool.ts'

/** v1 内置工具集（tool 循环注册用）。 */
export const daluoTools: Tool[] = [readFileTool, writeFileTool, bashTool]

export { readFileTool, writeFileTool, bashTool }
