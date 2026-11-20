import { describe, expect, it } from 'vitest'

import { StompParser, buildFrame, connectFrame, disconnectFrame, subscribeFrame } from '../src/stomp.ts'

/**
 * STOMP 编解码（移植自 dsh 版 `lib/stomp.js`）：帧文本形态 `COMMAND\nk:v\n\nBODY\0`。
 * 判据钉两件：① 组装出的帧能被自己的解析器原样读回；② **分片**输入按帧边界切（WS 不保证整帧到达）。
 */
describe('STOMP 帧', () => {
  it('组装 → 解析 roundtrip（含 body 与 header）', () => {
    const parser = new StompParser()
    const frames = parser.push(buildFrame('MESSAGE', { destination: '/x', 'message-id': '1' }, '{"a":1}'))
    expect(frames).toEqual([{ command: 'MESSAGE', headers: { destination: '/x', 'message-id': '1' }, body: '{"a":1}' }])
  })

  it('CONNECT 带 accept-version 与心跳；SUBSCRIBE/DISCONNECT 形状固定', () => {
    expect(connectFrame(10_000)).toContain('CONNECT\n')
    expect(connectFrame(10_000)).toContain('accept-version:1.0,1.1,1.2')
    expect(connectFrame(10_000)).toContain('heart-beat:10000,10000')
    expect(subscribeFrame({ id: 's1', destination: '/robots/msg/OpenClaw/u1' })).toContain('ack:auto')
    expect(subscribeFrame({ id: 's1', destination: '/d', ack: 'client' })).toContain('ack:client')
    expect(disconnectFrame()).toBe('DISCONNECT\n\n\n\0')
  })

  it('★ 分片到达：半帧留在 buffer，凑齐才吐', () => {
    const parser = new StompParser()
    const text = 'CONNECTED\nversion:1.2\n\n\0MESSAGE\ndestination:/a\n\nhello\0'
    expect(parser.push(text.slice(0, 10))).toEqual([])
    expect(parser.push(text.slice(10, 22))).toEqual([])
    const frames = parser.push(text.slice(22))
    expect(frames.map((frame) => frame.command)).toEqual(['CONNECTED', 'MESSAGE'])
    expect(frames[1]?.body).toBe('hello')
  })

  it('空帧/前导空行被忽略；header 缺冒号的行跳过（坏帧不抛）', () => {
    const parser = new StompParser()
    const frames = parser.push('\n\n\0MESSAGE\nonlyheader\nk:v\n\nbody\0')
    expect(frames).toEqual([{ command: 'MESSAGE', headers: { 'k': 'v' }, body: 'body' }])
  })
})
