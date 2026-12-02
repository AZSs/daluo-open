import { describe, expect, it } from 'vitest'

import type { ChannelBinding, ChannelInbound } from '@daluo/channel'

import type { 飞书配置 } from '../src/config.ts'
import { 审批文案, 飞书桥, 拒绝文案, 失败文案 } from '../src/bridge.ts'
import type { 回合结果 } from '../src/daluo-client.ts'

/** 飞书桥：白名单 → /chat → 回投。全靠注入，不碰网络也不碰真飞书。 */

const 配置: 飞书配置 = {
  enabled: true,
  appId: 'cli_0123456789abcdef',
  appSecret: 'sec',
  allowFrom: ['ou_alice'],
  allowFromIdType: 'open_id',
  groupTrigger: 'prefix',
  triggerPrefix: '大罗',
  botOpenId: '',
  daluoBaseUrl: 'http://127.0.0.1:3000',
  daluoToken: '',
}

const 入站 = (覆盖: Partial<ChannelInbound> = {}): ChannelInbound => ({
  channel: 'feishu',
  conversationId: 'oc_1',
  conversationType: 'group',
  senderId: 'ou_alice',
  messageId: 'om_1',
  text: '跑一下 check',
  receivedAt: '2026-11-29T00:00:00.000Z',
  ...覆盖,
})

const 搭 = (回合: () => Promise<回合结果>, 已有?: ChannelBinding) => {
  const 发出: { conversationId: string; text: string }[] = []
  const 写入: Record<string, ChannelBinding> = {}
  const 调用: { prompt: string; logFile?: string }[] = []
  const 桥 = new 飞书桥({
    配置,
    客户端: {
      跑一轮: async (prompt, logFile) => {
        调用.push({ prompt, ...(logFile === undefined ? {} : { logFile }) })
        return 回合()
      },
    },
    适配器: {
      send: async (to) => {
        发出.push({ ...to })
      },
    },
    绑定: {
      get: () => 已有,
      put: (k, b) => {
        写入[k] = b
      },
    },
    现在: () => Date.UTC(2026, 10, 29, 12),
  })
  return { 桥, 发出, 写入, 调用 }
}

describe('飞书桥', () => {
  it('★ 非白名单：拒并回投，**不调 /chat、不建绑定**', async () => {
    const { 桥, 发出, 写入, 调用 } = 搭(async () => ({ reply: '不该到这里', logFile: 'x', deniedWithoutChannel: 0, interrupted: false }))
    const r = await 桥.处理(入站({ senderId: 'ou_bob' }))
    expect(r).toEqual({ kind: '已拒绝', 原因: '不在白名单' })
    expect(调用).toHaveLength(0)
    expect(Object.keys(写入)).toHaveLength(0)
    expect(发出).toEqual([{ conversationId: 'oc_1', text: 拒绝文案() }])
  })

  it('★ 正常回合：回投 reply，并把 logFile 续跑键落盘（lastUsedAt 用注入时钟）', async () => {
    const { 桥, 发出, 写入, 调用 } = 搭(async () => ({ reply: 'check 绿了', logFile: 's-1.jsonl', deniedWithoutChannel: 0, interrupted: false }))
    const r = await 桥.处理(入站())
    expect(r).toEqual({ kind: '已回复', reply: 'check 绿了', 审批未达: 0 })
    expect(调用[0]).toEqual({ prompt: '跑一下 check' })
    expect(写入['group:oc_1']).toEqual({ sessionFile: 's-1.jsonl', lastUsedAt: '2026-11-29T12:00:00.000Z' })
    expect(发出.map((x) => x.text)).toEqual(['check 绿了'])
  })

  it('★ 已有绑定 ⇒ 下一轮把 logFile 传回去（续跑同一个会话）', async () => {
    const { 桥, 调用 } = 搭(async () => ({ reply: 'ok', logFile: 's-1.jsonl', deniedWithoutChannel: 0, interrupted: false }), {
      sessionFile: 's-0.jsonl',
      lastUsedAt: '2026-11-28T00:00:00.000Z',
    })
    await 桥.处理(入站())
    expect(调用[0]).toEqual({ prompt: '跑一下 check', logFile: 's-0.jsonl' })
  })

  it('★ 审批 fail-closed：服务端报了几次，就回投一条「需在本机批准」', async () => {
    const { 桥, 发出 } = 搭(async () => ({ reply: '我改了两个文件', logFile: 's-1.jsonl', deniedWithoutChannel: 2, interrupted: false }))
    const r = await 桥.处理(入站())
    expect(r).toEqual({ kind: '已回复', reply: '我改了两个文件', 审批未达: 2 })
    expect(发出.map((x) => x.text)).toEqual([审批文案(2), '我改了两个文件'])
  })

  it('空回复：回投一句说明，不假装模型说了话（中断态单独说）', async () => {
    const 空 = 搭(async () => ({ reply: '  ', logFile: 's.jsonl', deniedWithoutChannel: 0, interrupted: false }))
    await 空.桥.处理(入站())
    expect(空.发出[0]!.text).toContain('没有文本回复')
    const 断 = 搭(async () => ({ reply: '', logFile: 's.jsonl', deniedWithoutChannel: 0, interrupted: true }))
    await 断.桥.处理(入站())
    expect(断.发出[0]!.text).toContain('被中断')
  })

  it('[AC-8] ★ 同一去重键重推：只处理一次（优先 event_id；不去会话、不再回投）', async () => {
    const { 桥, 发出, 调用 } = 搭(async () => ({ reply: '一次', logFile: 's-1.jsonl', deniedWithoutChannel: 0, interrupted: false }))
    const 甲 = await 桥.处理(入站({ messageId: 'om_same' }))
    const 乙 = await 桥.处理(入站({ messageId: 'om_same' }))
    expect(甲.kind).toBe('已回复')
    expect(乙).toEqual({ kind: '已忽略重复' })
    expect(调用).toHaveLength(1)
    expect(发出).toHaveLength(1)
  })

  it('★ 回复发送失败：不当成「已回复」，上抛（投递失败没有第二条路可走）', async () => {
    const 日志: string[] = []
    const 桥 = new 飞书桥({
      配置,
      客户端: { 跑一轮: async () => ({ reply: '正文', logFile: 's.jsonl', deniedWithoutChannel: 0, interrupted: false }) },
      适配器: { send: async () => { throw new Error('群不存在') } },
      绑定: { get: () => undefined, put: () => undefined },
      日志: (line) => 日志.push(line),
    })
    await expect(桥.处理(入站())).rejects.toThrow(/群不存在/)
    expect(日志.join('\n')).toContain('回复发送失败')
  })

  it('★ /chat 失败：把可读原因回投到群，并上抛（调用方记日志）', async () => {
    const { 桥, 发出, 写入 } = 搭(async () => {
      throw new Error('写者忙')
    })
    await expect(桥.处理(入站())).rejects.toThrow(/写者忙/)
    expect(发出[0]!.text).toBe(失败文案('写者忙'))
    expect(Object.keys(写入)).toHaveLength(0)
  })
})

describe('按会话串行', () => {
  it('★ 同群两条并发：第二条看到第一条写下的 logFile（不会各自建会话）', async () => {
    const 写入: Record<string, { sessionFile: string; lastUsedAt: string }> = {}
    const 调用: { prompt: string; logFile?: string }[] = []
    let 序号 = 0
    const 桥 = new 飞书桥({
      配置,
      客户端: {
        跑一轮: async (prompt, logFile) => {
          调用.push({ prompt, ...(logFile === undefined ? {} : { logFile }) })
          await new Promise((r) => setTimeout(r, 5))
          序号++
          return { reply: `第${String(序号)}轮`, logFile: `s-${String(序号)}.jsonl`, deniedWithoutChannel: 0, interrupted: false }
        },
      },
      适配器: { send: async () => undefined },
      绑定: {
        get: (k) => 写入[k],
        put: (k, b) => {
          写入[k] = { sessionFile: b.sessionFile, lastUsedAt: b.lastUsedAt }
        },
      },
    })
    await Promise.all([
      桥.处理(入站({ text: '第一条', messageId: 'om_a' })),
      桥.处理(入站({ text: '第二条', messageId: 'om_b' })),
    ])
    expect(调用.map((c) => c.prompt)).toEqual(['第一条', '第二条'])
    // 第二条必须带上第一条的会话键
    expect(调用[1]!.logFile).toBe('s-1.jsonl')
    expect(写入['group:oc_1']!.sessionFile).toBe('s-2.jsonl')
  })
})
