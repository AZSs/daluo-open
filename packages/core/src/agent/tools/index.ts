/** daluo 工具集（spec/tools.md + edit-tool.md + grep-glob.md + web-fetch.md + multiedit.md + bash-background.md）。 */
import { bashTool } from './bash.ts'
import { readFileTool } from './read-file.ts'
import { writeFileTool } from './write-file.ts'
import { editTool } from './edit.ts'
import { multieditTool } from './multiedit.ts'
import { grepTool, globTool } from './grep-glob.ts'
import { createWebFetchTool } from './web-fetch.ts'
import { taskOutputTool, taskStopTool } from './task.ts'
import { subagentQueryTool, subagentStopTool } from './agent-query.ts'
import type { Tool } from '../tool.ts'

/** 内置工具集（tool 循环注册用）。web_fetch 无 key 依赖，SSRF 防护内置于 net/。 */
export const daluoTools: Tool[] = [readFileTool, writeFileTool, bashTool, editTool, multieditTool, grepTool, globTool, createWebFetchTool(), taskOutputTool, taskStopTool, subagentQueryTool, subagentStopTool]

export { readFileTool, writeFileTool, bashTool, editTool, multieditTool, grepTool, globTool, taskOutputTool, taskStopTool, subagentQueryTool, subagentStopTool }
