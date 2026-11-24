/**
 * `GET /live`（拆 `server.ts`，第 11 刀）：**这次 run 的过程态 SSE**（流式增量 + 命令过程帧）。
 *
 * **搬运动机**：这一条只认「当前根 + 广播面」两件事。广播面本身已搬去 `live-hub.ts`
 * （两个生产者：`/chat` 的增量与进程级命令流；一个消费者：这里）——载体里只剩一行 spread，
 * `/chat` 与 `/live` 之间不再共享任何可变局部量。
 *
 * **与 `/events` 的分工**：`/events` 跟**日志**（已落盘的事实，可重放、有游标）；`/live` 跟**过程**
 * （还没落盘的增量，可丢、无游标、断线不补）——所以这里没有 `since`，连上就是"从现在起"。
 *
 * **三条纪律**：
 * 1. **队列有界可丢**（`MAX_LIVE_QUEUE`）：满了就不收，计数由广播方记，收尾的 `done` 帧里如实报
 *    `dropped`——静默丢帧会让"页面少了一段"变成查不出的悬案。
 * 2. **首帧带当前在跑的命令**（`G2-44`）：页面在命令跑到一半时连上来也要立刻看到进度，
 *    否则长命令下就是几秒到几十秒的黑屏。
 * 3. **取消/断连都要 stop()**：不清心跳定时器就是永久泄漏（`/events` 当初的同一课）。
 */
import { 命令流 } from '@daluo/core/internal'

import { HEARTBEAT_FRAME, HEARTBEAT_MS, resolveSessionFile } from './events.ts'
import { json } from './http-primitives.ts'
import type { LiveHub } from './live-hub.ts'
import type { RouteDef } from './routes.ts'
import { sessionsDirOf } from './session-summaries.ts'

export interface LiveRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 广播面（订阅者表 + 丢帧计数；`/chat` 与命令流往里投帧）。 */
  readonly hub: LiveHub
}

export function liveRoutes(deps: LiveRoutesDeps): RouteDef[] {
  const root = deps.root
  const { hub } = deps
  return [
    {
      method: 'GET',
      path: '/live',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        if (name === '') return json(400, { error: '缺 session', code: 'bad-request' })
        let file: string
        try {
          // 与 /events 同一道路径门（用户可控文件名就那几处）
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        const encoder = new TextEncoder()
        const queue: string[] = []
        const MAX_LIVE_QUEUE = 1024
        let closed = false
        let target: ReadableStreamDefaultController<Uint8Array> | undefined
        const flush = (): void => {
          const c = target
          if (c === undefined || closed) return
          while (queue.length > 0 && (c.desiredSize ?? 1) > 0) {
            try {
              c.enqueue(encoder.encode(queue.shift()!))
            } catch {
              closed = true // 流已关/取消：停止投递（现实的收尾走 abort 那条路）
              return
            }
          }
        }
        const send = (frame: string): boolean => {
          if (closed) return false
          if (queue.length >= MAX_LIVE_QUEUE) return false // **可丢**：满了就不收，计数由广播方记
          queue.push(frame)
          flush()
          return true
        }
        const subscribers = hub.subscribers.get(file) ?? new Set<typeof send>()
        subscribers.add(send)
        hub.subscribers.set(file, subscribers)
        const cleanup = (): void => {
          closed = true
          subscribers.delete(send)
          if (subscribers.size === 0) hub.subscribers.delete(file)
        }
        // 心跳：探活 + 让「连上了」可见（一帧注释，客户端不必等到第一段文字）
        const beat = setInterval(() => {
          void send(HEARTBEAT_FRAME)
        }, HEARTBEAT_MS)
        const stop = (): void => {
          cleanup()
          clearInterval(beat)
        }
        // 客户端断开（适配器把 node 'close' 转成 request.signal）
        request.signal.addEventListener('abort', () => {
          stop()
          try {
            target?.close()
          } catch {
            /* 已经关了 */
          }
        }, { once: true })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            target = controller
            send(': live\n\n')
            // 目标会话此前不可见时排队的界面请求（issue #89）：连上就补发、取走即删（只展示一次）。
            for (const payload of hub.取走界面请求(file)) send(`data: ${JSON.stringify(payload)}\n\n`)
            // 首帧带**当前在跑的命令**（`G2-44`）：页面在命令跑到一半时连上来，也能立刻看到
            // 「谁在跑、跑到哪儿了」（否则要等下一块输出，长命令下那是几秒甚至几十秒的黑屏）。
            for (const 在跑 of 命令流().在跑(file)) send(`data: ${JSON.stringify({ 命令: { kind: '命令起', toolCallId: 在跑.toolCallId, 会话: 在跑.会话, command: 在跑.command, ...(在跑.cwd !== undefined ? { cwd: 在跑.cwd } : {}), at: 在跑.startedAt, 已有: 在跑.尾部 } })}\n\n`)
          },
          pull() {
            flush()
          },
          // **消费者取消**（seam 的唯一取消方式）：不清心跳就是永久泄漏（/events 当初的同一课）
          cancel() {
            stop()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
            connection: 'keep-alive',
          },
        })
      },
    },
  ]
}
