/**
 * 队列动作的**载荷构造**（纯函数）：面板上每一次点击对应 `POST /queue` 的哪一条 body。
 *
 * 纪律（旧 `page.js:4997-5016` + `spec/input-queue.md`）：页面**不做乐观更新**——载荷只描述「要做什么」，
 * 结果以服务端回的 `pending` 为准（`store.queueOp` 负责回填）。把载荷构造抽成纯函数，
 * 判据可以直接钉住「点这一下发出的到底是什么」，不必起浏览器。
 */
import type { Placement, QueuedInput } from './types.ts'

/** 另一档：queued ⇄ steering（切档按钮的语义）。 */
export function flippedPlacement(placement: Placement): Placement {
  return placement === 'steering' ? 'queued' : 'steering'
}

/** 入队一条（运行中发送 / 插话）：服务端认的字段是 `content`，无 `text`（server.ts:1732-1735）。 */
export function queueAddOp(text: string, placement: Placement): { op: 'add'; content: string; placement: Placement } {
  return { op: 'add', content: text, placement }
}

/** 删除一条。 */
export function queueRemoveOp(id: string): { op: 'remove'; id: string } {
  return { op: 'remove', id }
}

/** 切档（改排队 / 改插话）。 */
export function queueSteerOp(id: string, placement: Placement): { op: 'steer'; id: string; placement: Placement } {
  return { op: 'steer', id, placement }
}

/** 「切到另一种投递方式」这一下：载荷由当前档位决定。 */
export function togglePlacementOp(item: QueuedInput): { op: 'steer'; id: string; placement: Placement } {
  return queueSteerOp(item.id, flippedPlacement(item.placement))
}

/**
 * 行内编辑的提交：内容没变或为空 ⇒ **null**（不写日志；core 也会拒空内容）。
 * 返回载荷时由调用方负责把行恢复成展示态。
 */
export function queueEditCommit(
  item: QueuedInput,
  draft: string,
): { op: 'edit'; id: string; content: string } | null {
  const content = draft.trim()
  if (content === '' || content === item.content) return null
  return { op: 'edit', id: item.id, content }
}

/** dock 头部的计数文案（旧页 `'待发 ' + n + ' 条'`）。 */
export function queueCountText(count: number): string {
  return `待发 ${count} 条`
}
