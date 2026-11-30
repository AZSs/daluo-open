import type { EventHandles } from '@larksuiteoapi/node-sdk'
import { describe, expect, it } from 'vitest'

import type { 映射选项 } from '../src/event.ts'
import { 去at标签, 转ChannelInbound } from '../src/event.ts'

/**
 * 飞书事件 → ChannelInbound（L-01 首片）。
 *
 * **样本形状由 SDK 类型钉住**：`EventHandles['im.message.receive_v1']` 的入参是**拍平**的
 * （`event_type`/`event_id`/`sender`/`message` 在顶层，没有 `header`/`event` 包裹）。
 * 第一版用自己臆造的 `{schema,header,event}` 信封，19 条全绿而生产 100% 丢消息——这里用 `satisfies` 防复发。
 */
type 消息事件 = Parameters<NonNullable<EventHandles['im.message.receive_v1']>>[0]

const 选项: 映射选项 = {
  allowFromIdType: 'open_id',
  groupTrigger: 'prefix',
  triggerPrefix: '大罗',
  botOpenId: 'ou_bot',
}

const 信封 = (
  message: Partial<消息事件['message']> = {},
  top: Partial<消息事件> = {},
): 消息事件 => ({
  event_id: 'ev_1',
  event_type: 'im.message.receive_v1',
  create_time: '1700000000000',
  sender: { sender_id: { open_id: 'ou_alice', user_id: 'u_alice' }, sender_type: 'user' },
  message: {
    message_id: 'om_1',
    create_time: '1700000000000',
    chat_id: 'oc_1',
    chat_type: 'group',
    message_type: 'text',
    content: JSON.stringify({ text: '大罗 帮我跑一下 check' }),
    ...message,
  },
  ...top,
}) satisfies 消息事件

describe('飞书事件 → ChannelInbound（SDK 拍平载荷）', () => {
  it('群消息 + 触发词：映射成 inbound，前缀被剥掉，messageId 是**消息 id**、eventId 独立', () => {
    const r = 转ChannelInbound(信封(), 选项)
    expect(r.忽略原因).toBeUndefined()
    expect(r.eventId).toBe('ev_1')
    expect(r.inbound).toMatchObject({
      channel: 'feishu',
      conversationId: 'oc_1',
      conversationType: 'group',
      senderId: 'ou_alice',
      messageId: 'om_1',
      text: '帮我跑一下 check',
      receivedAt: '2023-11-14T22:13:20.000Z',
    })
  })

  it('私聊不设触发闸；topic 也算群', () => {
    const 私聊 = 转ChannelInbound(信封({ chat_type: 'p2p', content: JSON.stringify({ text: '在吗' }) }), 选项)
    expect(私聊.inbound?.conversationType).toBe('direct')
    expect(私聊.inbound?.text).toBe('在吗')
    expect(转ChannelInbound(信封({ chat_type: 'topic' }), 选项).inbound?.conversationType).toBe('group')
  })

  it('★ 群触发闸：没触发词不放行；groupTrigger=all 才全放；mention 档按 mentions[].id 判', () => {
    const 无触发 = 转ChannelInbound(信封({ content: JSON.stringify({ text: '这个 PR 谁看下' }) }), 选项)
    expect(无触发.inbound).toBeUndefined()
    expect(无触发.忽略原因).toContain('触发词')

    const 全放 = 转ChannelInbound(信封({ content: JSON.stringify({ text: '随便说' }) }), { ...选项, groupTrigger: 'all' })
    expect(全放.inbound?.text).toBe('随便说')

    const 提到 = 信封({
      content: JSON.stringify({ text: '帮我看看' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: '大罗' }],
    })
    expect(转ChannelInbound(提到, { ...选项, groupTrigger: 'mention' }).inbound?.text).toBe('帮我看看')
    const 没提到 = 转ChannelInbound(信封({ content: JSON.stringify({ text: '帮我看看' }) }), { ...选项, groupTrigger: 'mention' })
    expect(没提到.忽略原因).toContain('@')
  })

  it('★ 发送者口径：allowFromIdType 与事件里的 id 口径必须一致，取不到就拒（不默认放行）', () => {
    const r = 转ChannelInbound(信封(), { ...选项, allowFromIdType: 'union_id' })
    expect(r.inbound).toBeUndefined()
    expect(r.忽略原因).toContain('union_id')
  })

  it('非文本 / 非接收消息 / 缺 chat_id / 坏 content / 空文本：给忽略原因', () => {
    expect(转ChannelInbound(信封({ message_type: 'image' }), 选项).忽略原因).toContain('只接文本')
    expect(转ChannelInbound(信封({}, { event_type: 'im.chat.updated_v1' }), 选项).忽略原因).toContain('接收消息事件')
    expect(转ChannelInbound(信封({ chat_id: '' }), 选项).忽略原因).toContain('chat_id')
    expect(转ChannelInbound(信封({ content: 'not-json' }), 选项).忽略原因).toContain('JSON')
    expect(转ChannelInbound(信封({ content: '{"text":"   "}' }), 选项).忽略原因).toContain('空')
  })

  it('时间戳越界（1e20）不抛，回落时钟', () => {
    const 固定 = Date.UTC(2026, 0, 1)
    const r = 转ChannelInbound(信封({}, { create_time: '1e20' }), 选项, () => 固定)
    expect(r.inbound?.receivedAt).toBe(new Date(固定).toISOString())
  })

  it('★ post（富文本）也能接：按行抽文本，@ 变 @名字（真机：飞书列表/引用输入发的是 post）', () => {
    const 富文本 = 信封({
      message_type: 'post',
      content: JSON.stringify({
        title: '',
        content: [
          [{ tag: 'text', text: '1. ' }, { tag: 'text', text: '记住，我的代号是 AB12' }],
          [{ tag: 'at', user_id: 'ou_bot', user_name: '杰克' }, { tag: 'text', text: ' 再确认一下' }],
          [{ tag: 'text', text: '第二行' }],
        ],
      }),
    })
    const r = 转ChannelInbound(富文本, { ...选项, groupTrigger: 'all' })
    expect(r.忽略原因).toBeUndefined()
    expect(r.inbound?.text).toBe('1. 记住，我的代号是 AB12\n@杰克 再确认一下\n第二行')
  })

  it('post 里只有图片 ⇒ 忽略（首片不做图片）', () => {
    const 图 = 信封({ message_type: 'post', content: JSON.stringify({ content: [[{ tag: 'img', image_key: 'x' }]] }) })
    const r = 转ChannelInbound(图, { ...选项, groupTrigger: 'all' })
    expect(r.inbound).toBeUndefined()
  })

  it('@ 标签被剥掉但保留名字', () => {
    expect(去at标签('<at user_id="ou_bot">大罗</at> 跑一下')).toBe('大罗 跑一下')
  })
})
