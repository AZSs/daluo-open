/** daluo 工具集（spec/tools.md + edit-tool.md + grep-glob.md + web-fetch.md + multiedit.md + bash-background.md）。 */
import { bashTool } from './bash.ts'
import { readFileTool } from './read-file.ts'
import { openFileTool } from './open-file.ts'
import { sendFileTool } from './send-file.ts'
import { writeFileTool } from './write-file.ts'
import { editTool } from './edit.ts'
import { multieditTool } from './multiedit.ts'
import { grepTool, globTool } from './grep-glob.ts'
import { createWebFetchTool } from './web-fetch.ts'
import { taskStopTool } from './task.ts'
import { subagentStopTool } from './agent-query.ts'
import type { Tool } from '../tool.ts'

/** 内置工具集（tool 循环注册用）。web_fetch 无 key 依赖，SSRF 防护内置于 net/。
 * 注：**异步任务的查询/停止**不在此——查询是 runner 装配的 `task_list`（它要按可用来源汇总三类任务，
 * 见 tools/task-list.ts）；`task_stop`（bash 后台，始终可用）在列。subagent 的查询/停止同理由 runner 装。
 */
export const daluoTools: Tool[] = [readFileTool, openFileTool, sendFileTool, writeFileTool, bashTool, editTool, multieditTool, grepTool, globTool, createWebFetchTool(), taskStopTool]

export { readFileTool, openFileTool, sendFileTool, writeFileTool, bashTool, editTool, multieditTool, grepTool, globTool, taskStopTool, subagentStopTool }
export { createTaskListTool } from './task-list.ts'
