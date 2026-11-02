/**
 * composer 的**只读数据源**（`@` 候选 / 斜杠命令清单 / token 估算快照）。
 *
 * 为什么在这里直接走 `lib/api.ts` 而不走 store：store 本批**不许改**，而这三条读接口的形状
 * 与 store 现有投影对不上（`/refs` 回 `candidates` 而 `store.searchRefs` 读 `refs|hits`；
 * `/commands` 与 `/tokens` 根本没有对应的 store 方法）。规则不变：**只读、失败即空/空**，
 * 不缓存成第二真相；需要沉淀成 store 方法的清单在交付报告里列为「需 Lead 接线点」。
 */
import { getJson } from '../lib/api.ts'

import { mapCommands } from './commands.ts'
import { snapshotTokens } from './context.ts'
import { mapRefCandidates, type RefCandidate } from './refs.ts'

import type { CommandInfo } from '../lib/types.ts'

/** `GET /refs?query=`：`@` 引用候选（读失败 = 空列表，不编造）。 */
export async function fetchRefs(query: string): Promise<RefCandidate[]> {
  try {
    return mapRefCandidates(await getJson<unknown>(`/refs?query=${encodeURIComponent(query)}`))
  } catch {
    return []
  }
}

/** `GET /commands`：宿主斜杠命令清单（装配期固定，组件侧拉一次就缓存）。 */
export async function fetchCommands(): Promise<CommandInfo[]> {
  try {
    return mapCommands(await getJson<unknown>('/commands'))
  } catch {
    return []
  }
}

/** `GET /tokens?session=`：估算兜底（会话还不存在会 404 ⇒ null，不当作 0）。 */
export async function fetchTokenSnapshot(session: string): Promise<number | null> {
  try {
    return snapshotTokens(await getJson<unknown>(`/tokens?session=${encodeURIComponent(session)}`))
  } catch {
    return null
  }
}
