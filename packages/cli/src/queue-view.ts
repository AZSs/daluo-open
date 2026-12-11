/** 队列只读视图（GitHub #118 复审）：`EventLog.restore` 会截断末行残行并写 `.repairs`，ls 不能走它。 */
import { replayFile, type InboxItem } from '@daluo/core/internal'

export async function readPendingInputs(file: string): Promise<{ pending: readonly InboxItem[]; truncated: boolean }> {
  const { state, truncated } = await replayFile(file)
  return { pending: state.inbox.pending, truncated: truncated !== undefined }
}
