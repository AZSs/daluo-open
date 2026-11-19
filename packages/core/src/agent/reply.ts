/**
 * run 的 `reply` 取法（从 `runner.ts` 拆出：那边顶着 1297 行 ceiling，issue #58 又必须加边界信息）。
 *
 * **取的是本轮最后一条 assistant 文本**（issue #58）：`自seq` = 本 run 的起始 seq（`runStartSeq`）。
 * 为什么不能扫整个会话：本轮若零文本（全是工具调用）且被 repeat/denial/预算熔断停下，`reply` 会取到
 * **上一轮**的文本——字段（stopReason）没错、内容错位，宿主展示出来像「这轮被拦了却答了上一轮的问题」。
 * 本轮没有 assistant 文本 ⇒ 空串，由调用方按 stopReason 生成说明。
 *
 * **为什么按事件 seq 而不是 `messages.length` 快照**（第一版踩到）：压缩会**重写** fold 态消息
 * （旧的被折叠掉），消息下标会缩到起始下标之前 ⇒ 用下标窗口会扫空、reply 变空（`runner-overflow`
 * 的真实恢复用例当场红）。事件日志只增不删，seq 窗口在压缩前后都成立。
 */
import type { EventLog } from '../session/event-log.ts'
import { isTextPart } from '../session/event/schema.ts'

export function lastAssistantText(log: EventLog, 自seq: number): string {
  const events = log.snapshot()
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e === undefined || e.seq <= 自seq) break
    if (e.type !== 'message/assistant') continue
    const text = e.content.filter(isTextPart).map((p) => p.text).join('')
    if (text) return text
  }
  return ''
}
