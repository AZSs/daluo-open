/**
 * `/live` 的**广播面**（`spec/streaming.md` / `spec/command-stream.md` 的 `G2-44`）：
 * 「这次 run 的增量帧发到哪几个连接」这件事的唯一持有者。
 *
 * **为什么单独成文件**（拆 `server.ts`，第 11 刀）：广播有两个生产者——`/chat` 的流式增量
 * 与**进程级**的命令流登记——而消费者只有 `/live` 一条 SSE。三处各持一半状态时，谁都能悄悄
 * 多一个 `Map`；收成一处之后，「谁在广播、广播到哪、丢了几帧」只有这一份答案。
 *
 * **两条纪律**：
 * 1. **广播是旁路**：无订阅者直接返回，绝不因为"没人听"改变主流程（`/chat` 不该被 UI 拖住）。
 * 2. **可丢要说出来**：订阅方队列满时这一帧丢掉并计数（`dropped`），由 `/chat` 收尾时的 `done` 帧
 *    如实报给页面——静默丢帧会让"页面少了一段文字"变成查不出的悬案。
 */
import { 命令流 } from '@daluo/core/internal'

/** 一帧的投递函数：返回 `false` 表示**这一帧被丢**（订阅方队列满），由广播方计数。 */
export type LiveSend = (frame: string) => boolean

export interface LiveHub {
  /** 订阅者表（键 = 会话日志文件路径，与 `/live`、`/events` 同一个键）。 */
  readonly subscribers: Map<string, Set<LiveSend>>
  /** 每个会话**丢掉**的帧数（`/chat` 收尾时随 `done` 帧报给页面）。 */
  readonly dropped: Map<string, number>
  /** 按会话广播一帧；无订阅者时直接返回。 */
  broadcast(sessionFile: string, payload: Record<string, unknown>): void
  /** 摘掉命令流订阅（服务关闭时调；登记本身是进程级的，不归服务）。 */
  dispose(): void
}

export function createLiveHub(): LiveHub {
  const subscribers = new Map<string, Set<LiveSend>>()
  const dropped = new Map<string, number>()
  const broadcast = (sessionFile: string, payload: Record<string, unknown>): void => {
    const subs = subscribers.get(sessionFile)
    if (subs === undefined || subs.size === 0) return
    const frame = `data: ${JSON.stringify(payload)}\n\n`
    for (const send of [...subs]) {
      if (!send(frame)) dropped.set(sessionFile, (dropped.get(sessionFile) ?? 0) + 1)
    }
  }
  // **命令过程帧 → /live**：命令流的登记是**进程级**的（同 `/tasks` 读 `backgroundRegistry()` 的形状），
  // 所以订阅在装配处挂一次，按帧里的 `会话`（= 日志文件路径）转进那条过程态通道。
  const 退订命令流 = 命令流().订阅((帧) => broadcast(帧.会话, { 命令: 帧 }))
  return { subscribers, dropped, broadcast, dispose: 退订命令流 }
}
