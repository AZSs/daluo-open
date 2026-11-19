/**
 * 会话事件的**单一写入串行器**（`annotate`）——从 `agent/runner.ts` 拆出（`G10-05` 源码预算：
 * runner 顶在自己 ceiling 上；这块是纯函数、只依赖 EventLog）。
 *
 * **为什么必须只有一条链**：工具会在执行中 append 事件（`goal/set`、`todo/update`、`subagent/start`），
 * 而 `tool-dispatch` 的 `tool/intent`（`P0-1`）也是**并发**写的——两条各自 `log.nextSeq()` 的链会取到
 * 同一个 seq（实测：同批 `goal` + `todo_write` ⇒ `EventLog: seq 不单调`）。所以装配方只建一份，
 * 工具与 dispatch 共用（`tool-dispatch.ts` 的 `annotate` 配置项即这条链）。
 */
import type { EventLog } from './event-log.ts'
import type { SessionEvent } from './event/schema.ts'
import type { EventBody } from '../agent/tools/subagent.ts'

/** 串行 annotator：向主会话 append 一个事件（自动补 sessionId/seq/ts，返回的 promise 是排队结果）。 */
export function makeAnnotator(log: EventLog): (event: EventBody) => Promise<void> {
  let chain: Promise<void> = Promise.resolve()
  return (event) => {
    const run = async (): Promise<void> => {
      const sessionId = log.state.sessionId
      if (!sessionId) throw new Error('annotate: 日志无 sessionId（缺 session/created）')
      const seq = log.nextSeq()
      await log.append({ ...event, sessionId, seq, ts: new Date().toISOString() } as SessionEvent)
    }
    /**
     * **失败不毒化整条链**（issue #53）：`chain.then(run)` 在 run 抛错后变成 rejected，后续
     * `.then(onFulfilled)` 会跳过 onFulfilled ⇒ 本会话之后**所有** annotate 直接 reject（原始错误还被吞）。
     * `then(run, run)`：上一次失败也照常跑本次，失败本身仍由**本次调用返回的 promise** 上报。
     */
    chain = chain.then(run, run)
    return chain
  }
}
