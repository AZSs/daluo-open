/**
 * 飞书长连接的**最小接缝**（`spec/im-channels.md`）。
 *
 * 为什么需要这层：长连接不是公开协议，只能走官方 SDK（`@larksuiteoapi/node-sdk`）。把 SDK 关进
 * 一个文件里，其它逻辑用注入的 `长连接依赖`，于是「事件进来做什么」可以在没有网络、没有 SDK 的情况下测。
 *
 * **3 秒纪律**（平台硬限制：handler 3 秒内完成且不抛，否则超时重推）：
 * `处理` 必须是**同步的入队动作**，不许在里面 await 一轮对话。这里不 await 它的返回值，
 * 也不提供「等 run 结束」的口子——真需要等待的活必须由调用方在队列里做。
 */
import * as Lark from '@larksuiteoapi/node-sdk'

import type { 飞书配置 } from './config.ts'

/** 一条入站事件（SDK 已解出明文；形状以官方文档为准，未核实处以 `unknown` 收）。 */
export type 事件处理 = (data: unknown) => void

export interface 长连接客户端 {
  /** 启动；返回即表示"已发起连接"，不保证已连上（SDK 语义）。 */
  start(): void
  close(): void
}

/** 注入面：测试给假实现，生产给 `官方Sdk依赖()`。 */
export interface 长连接依赖 {
  create(config: { appId: string; appSecret: string }, 处理: 事件处理): 长连接客户端
}

/** 事件类型（官方文档：`im.message.receive_v1`）。 */
export const 接收消息事件 = 'im.message.receive_v1'

/** 连接生命周期回调（由宿主接日志/状态页；不传也必须能跑）。 */
export interface 长连接回调 {
  readonly onError?: (err: Error) => void
  readonly onReady?: () => void
}

/**
 * 生产实现：**唯一** import 官方 SDK 的地方。
 *
 * `onError` 必须接：连不上/被断开是运维最需要看见的事实，`void start()` 把它吞掉等于
 * 「看起来在跑其实没连上」——那正是本仓反复记过的假信息形态。`start` 的 rejection 也一并转成 `onError`。
 */
export function 官方Sdk依赖(回调: 长连接回调 = {}): 长连接依赖 {
  return {
    create({ appId, appSecret }, 处理) {
      const 报错 = (e: unknown): void => {
        if (回调.onError !== undefined) 回调.onError(e instanceof Error ? e : new Error(String(e)))
      }
      const wsClient = new Lark.WSClient({
        appId,
        appSecret,
        loggerLevel: Lark.LoggerLevel.info,
        ...(回调.onError === undefined ? {} : { onError: 报错 }),
        ...(回调.onReady === undefined ? {} : { onReady: 回调.onReady }),
      })
      const 分发 = new Lark.EventDispatcher({}).register({
        [接收消息事件]: (data: unknown) => {
          // 只转交、不 await：handler 必须立刻返回（3 秒限制）
          处理(data)
        },
      })
      return {
        start() {
          // 不在 handler 里阻塞，但**失败必须可见**：start 的 rejection 转成 onError
          wsClient.start({ eventDispatcher: 分发 }).catch(报错)
        },
        close() {
          // SDK 有公开 `close()`：关连接并清掉重连循环（不关会在进程退出前一直重连）
          wsClient.close()
        },
      }
    },
  }
}

/**
 * 按配置建长连接（不启动）。
 *
 * **运行时兜住 3 秒纪律**：TS 允许把 `async` 函数赋给返回 `void` 的类型，而 SDK 会 `yield` handler 的
 * 返回值（返回 promise 就被 await ⇒ 直接踩超时重推）。所以这里检查返回值是不是 thenable，
 * 是就报错——类型管不住的事，运行时管。
 */
export function 建长连接(
  依赖: 长连接依赖,
  配置: 飞书配置,
  处理: 事件处理,
  回调: 长连接回调 = {},
): 长连接客户端 {
  const 包 = (data: unknown): void => {
    const 返回: unknown = 处理(data)
    if (返回 !== null && typeof 返回 === 'object' && typeof (返回 as { then?: unknown }).then === 'function') {
      回调.onError?.(
        new Error('事件处理返回了 Promise——handler 里不许 await（飞书要求 3 秒内返回，否则超时重推）'),
      )
      // async 处理器即使被拒绝也不算"没发生"：挂 catch，别让未处理拒绝把进程带走
      ;(返回 as Promise<unknown>).catch((e: unknown) => {
        回调.onError?.(e instanceof Error ? e : new Error(String(e)))
      })
    }
  }
  return 依赖.create({ appId: 配置.appId, appSecret: 配置.appSecret }, 包)
}
