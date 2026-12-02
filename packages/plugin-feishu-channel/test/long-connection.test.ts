import { describe, expect, it } from 'vitest'

import type { 飞书配置 } from '../src/config.ts'
import { 建长连接, 官方Sdk依赖, 接收消息事件, type 长连接依赖 } from '../src/long-connection.ts'

/** 长连接接缝（L-01 首片）：SDK 被关进一个文件，这条测「事件进来之后做什么」与 3 秒纪律。 */

const 配置: 飞书配置 = {
  enabled: true,
  appId: 'cli_0123456789abcdef',
  appSecret: 'sec',
  allowFrom: ['ou_a'],
  allowFromIdType: 'open_id',
  groupTrigger: 'prefix',
  triggerPrefix: '大罗',
  botOpenId: '',
  daluoBaseUrl: 'http://127.0.0.1:3000',
  daluoToken: '',
}

const 假依赖 = (): { 依赖: 长连接依赖; 收到: unknown[]; 启动次数: () => number } => {
  const 收到: unknown[] = []
  let 启动 = 0
  return {
    收到,
    启动次数: () => 启动,
    依赖: {
      create(_config, 处理) {
        // 假 SDK 的语义：事件到达就调 handler；handler 必须是同步的
        return {
          start() {
            启动++
            处理({ schema: '2.0', header: { event_type: 接收消息事件 }, event: {} })
          },
          close() {
            /* 无操作 */
          },
        }
      },
    },
  }
}

describe('飞书长连接接缝', () => {
  it('建长连接把配置的 appId/appSecret 交给依赖，start 才真正开始', () => {
    let 用到: { appId: string; appSecret: string } | undefined
    const 依赖: 长连接依赖 = {
      create(config, 处理) {
        用到 = config
        return { start: () => 处理({ 事件: 1 }), close: () => undefined }
      },
    }
    const 客户端 = 建长连接(依赖, 配置, () => undefined)
    expect(用到).toEqual({ appId: 'cli_0123456789abcdef', appSecret: 'sec' })
    客户端.start()
  })

  it('★ 3 秒纪律：handler 只入队——处理函数不返回 promise，连接不 await 它', () => {
    const 收到: unknown[] = []
    let 启动了 = 0
    const 依赖: 长连接依赖 = {
      create(_config, 处理) {
        return {
          start() {
            启动了++
            // 模拟 SDK 回调：handler 同步返回（返回 undefined，不是 promise）
            const 返回 = 处理({ 事件: 'x' })
            expect(返回).toBeUndefined()
            收到.push('已返回')
          },
          close: () => undefined,
        }
      },
    }
    const 客户端 = 建长连接(依赖, 配置, (data) => {
      // 入队：同步、不 await
      收到.push(data)
    })
    客户端.start()
    expect(启动了).toBe(1)
    expect(收到).toEqual([{ 事件: 'x' }, '已返回'])
  })

  it('假依赖路径：事件真的被转交（这条不碰网络、不装 SDK 也能跑）', () => {
    const 假 = 假依赖()
    const 客户端 = 建长连接(假.依赖, 配置, (data) => {
      假.收到.push(data)
    })
    expect(假.启动次数()).toBe(0)
    客户端.start()
    expect(假.启动次数()).toBe(1)
    expect(假.收到).toHaveLength(1)
  })
})

describe('官方 SDK 接缝', () => {
  it('★ 构造 + close 不抛（SDK 确实有 close；未 start 时不建连）', () => {
    const 依赖 = 官方Sdk依赖({ onError: () => undefined })
    const 客户端 = 依赖.create({ appId: 'cli_x', appSecret: 'sec' }, () => undefined)
    expect(() => { 客户端.close() }).not.toThrow()
  })
})

describe('3 秒纪律（运行时兜住类型管不住的 async handler）', () => {
  it('★ 处理器返回 Promise ⇒ onError 报错（SDK 会 await 它 ⇒ 超时重推）', () => {
    const 错误: Error[] = []
    const 依赖: 长连接依赖 = {
      create(_c, 处理) {
        return { start: () => { void 处理({ 事件: 1 }) }, close: () => undefined }
      },
    }
    const 客户端 = 建长连接(依赖, 配置, async () => { await Promise.resolve() }, {
      onError: (e) => 错误.push(e),
    })
    客户端.start()
    expect(错误.map((e) => e.message).join()).toContain('Promise')
  })
})
