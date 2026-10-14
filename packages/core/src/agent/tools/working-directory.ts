/**
 * `working_directory` 工具（`G3-43`，spec/session-working-directory.md）：会话工作目录的 get/set/reset。
 *
 * 依赖注入（append `working-directory/change` 事件 + 读当前目录，runner 装配）——与 `goal` 工具同形：
 * 工具本身不持有状态，真相在**事件日志**里（重放同一份日志折出同一个目录）。
 * `readOnly: true`：只 append 事件、无外部副作用（同 `goal` 的先例）⇒ plan 模式只读护栏放行。
 * 校验（存在/是目录/在边界内/软链接真身）在 `session/working-directory.ts`——**单一来源**，
 * 工具只负责把裁定翻成模型读得懂的话。
 */
import type { Tool } from '../tool.ts'
import { WORKING_DIRECTORY } from './names.ts'
import { 校验待切目录 } from '../../session/working-directory.ts'

export function createWorkingDirectoryTool(deps: {
  /** append 一条 `working-directory/change`（seq/ts 由装配方的 annotator 补）。 */
  annotate: (event: { type: 'working-directory/change'; cwd: string }) => Promise<void>
  /** 当前工作目录（fold 投影 ?? 起点根）。 */
  当前: () => string | undefined
  /** **会话起点根**：本次 run 的 cwd，也是权限边界（切目录不越它）。 */
  起点根: string
}): Tool {
  return {
    name: WORKING_DIRECTORY,
    readOnly: true,
    capability: 'working-directory',
    description:
      '会话工作目录：后续 bash 与相对路径按它解析（不是每条命令都写绝对路径）。operation: get（当前与边界根）/ set（切到 path：须是已存在的目录且在会话根内）/ reset（回会话根）。只换执行基点，不扩大可及范围。',
    parameters: {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['get', 'set', 'reset'], description: '操作' },
        path: { type: 'string', description: '要切到的目录（set 用；相对路径按当前目录解析）' },
      },
      required: ['operation'],
    },
    async run(input) {
      const operation = input.operation as string
      if (operation !== 'get' && operation !== 'set' && operation !== 'reset') {
        return { kind: 'error', message: `working_directory: 非法 operation '${operation}'（get/set/reset）` }
      }
      const 当前 = deps.当前() ?? deps.起点根
      if (operation === 'get') {
        return {
          kind: 'success',
          output: `当前工作目录：${当前}\n会话边界根：${deps.起点根}（可及范围不随切目录变）`,
        }
      }
      if (operation === 'reset') {
        if (当前 === deps.起点根) return { kind: 'success', output: `已在会话根：${deps.起点根}` }
        await deps.annotate({ type: 'working-directory/change', cwd: deps.起点根 })
        return { kind: 'success', output: `已回到会话根：${deps.起点根}` }
      }
      const 裁定 = await 校验待切目录(input.path as string, deps.起点根, 当前)
      if (裁定.kind === 'error') return { kind: 'error', message: 裁定.message }
      if (裁定.cwd === 当前) return { kind: 'success', output: `已在：${裁定.cwd}` }
      await deps.annotate({ type: 'working-directory/change', cwd: 裁定.cwd })
      return { kind: 'success', output: `已切到：${裁定.cwd}（后续 bash 与相对路径按它解析；可及范围不变）` }
    },
  }
}
