/**
 * composer 的**写动作**（需要登录态 POST、且会话级状态的归属在 store 之外的那一条）。
 *
 * 目前只有斜杠命令：`POST /command` 在当前会话的 EventLog 上执行（服务端按同一份 core 注册表），
 * 结果由 `command/run` + `command/done` 事件渲染——页面**不在这里插行**（旧页 `page.js:4809-4832`
 * 同一条纪律）。本批 store 没有 `runCommand`，故这一步直接走 `lib/api.ts`；
 * 报告里列为「需 Lead 接线点」（建议签名 `store.runCommand(line: string): Promise<void>`）。
 */
import { ApiError, postJson } from '../lib/api.ts'
import { store } from '../state/store.ts'

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return error instanceof Error ? error.message : String(error)
}

/**
 * 执行一条斜杠命令。
 *
 * 三档结果各说各的：
 * - 没有当前会话 ⇒ 说出来（命令是对某个会话做的事；先说话开一个会话）；
 * - 服务端拒绝（未知命令 / 会话还没有日志）⇒ `命令没跑成：<服务端原话>`；
 * - 成功 ⇒ **不插行**（事件会到），只重列会话（改名/归档会改标题与分组）。
 */
export async function runCommandLine(session: string | null, line: string): Promise<void> {
  if (session === null) {
    store.note('先开一个会话再用命令（命令是对当前会话做的事）')
    return
  }
  try {
    await postJson<{ ok?: boolean; message?: string }>('/command', { logFile: session, line })
    await store.loadSessions()
  } catch (error) {
    store.note(`命令没跑成：${errorText(error)}`)
  }
}
