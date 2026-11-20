import { createCipheriv } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { decryptBase64, decodeEventPayload, isAesKey32 } from '../src/popo-crypto.ts'

/**
 * POPO 事件解密（移植自 dsh 版 `lib/popo-crypto.js` 的解密半）：
 * AES-128-CBC / PKCS5Padding，key = aesKey[0..16)、iv = aesKey[16..32)，密文 base64。
 *
 * 判据用**真加密**造的密文（不是 mock），三种入站形态各覆盖一条；坏密文回 null 而不是抛。
 */

const AES_KEY = '0123456789abcdef0123456789abcdef' // 32 字符：前 16 = key，后 16 = iv

function encrypt(text: string, aesKey = AES_KEY): string {
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(aesKey.slice(0, 16)), Buffer.from(aesKey.slice(16, 32)))
  return Buffer.concat([cipher.update(Buffer.from(text, 'utf8')), cipher.final()]).toString('base64')
}

const EVENT = { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { sessionId: 'u1@x.com', from: 'u1@x.com', notify: 'hi' } }

describe('AES 解密', () => {
  it('aesKey 必须 32 字符；真加密 → 解密回原文', () => {
    expect(isAesKey32(AES_KEY)).toBe(true)
    expect(isAesKey32('')).toBe(false)
    expect(isAesKey32('x'.repeat(31))).toBe(false)
    expect(JSON.parse(decryptBase64(encrypt(JSON.stringify(EVENT)), AES_KEY))).toEqual(EVENT)
  })
})

describe('decodeEventPayload 三种入站形态', () => {
  it('已解密的 {eventType,eventData} 原样返回；eventData 缺省为空对象', () => {
    expect(decodeEventPayload(EVENT, '')).toEqual(EVENT)
    expect(decodeEventPayload({ eventType: 'X' }, '')).toEqual({ eventType: 'X', eventData: {} })
  })

  it('{encrypt: base64} 用 aesKey 解密；base64 字符串直接给也能解', () => {
    const 密文 = encrypt(JSON.stringify(EVENT))
    expect(decodeEventPayload({ encrypt: 密文 }, AES_KEY)).toEqual(EVENT)
    expect(decodeEventPayload(密文, AES_KEY)).toEqual(EVENT)
  })

  it('JSON 字符串形态（明文）也能解', () => {
    expect(decodeEventPayload(JSON.stringify(EVENT), '')).toEqual(EVENT)
  })

  it('坏输入一律回 null（不抛）：没有 aesKey 的密文 / 坏 base64 / 非事件对象 / null', () => {
    expect(decodeEventPayload({ encrypt: encrypt('{}') }, '')).toBeNull()
    expect(decodeEventPayload('not-base64!!', AES_KEY)).toBeNull()
    expect(decodeEventPayload({ foo: 1 }, AES_KEY)).toBeNull()
    expect(decodeEventPayload(null, AES_KEY)).toBeNull()
  })
})
