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

/** 生产实现：**唯一** import 官方 SDK 的地方。 */
export function 官方Sdk依赖(): 长连接依赖 {
  return {
    create({ appId, appSecret }, 处理) {
      const wsClient = new Lark.WSClient({ appId, appSecret, loggerLevel: Lark.LoggerLevel.info })
      const 分发 = new Lark.EventDispatcher({}).register({
        [接收消息事件]: (data: unknown) => {
          // 只转交、不 await：handler 必须立刻返回（3 秒限制）
          处理(data)
        },
      })
      return {
        start() {
          // SDK 的 start 返回 promise；连接失败由 SDK 自己的日志与重连处理，这里不吞错也不 await
          void wsClient.start({ eventDispatcher: 分发 })
        },
        close() {
          // SDK 没有公开 close；进程退出时连接随进程消失（单实例部署，见 spec 的集群模式说明）
        },
      }
    },
  }
}

/** 按配置建长连接（不启动）：把「配置 → 客户端」这段做成可测的一步。 */
export function 建长连接(依赖: 长连接依赖, 配置: 飞书配置, 处理: 事件处理): 长连接客户端 {
  return 依赖.create({ appId: 配置.appId, appSecret: 配置.appSecret }, 处理)
}
