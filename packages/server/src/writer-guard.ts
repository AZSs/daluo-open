/**
 * 「这个会话此刻能不能由我写」的**唯一判定**（在跑 / 别的进程正在写）。
 *
 * 为什么抽出来：这段判定在 `session-routes.ts` 里原样出现过 5 次（fork / rename / archive / labels /
 * delete），`server.ts` 又给 `/goal` 组装过一次（`busyReason`）。5 份手抄的短路顺序一旦漂移，
 * 「同一个会话，改名说在跑、改标签说可以」这种自相矛盾就没法查。`scripts/source-budget.json` 里
 * 那条「再加第三处用户写入口就抽 helper」的触发条件，在这里落地。
 *
 * 判定顺序（有意，别改）：
 * 1. 本进程：run 注册表 ∪ `runningLogs` ∪ ask 通道 —— 任一命中就是「该会话正在跑」；
 * 2. 都不命中才问**跨进程写者锁**（`liveWriterPid`，一次文件读）——另一个 serve/CLI 正在写时也拦。
 *
 * 与 issue #27 的关系：把判定搬进写入闸里再判一次，才是原子的——「判完不忙 → 我照写」中间的窗口里
 * 那一轮可能刚好起来（`withSessionLog` 的调用点做了这件事）。
 */
import { liveWriterPid, writerBusyMessage } from '@daluo/core/internal'

export interface WriterGuardDeps {
  /** 这个会话文件此刻在跑吗（只有活动根问得出答案）。 */
  readonly runningOf: (file: string) => boolean
  /** 本进程正在写的会话日志（`/chat` 期间持有，按 logFile 索引）。 */
  readonly runningLogs: ReadonlyMap<string, unknown>
  /** 本进程的 ask 通道（有通道 = 这个会话正在跑）。 */
  readonly channels: ReadonlyMap<string, unknown>
}

/** 忙的**原话**（`undefined` = 可以写）。调用方自己拼「等这一轮结束再改它」之类的前缀。 */
export function writerBusyReason(deps: WriterGuardDeps, file: string): string | undefined {
  if (deps.runningOf(file) || deps.runningLogs.has(file) || deps.channels.has(file)) return '该会话正在跑'
  const pid = liveWriterPid(file)
  return pid === undefined ? undefined : writerBusyMessage(pid)
}
