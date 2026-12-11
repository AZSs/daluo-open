/**
 * 会话日志的**原子读改写**（issue #27，`spec/event-log.md`「整体串行」）。
 *
 * 服务端每个请求各造一个 `EventLog` 实例（`runningLogs` 没命中时 `restore` 一次）。`append` 只保证
 * 「落盘那一步」串行，而端点要的是「**读状态 → 按状态算事件 → append** 整段」——两个并发请求各读一次
 * 旧态、各自通过 `seq === lastSeq + 1`、各自落盘，会话就被写成 `[1,2,3,3]`，随后 `restore` 判 corrupt
 * （真机：`daluo serve` + 两条并发 `POST /queue`，两个都 200，`daluo ls` 立刻 `[corrupt]`）。
 *
 * 所以：**取实例这一步必须在闸里面**。闸按规范化文件路径分（`withLogLock`），跨实例共享，可重入——
 * 回调里再 `append` 不会自己等自己。
 */
import { EventLog, withEventLogWriteLock } from '@daluo/core'

/**
 * 在这份会话日志的写入闸里跑 `work`，交给它**当下**的实例。
 *
 * `running` 给了就先看活实例：跑着的那一轮的 `onAppend` 订阅挂在那份实例上，另开一份会让它
 * **看不见**这次入队/改名（`/queue` 的原话：跑着就写那条活日志）。没传（或没命中）才现读盘。
 */
export function withSessionLog<T>(
  file: string,
  work: (log: EventLog) => Promise<T>,
  running?: ReadonlyMap<string, EventLog>,
): Promise<T> {
  return withEventLogWriteLock(file, async () => {
    const log = running?.get(file) ?? (await EventLog.restore(file, { onTruncated: () => undefined }))
    return work(log)
  })
}
