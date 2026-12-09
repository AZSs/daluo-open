import { describe, expect, it } from 'vitest'

import type { BindingStore, ChannelBinding } from '@daluo/channel'

import { apply, PLUGIN_NAME, type 飞书插件依赖, type 飞书插件宿主 } from '../src/plugin.ts'
import type { 长连接依赖 } from '../src/long-connection.ts'

/** 插件入口：坏配置 fail loud、启动连接、入站交给桥、状态页列绑定、dispose 幂等。 */

const 好配置 = {
  appId: 'cli_0123456789abcdef',
  appSecret: 'sec',
  allowFrom: ['ou_alice'],
  allowFromIdType: 'open_id',
  groupTrigger: 'all',
}

const 搭 = () => {
  const 发出: { conversationId: string; text: string }[] = []
  const 调用: string[] = []
  const 绑定: BindingStore & { 全部: () => Promise<Record<string, ChannelBinding>> } = {
    get: () => ({ sessionFile: 's-0.jsonl', lastUsedAt: 't' }),
    put: () => undefined,
    全部: async () => ({ 'group:oc_1': { sessionFile: 's-0.jsonl', lastUsedAt: 't' } }),
  }
  let 处理: ((data: unknown) => void) | undefined
  let 启动 = 0
  let 关闭 = 0
  const 长连接: 长连接依赖 = {
    create(_c, h) {
      处理 = h
      return { start: () => { 启动++ }, close: () => { 关闭++ } }
    },
  }
  const 依赖: 飞书插件依赖 = {
    发送器: { send: async (to) => { 发出.push({ ...to }) } },
    客户端: { 跑一轮: async (prompt) => { 调用.push(prompt); return { reply: '绿了', logFile: 's-1.jsonl', deniedWithoutChannel: 0, interrupted: false } } },
    绑定,
    长连接,
    配置目录: '/tmp/unused',
    现在: () => 0,
  }
  const 页面: { 当前?: () => unknown } = {}
  let 注销 = 0
  const ctx: 飞书插件宿主 = {
    logger: { info: () => undefined, warn: () => undefined },
    pluginPage: {
      json(entry) {
        页面.当前 = entry.get
        return () => { 注销++ }
      },
    },
  }
  return { ctx, 依赖, 发出, 调用, 页面, get 启动() { return 启动 }, get 关闭() { return 关闭 }, get 注销() { return 注销 }, 事件: (d: unknown) => 处理?.(d) }
}

const 拍平事件 = (): unknown => ({
  event_id: 'ev_1',
  event_type: 'im.message.receive_v1',
  create_time: '1700000000000',
  sender: { sender_id: { open_id: 'ou_alice' }, sender_type: 'user' },
  message: { message_id: 'om_1', chat_id: 'oc_1', chat_type: 'group', message_type: 'text', content: JSON.stringify({ text: '跑一下' }) },
})

describe('飞书插件入口', () => {
  it('[AC-7] ★ 坏配置：不炸整机装配，状态页可见「配置错误」且不建连接', () => {
    const h = 搭()
    expect(() => apply(h.ctx, { appId: 'bad' }, h.依赖)).not.toThrow()
    const 状态 = h.页面.当前?.() as { 已启用: boolean; 配置错误?: string; 连接态: string }
    expect(状态.已启用).toBe(false)
    expect(状态.连接态).toBe('未启动')
    expect(状态.配置错误).toContain('appId')
    expect(h.启动).toBe(0)
  })

  it('enabled:false ⇒ 不建连接、状态页仍可见「已关闭」、dispose 幂等', () => {
    const h = 搭()
    const dispose = apply(h.ctx, { ...好配置, enabled: false }, h.依赖)
    expect(h.启动).toBe(0)
    expect((h.页面.当前?.() as { 已启用: boolean }).已启用).toBe(false)
    dispose()
    dispose()
    expect(h.关闭).toBe(0)
  })

  it('★ 启动连接；入站事件 → 桥 → 回投；状态页列出绑定', async () => {
    const h = 搭()
    const dispose = apply(h.ctx, 好配置, h.依赖)
    expect(h.启动).toBe(1)
    h.事件(拍平事件())
    await new Promise((r) => setTimeout(r, 10))
    expect(h.调用).toEqual(['跑一下'])
    expect(h.发出.map((x) => x.text)).toEqual(['绿了'])
    const 状态 = h.页面.当前?.() as { 通道: string; 白名单人数: number; 绑定: Record<string, unknown>; 绑定读取态: string }
    expect(状态.通道).toBe('feishu')
    expect(状态.白名单人数).toBe(1)
    expect(Object.keys(状态.绑定)).toEqual(['group:oc_1'])
    expect(状态.绑定读取态).toBe('就绪')
    dispose()
    expect(h.关闭).toBe(1)
    expect(h.注销).toBe(1)
  })

  it('非消息事件：只记日志，不调 /chat', async () => {
    const h = 搭()
    apply(h.ctx, 好配置, h.依赖)
    h.事件({ event_type: 'im.chat.updated_v1' })
    await new Promise((r) => setTimeout(r, 5))
    expect(h.调用).toHaveLength(0)
    expect(h.发出).toHaveLength(0)
  })

  it('[AC-7] ★ 连接态：start 后是「连接中」，onReady 变「就绪」，onError 变「错误」并留最后错误', () => {
    const h = 搭()
    let 回调: { onReady?: () => void; onError?: (e: Error) => void } | undefined
    const dispose = apply(h.ctx, 好配置, {
      ...h.依赖,
      长连接: undefined,
      sdk: (cb) => {
        回调 = cb
        return { create: (_c, _处理) => ({ start: () => undefined, close: () => undefined }) }
      },
    })
    const 状态 = () => h.页面.当前?.() as { 连接态: string; 最后错误?: string }
    expect(状态().连接态).toBe('连接中')
    回调?.onReady?.()
    expect(状态().连接态).toBe('就绪')
    回调?.onError?.(new Error('鉴权失败'))
    expect(状态()).toMatchObject({ 连接态: '错误', 最后错误: '鉴权失败' })
    dispose()
  })

  it('[AC-7] ★ 绑定读取失败：状态页报「失败」+ 原因（不许静默当空表）', async () => {
    const h = 搭()
    const 坏绑定 = { get: () => undefined, put: () => undefined, 全部: async () => { throw new Error('权限不足') } }
    apply(h.ctx, 好配置, { ...h.依赖, 绑定: 坏绑定 })
    await new Promise((r) => setTimeout(r, 10))
    const 状态 = h.页面.当前?.() as { 绑定读取态: string; 绑定读取错误?: string }
    expect(状态.绑定读取态).toBe('失败')
    expect(状态.绑定读取错误).toContain('权限不足')
  })

  it('★ 计数可见：被忽略的事件要计入「忽略」，不许静默（真机踩过的坑）', async () => {
    const h = 搭()
    apply(h.ctx, 好配置, h.依赖)
    h.事件({ event_type: 'im.chat.updated_v1' }) // 不是消息事件 ⇒ 忽略
    h.事件(拍平事件())                            // 正常
    await new Promise((r) => setTimeout(r, 10))
    const 状态 = h.页面.当前?.() as { 计数: { 收到: number; 忽略: number; 失败: number; 回复: number } }
    expect(状态.计数.收到).toBe(2)
    expect(状态.计数.忽略).toBe(1)
    expect(状态.计数.回复).toBe(1)
  })

  it('★ #153 同一 event_id 重推：去重不计成功回复，只加「重复」', async () => {
    const h = 搭()
    apply(h.ctx, 好配置, h.依赖)
    h.事件(拍平事件())
    h.事件(拍平事件()) // 同 event_id / message_id
    await new Promise((r) => setTimeout(r, 20))
    const 状态 = h.页面.当前?.() as {
      计数: { 收到: number; 忽略: number; 失败: number; 回复: number; 重复: number }
    }
    expect(h.调用, '模型只跑一次').toHaveLength(1)
    expect(h.发出, '只回投一条').toHaveLength(1)
    expect(状态.计数).toMatchObject({ 收到: 2, 忽略: 0, 失败: 0, 回复: 1, 重复: 1 })
  })

  it('★ #153 白名单拒绝：只记忽略，不冒充成功回复', async () => {
    const h = 搭()
    apply(h.ctx, 好配置, h.依赖)
    const 原 = 拍平事件() as {
      event_id: string
      sender: { sender_id: { open_id: string } }
      message: { message_id: string }
    }
    h.事件({
      ...原,
      event_id: 'ev_denied',
      sender: { sender_id: { open_id: 'ou_bob' } },
      message: { ...原.message, message_id: 'om_denied' },
    })
    await new Promise((r) => setTimeout(r, 20))
    const 状态 = h.页面.当前?.() as {
      计数: { 收到: number; 忽略: number; 失败: number; 回复: number; 重复: number }
    }
    expect(h.调用, '非白名单不进会话').toHaveLength(0)
    expect(h.发出, '仍要回投拒绝文案').toHaveLength(1)
    expect(状态.计数).toMatchObject({ 收到: 1, 忽略: 1, 失败: 0, 回复: 0, 重复: 0 })
  })

  it('★ #153 桥处理失败：只计失败，不计回复', async () => {
    const h = 搭()
    apply(h.ctx, 好配置, {
      ...h.依赖,
      客户端: { 跑一轮: async () => { throw new Error('模型连接失败') } },
    })
    h.事件(拍平事件())
    await new Promise((r) => setTimeout(r, 20))
    const 状态 = h.页面.当前?.() as {
      计数: { 收到: number; 忽略: number; 失败: number; 回复: number; 重复: number }
    }
    expect(状态.计数).toMatchObject({ 收到: 1, 忽略: 0, 失败: 1, 回复: 0, 重复: 0 })
    expect(h.发出.at(-1)?.text, '仍要回投失败文案').toContain('大罗出错了')
  })

  it('插件身份常量', () => {
    expect(PLUGIN_NAME).toBe('feishu-channel')
  })
})
