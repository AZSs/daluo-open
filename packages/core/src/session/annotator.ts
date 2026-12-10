/**
 * 会话事件的**单一写入串行器**（`annotate`）——从 `agent/runner.ts` 拆出（`G10-05` 源码预算：
 * runner 顶在自己 ceiling 上；这块是纯函数、只依赖 EventLog）。
 *
 * **为什么必须只有一条链**：工具会在执行中 append 事件（`goal/set`、`todo/update`、`subagent/start`），
 * 而 `tool-dispatch` 的 `tool/intent`（`P0-1`）也是**并发**写的——两条各自 `log.nextSeq()` 的链会取到
 * 同一个 seq（实测：同批 `goal` + `todo_write` ⇒ `EventLog: seq 不单调`）。所以装配方只建一份，
 * 工具与 dispatch 共用（`tool-dispatch.ts` 的 `annotate` 配置项即这条链）。
 */
import { withLogLock, type EventLog } from './event-log.ts'
import type { SessionEvent } from './event/schema.ts'
import type { EventBody } from '../agent/tools/subagent.ts'

/** 串行 annotator：向主会话 append 一个事件（自动补 sessionId/seq/ts，返回的 promise 是排队结果）。 */
export function makeAnnotator(log: EventLog): (event: EventBody) => Promise<void> {
  return (event) =>
    /**
     * 与 `EventLog.append` / TeamService 的读改写共用**同一把按日志路径分键的写闸**。
     *
     * 不能再用私有 promise 链：那会与 `withLogLock` 形成两把锁，按相反顺序获取时死锁
     * ——外部 annotator 先占链、TeamService 先占日志锁，双方都在等对方的 append（GitHub #124 回归）。
     * 锁本身可重入：TeamService 在锁内调 append 会就地执行；失败不会毒化后续（byKey 尾巴吞异常）。
     */
    withLogLock(log.file, async () => {
      const sessionId = log.state.sessionId
      if (!sessionId) throw new Error('annotate: 日志无 sessionId（缺 session/created）')
      const seq = log.nextSeq()
      await log.append({ ...event, sessionId, seq, ts: new Date().toISOString() } as SessionEvent)
    })
}
