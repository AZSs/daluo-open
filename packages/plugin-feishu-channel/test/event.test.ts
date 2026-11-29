import { describe, expect, it } from 'vitest'

import { 转ChannelInbound, 去at标签 } from '../src/event.ts'

/** 飞书事件 → ChannelInbound 的纯映射（L-01 首片）。字段位置见 spec 的「平台事实取源」。 */

const 信封 = (message: Record<string, unknown>, extra: Record<string, unknown> = {}): unknown => ({
  schema: '2.0',
  header: { event_id: 'ev_1', event_type: 'im.message.receive_v1', create_time: '1700000000000', ...extra },
  event: {
    sender: { sender_id: { open_id: 'ou_alice', user_id: 'u_alice' } },
    message: { message_id: 'om_1', chat_id: 'oc_1', chat_type: 'group', message_type: 'text', content: JSON.stringify({ text: '帮我跑一下 check' }), ...message },
  },
})

describe('飞书事件 → ChannelInbound', () => {
  it('v2 文本消息：字段一对一映射，event_id 作去重键', () => {
    const r = 转ChannelInbound(信封({}))
    expect(r.忽略原因).toBeUndefined()
    expect(r.eventId).toBe('ev_1')
    expect(r.inbound).toMatchObject({
      channel: 'feishu',
      conversationId: 'oc_1',
      conversationType: 'group',
      senderId: 'ou_alice',
      messageId: 'ev_1',
      text: '帮我跑一下 check',
      receivedAt: '2023-11-14T22:13:20.000Z',
    })
  })

  it('chat_type：p2p → direct；topic_group 归群', () => {
    expect(转ChannelInbound(信封({ chat_type: 'p2p' })).inbound?.conversationType).toBe('direct')
    expect(转ChannelInbound(信封({ chat_type: 'topic_group' })).inbound?.conversationType).toBe('group')
  })

  it('@ 标签被剥掉但保留名字（首片不依赖 @ 判定）', () => {
    expect(去at标签('<at user_id="ou_bot">大罗</at> 跑一下')).toBe('大罗 跑一下')
    const r = 转ChannelInbound(信封({ content: JSON.stringify({ text: '<at user_id="ou_bot">大罗</at> 跑一下' }) }))
    expect(r.inbound?.text).toBe('大罗 跑一下')
  })

  it('去重键缺失时退回 message_id；两者都缺则不带 messageId（契约：不去重）', () => {
    expect(转ChannelInbound(信封({}, { event_id: undefined })).inbound?.messageId).toBe('om_1')
    const 都缺 = 转ChannelInbound({ schema: '2.0', header: { event_type: 'im.message.receive_v1' }, event: { sender: { sender_id: { open_id: 'ou_a' } }, message: { message_id: '', chat_id: 'oc_1', chat_type: 'group', message_type: 'text', content: '{"text":"x"}' } } })
    expect(都缺.inbound?.messageId).toBeUndefined()
  })

  it('非文本 / 非 v2 / 非接收消息：给忽略原因，不静默吞', () => {
    expect(转ChannelInbound(信封({ message_type: 'image' })).忽略原因).toContain('只接文本')
    expect(转ChannelInbound({ schema: '1.0', header: {}, event: {} }).忽略原因).toContain('v2')
    expect(转ChannelInbound(信封({}, { event_type: 'im.chat.updated_v1' })).忽略原因).toContain('接收消息事件')
  })

  it('拿不到发送者 id ⇒ 拒绝（不许默认放行：白名单没法判）', () => {
    const r = 转ChannelInbound({ schema: '2.0', header: { event_type: 'im.message.receive_v1' }, event: { message: { chat_id: 'oc_1', chat_type: 'group', message_type: 'text', content: '{"text":"x"}' } } })
    expect(r.inbound).toBeUndefined()
    expect(r.忽略原因).toContain('发送者')
  })

  it('content 不是合法 JSON / 文本为空 ⇒ 忽略', () => {
    expect(转ChannelInbound(信封({ content: 'not-json' })).忽略原因).toContain('JSON')
    expect(转ChannelInbound(信封({ content: '{"text":"   "}' })).忽略原因).toContain('空')
  })
})
