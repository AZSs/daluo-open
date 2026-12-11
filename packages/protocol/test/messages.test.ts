import { describe, expect, it } from 'vitest'

import {
  FrameDecoder,
  PROTOCOL_VERSION,
  decodeMessage,
  encodeFramedMessage,
  encodeMessage,
  fromBase64,
  toBase64,
} from '../src/index.ts'
import type { ProtocolMessage } from '../src/index.ts'

/**
 * 协议消息（`spec/framed-transport.md` §3）：帧载荷 = UTF-8 JSON。
 *
 * ★ 的关键两条：**二进制经 base64 原样往返**（分帧保的是帧，载荷编码这一层不能偷偷损坏字节）、
 * **坏帧要抛**（静默丢一帧 = 客户端与载体对「发到第几条了」的理解分叉，是最难查的一类错）。
 */

const 编码 = (文本: string): Uint8Array => new TextEncoder().encode(文本)

const 样本: ProtocolMessage[] = [
  { type: 'hello', version: PROTOCOL_VERSION },
  { type: 'request', id: '1', method: 'POST', path: '/chat' },
  { type: 'request', id: '2', method: 'POST', path: '/chat', headers: { cookie: 'a=b' }, body: 'AAEC' },
  // 空载荷：**空体的 base64 就是 `''`**，不许因为「空串」被当成缺字段（`要文本` 存在的唯一理由）。
  { type: 'request', id: '10', method: 'POST', path: '/empty', body: '' },
  { type: 'chunk', id: '11', data: '' },
  { type: 'cancel', id: '3' },
  { type: 'hello', version: PROTOCOL_VERSION },
  { type: 'hello_error', error: { code: 'version', message: '版本不符' } },
  { type: 'response_start', id: '4', status: 200, headers: { 'content-type': 'application/json' } },
  { type: 'chunk', id: '4', data: 'AAEC' },
  { type: 'end', id: '4' },
  { type: 'fail', id: '5', error: { code: 'boom', message: '炸了' } },
]

describe('协议消息', () => {
  it('★ 每种消息经「编码 → 解码」逐字回来', () => {
    for (const 消息 of 样本) {
      const 载荷 = encodeMessage(消息)
      // 先单独判「不抛」：坏字段是**以 MessageError 形式**冒出来的——只写 `toEqual` 的话，
      // 用例红是红了，但报到的是「抛了个错」而不是「这条性质不成立」（变异验证要求后者能认）。
      expect(() => decodeMessage(载荷), `解码抛了（${消息.type}）`).not.toThrow()
      expect(decodeMessage(载荷)).toEqual(消息)
    }
  })

  it('★ 线格式只有一个组合点：`encodeFramedMessage` 的输出经 `FrameDecoder` 解回同一消息', () => {
    const 解 = new FrameDecoder()
    for (const 消息 of 样本) {
      const 帧s = 解.push(encodeFramedMessage(消息))
      expect(帧s).toHaveLength(1) // 一次 push 恰好一帧：多一帧少一帧都说明线格式串了
      expect(() => decodeMessage(帧s[0]!), `线格式解回抛了（${消息.type}）`).not.toThrow()
      expect(decodeMessage(帧s[0]!)).toEqual(消息)
    }
  })

  it('★ base64 对 0x00..0xff 逐字节无损', () => {
    const 字节 = Uint8Array.from({ length: 256 }, (_, i) => i)
    expect([...fromBase64(toBase64(字节))]).toEqual([...字节])
    expect(fromBase64(toBase64(new Uint8Array())).byteLength).toBe(0)
  })

  it('★ 二进制体放进消息里也不被 JSON 破坏（换行 / 空字节都在 base64 里）', () => {
    const 体 = Uint8Array.from({ length: 256 }, (_, i) => i)
    const 消息 = { type: 'request', id: '9', method: 'POST', path: '/upload', body: toBase64(体) } as const
    const 回来 = decodeMessage(encodeMessage(消息))
    expect(回来).toEqual(消息)
    if (回来.type !== 'request') throw new Error('类型不对')
    expect([...fromBase64(回来.body ?? '')]).toEqual([...体])
  })

  it('★ #111 base64 严格：非法字符 / 错 padding / 非规范长度 / 尾位不合法都抛', () => {
    for (const 好 of ['', 'AA==', 'AAEC', 'YWJj', '//79']) {
      expect(() => fromBase64(好), 好).not.toThrow()
    }
    for (const 坏 of ['%%%', 'YQ!!', 'YQ', 'YQ=', 'YQ===', 'A', '====', 'AA=A', 'AB==', 'YWJj$', 'Y W J j']) {
      expect(() => fromBase64(坏), 坏).toThrow(/base64/)
    }
  })

  it('★ #111 body/data 在 decodeMessage 入口就拒绝坏 base64（不把坏字节交给上层）', () => {
    const 坏请求 = encodeMessage({ type: 'request', id: '1', method: 'POST', path: '/x', body: '%%%' })
    const 坏块 = encodeMessage({ type: 'chunk', id: '1', data: 'YQ!!' })
    expect(() => decodeMessage(坏请求)).toThrow(/base64/)
    expect(() => decodeMessage(坏块)).toThrow(/base64/)
    // 合法空载荷仍然可用。
    expect(decodeMessage(encodeMessage({ type: 'request', id: '1', method: 'POST', path: '/x', body: '' }))).toMatchObject({ body: '' })
    expect(decodeMessage(encodeMessage({ type: 'chunk', id: '1', data: '' }))).toMatchObject({ data: '' })
  })

  it('★ 坏载荷一律抛（不静默丢帧）：非 JSON / 非对象 / 无 type / type 未知', () => {
    expect(() => decodeMessage(编码('not json'))).toThrow()
    expect(() => decodeMessage(编码('[1,2,3]'))).toThrow()
    expect(() => decodeMessage(编码('{}'))).toThrow(/type/)
    expect(() => decodeMessage(编码(JSON.stringify({ type: 'nope' })))).toThrow(/未知/)
  })

  it('★ 必填字段缺失就抛（`request` 缺 path / `chunk` 缺 id / `hello` 非数字版本）', () => {
    expect(() => decodeMessage(编码(JSON.stringify({ type: 'request', id: 'x', method: 'GET' })))).toThrow(/path/)
    expect(() => decodeMessage(编码(JSON.stringify({ type: 'chunk', data: 'AA' })))).toThrow(/id/)
    expect(() => decodeMessage(编码(JSON.stringify({ type: 'hello', version: 'v1' })))).toThrow(/version/)
    expect(() => decodeMessage(编码(JSON.stringify({ type: 'fail', id: 'x' })))).toThrow(/error/)
  })
})
