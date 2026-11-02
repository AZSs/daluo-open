/**
 * 「停**这一条**命令」（不是停整个回合）：`POST /command/stop`（`server.ts:1676-1710`）。
 *
 * 端点三档各说各的（200 已停 / 409 已结束 / 404 没有这条），所以**不能折成一个 boolean**：
 * 失败时把服务端原话（`{error}`，由 `lib/api.ts` 的 `ApiError` 原样带出）交回去给卡上显示。
 * 请求体带 `session`，服务端借此挡跨会话（同 `/events` 的路径门）。
 */
import { postJson } from '../lib/api.ts'

export type PostJson = (path: string, body: unknown) => Promise<unknown>

/** 成功返回空串；失败返回可显示的那句话（服务端原话或兜底）。 */
export async function stopLiveCommand(toolCallId: string, session: string | null, post: PostJson = postJson): Promise<string> {
  try {
    await post('/command/stop', session === null ? { toolCallId } : { toolCallId, session })
    return ''
  } catch (error) {
    if (error instanceof Error && error.message !== '') return error.message
    return '停不掉这条命令'
  }
}
