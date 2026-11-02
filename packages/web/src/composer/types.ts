/**
 * composer 自己的数据形状（`lib/types.ts` 在本批**不许改**，而它的 `QueueItem` 与服务端回包对不上）。
 *
 * 真实回包：`GET /queue` 的 `pending` 是 core `InboxItem`（`{id, content, placement}`，
 * 见 `packages/core/src/session/fold.ts:65-72`、`packages/server/src/server.ts:1642`）；
 * `lib/types.ts:73-77` 的 `QueueItem` 写的是 `{id, text, state?}` —— 字段名不同。
 * 于是这一层做一次**显式收窄**：读不懂的条目直接丢掉（不编造 content、不猜 placement 之外的档位），
 * 并把这件事作为「需 Lead 接线点」报给 Lead（建议把 types.ts 的 QueueItem 改成 InboxItem 投影）。
 */
import type { QueueItem } from '../lib/types.ts'

/** 两种投递档位（`spec/input-queue.md`）：queued = 这一回合跑完再做；steering = 下一次 request 前就投进去。 */
export type Placement = 'queued' | 'steering'

/** 待发项（`GET /queue` 的 pending 一项）。 */
export interface QueuedInput {
  id: string
  content: string
  placement: Placement
}

function placementOf(raw: unknown): Placement {
  return raw === 'steering' ? 'steering' : 'queued'
}

/**
 * `store.state.queue`（`QueueItem[]`，字段名与服务端不一致）→ composer 认的 `QueuedInput[]`。
 *
 * 同时接受 `content`（服务端真字段）与 `text`（types.ts 的旧投影）：后者只作为**过渡兼容**，
 * 不能反向假定服务端会发 `text`。缺 `id` 的条目丢弃（没有 id 的队列行既编辑不了也删不掉）。
 */
export function toQueuedInputs(items: readonly QueueItem[]): QueuedInput[] {
  const out: QueuedInput[] = []
  for (const item of items) {
    const raw = item as unknown as {
      id?: unknown
      content?: unknown
      text?: unknown
      placement?: unknown
    }
    if (typeof raw.id !== 'string' || raw.id === '') continue
    const content = typeof raw.content === 'string' ? raw.content : typeof raw.text === 'string' ? raw.text : ''
    out.push({ id: raw.id, content, placement: placementOf(raw.placement) })
  }
  return out
}
