/**
 * 会话**事件读**两条（拆 `server.ts`，第 7 刀）：`GET /events`（SSE 跟随）与 `GET /page`（分页快照）。
 *
 * **搬运动机**：这两条只认「当前根」一件事——路径门（`resolveSessionFile`）之后全是读侧派生，
 * 与 `/chat`、工具装配、ask 通道都不相干。SSE 的跟随/心跳/背压实现早在 `events.ts`，这里只是它的
 * HTTP 声明（谁在什么条件下开流、401/404 怎么说）。
 *
 * **两条纪律**：
 * 1. `/events` 允许订阅**尚未创建**的会话（UI 会在会话创建前就订阅），`/page` 不允许——快照读拿一个
 *    空账只会掩盖拼错的会话名。这条差别在搬出前就写着，别在后续改动里统一掉。
 * 2. 分页游标是**半开窗口 + seq 单调**：`prevFrom` 是本页首条 seq（不是"首条−limit 钳 1"），
 *    钳位会破坏半开不变量 ⇒ 翻页会重或漏。
 */
import { basename } from 'node:path'

import { EventLog } from '@daluo/core'

import { HEARTBEAT_FRAME, HEARTBEAT_MS, RESET_FRAME, followSession, resolveSessionFile } from './events.ts'
import { json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { sessionsDirOf } from './session-summaries.ts'

/** 分页单页上限（spec/web-transport.md §6）：有界——分页的意义就是传输窗口，不设限等于没分页。 */
const MAX_PAGE_LIMIT = 1000

export interface EventsRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
}

export function eventsRoutes(deps: EventsRoutesDeps): RouteDef[] {
  const root = deps.root
  return [
    {
      method: 'GET',
      path: '/events',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 游标：query `since` 优先，其次浏览器断线自动带的 `Last-Event-ID`（两者同义）。
        const rawSince = url.searchParams.get('since') ?? request.headers.get('last-event-id') ?? '0'
        const since = Number(rawSince)
        if (!Number.isFinite(since) || since < 0) return json(400, { error: `since 非法：${rawSince}` })

        const encoder = new TextEncoder()
        // 两条中止来源合并：①客户端断开（适配器把 node 'close' 转成 request.signal）
        // ②**消费者 cancel()**（`response.body.cancel()`）——后者是 seam 的唯一取消方式，
        // 自审实测过：cancel() 空实现时轮询+心跳会永久泄漏、进程挂住。
        const ac = new AbortController()
        // 背压等待的唤醒者：`pull()`（消费者腾出空间）与 `cancel()`（取消）共用这一格
        let wake: (() => void) | undefined
        const onReqAbort = (): void => ac.abort()
        request.signal.addEventListener('abort', onReqAbort, { once: true })
        const stream = new ReadableStream<Uint8Array>(
          {
            start(controller) {
              let closed = false
              const send = (frame: string): void => {
                if (closed) return
                try {
                  controller.enqueue(encoder.encode(frame))
                } catch {
                  // 防御性不变量（现实路径不可达——enqueue 只在流已关/取消时抛，而那两条路都会先 abort）：
                  // enqueue 失败 ⇒ 中止。只置 closed 的话，closed 仅拦住后续 enqueue、拦不住
                  // followSession 的读/轮询主循环（canAccept 看 closed 但循环仍 100% 空转），finally 永不执行。
                  closed = true
                  ac.abort()
                }
              }
              const beat = setInterval(() => send(HEARTBEAT_FRAME), HEARTBEAT_MS)
              // **背压**：队列满（HWM=1）就返回 false → followSession 暂停（游标不前进，既不丢帧也不堆积）
              const canAccept = (): boolean => !closed && (controller.desiredSize ?? 1) > 0
              // **唤醒源**：消费者读走 → `pull()` 被调 → 唤醒 followSession 的背压等待。
              // 少了这一环，队列腾空就没有唤醒源，followSession 只能等下一次轮询 ⇒ 重放被限速到 ~8 帧/秒
              // （自审实测：1000 事件 125 秒；`canAccept` 恒 true 时只要 2ms）。
              // 窗口分析：`canAccept()` 返回 false 到 `demand()` 内重查 desiredSize 之间**没有 await**，
              // 且重查已确认队列非满就立刻返回，故不存在「错过唤醒而永久挂住」的窗口。
              const demand = (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
                // 已中止 / 已关闭 / 队列其实还有空间 → 立刻继续。
                // 重查 `desiredSize` 关掉了竞态窗口：从 `canAccept()` 返回 false 到这里**没有 await**，
                // 消费者回调插不进来；此后若消费者读走，`pull()` 会唤醒我们。
                if (signal.aborted || closed || (controller.desiredSize ?? 1) > 0) { resolve(); return }
                // **中止也要解开这个等待**：否则「队列满 + 断连」会让 followSession 永远卡在这里，
                // 心跳定时器、连接、fiber 一起泄漏。等待本身挂 abort（不依赖 cancel 与 demand 的调用顺序）。
                const onAbort = (): void => { wake = undefined; resolve() }
                signal.addEventListener('abort', onAbort, { once: true })
                wake = (): void => { signal.removeEventListener('abort', onAbort); resolve() }
              })
              void followSession(file, {
                since,
                onFrame: send,
                signal: ac.signal,
                canAccept,
                nextDemand: demand,
                onReset: () => send(RESET_FRAME),
              })
                .catch(() => undefined)
                .finally(() => {
                  clearInterval(beat)
                  request.signal.removeEventListener('abort', onReqAbort)
                  closed = true
                  try { controller.close() } catch { /* 已关 */ }
                })
            },
            pull() {
              const w = wake
              wake = undefined
              w?.() // 消费者腾出空间 → 唤醒背压等待（队列满时这是唯一的唤醒源）
            },
            cancel() {
              ac.abort() // 消费者取消 → 与断连同一条路：停止轮询、清定时器（等待由 demand 的 abort 监听解开）
            },
          },
          // HWM=1：队列里最多压 1 个 chunk，背压立刻生效（内存上界 ≈ 一个 chunk + 新增字节）
          { highWaterMark: 1 },
        )
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            // 任何中间层都别缓冲事件流（spec §5；若将来引入压缩，必须把 text/event-stream 排除）
            'x-accel-buffering': 'no',
          },
        })
      },
    },
    {
      method: 'GET',
      path: '/page',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        const rawLimit = url.searchParams.get('limit') ?? '100'
        const limit = Number(rawLimit)
        const rawFrom = url.searchParams.get('from')
        const from = rawFrom === null ? undefined : Number(rawFrom)
        const rawBefore = url.searchParams.get('before')
        const before = rawBefore === null ? undefined : Number(rawBefore)
        // 有界 + fail loud（不静默回落——回落会让「我明明传了 5000」变成查不出的悬案）
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
          return json(400, { error: `limit 非法：${rawLimit}（1-${MAX_PAGE_LIMIT} 的整数）` })
        }
        if (from !== undefined && (!Number.isInteger(from) || from < 1)) {
          return json(400, { error: `from 非法：${rawFrom}（正整数）` })
        }
        if (before !== undefined && (!Number.isInteger(before) || before < 1)) {
          return json(400, { error: `before 非法：${rawBefore}（正整数）` })
        }
        if (from !== undefined && before !== undefined) {
          return json(400, { error: 'from 与 before 是两个方向的游标，只能传一个' })
        }
        // 与 daluo ls 同款：容忍末行残尾（读侧分页不因 torn tail 拒掉整个会话）。
        // 传输分页、内存全量读：JSONL 无行偏移索引（spec §6 如实记），本机单用户可接受。
        const log = await EventLog.restore(file, { onTruncated: () => undefined })
        const events = log.snapshot()
        const total = events.length > 0 ? events[events.length - 1]!.seq : 0
        // seq 密度由存储层硬校验（seq === 前一条 + 1，loadEvents 非单调即拒）⇒ 下标即 seq-1。
        // 前向：[from, from+limit)；后向：[max(1, before-limit), before)（排他终点——起点−limit 再钳 1
        // 会与本页重叠，钳位破坏半开不变量）；缺省：末尾 limit 条（入口页一次一跳）。
        let window: typeof events
        if (before !== undefined) {
          const end = Math.min(before - 1, events.length)
          window = events.slice(Math.max(0, end - limit), end)
        } else if (from !== undefined) {
          window = events.slice(from - 1, from - 1 + limit)
        } else {
          window = events.slice(Math.max(0, events.length - limit))
        }
        const firstSeq = window.length > 0 ? window[0]!.seq : null
        const lastSeq = window.length > 0 ? window[window.length - 1]!.seq : null
        // 链式游标（翻页不重不漏的唯一保证）：半开窗口 + seq 单调 ⇒ 任意链拼接 = 整份日志。
        // prevFrom = 本页首条 seq（即上一页的 before 值）——不是「首条−limit 钳 1」，见上。
        const nextFrom = lastSeq !== null && lastSeq < total ? lastSeq + 1 : null
        const prevFrom = firstSeq !== null && firstSeq > 1 ? firstSeq : null
        return json(200, {
          session: basename(file),
          events: window,
          firstSeq,
          lastSeq,
          total,
          prevFrom,
          nextFrom,
        })
      },
    },
  ]
}
